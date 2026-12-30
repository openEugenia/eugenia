/**
 * Search in the common hierarchy for Eugenia's answers (§8.5): the navigator over the wiki, its
 * references (and the sections of their index) and its discussions, and the elements closest to a
 * question: those that share its words, and those closest to its meaning (exhaustive search, for
 * the owner with search by meaning set up).
 */
import { descendants, discussionInBranch, isInBranch, sourcesInBranch } from "@openeugenia/core";
import { isAbortError, treeNavigator, type Candidate, type TreeNavigator } from "@openeugenia/ai";
import { Message, type SearchKind } from "@openeugenia/mood";
import { useReading } from "../store/reading.ts";
import { useSettings } from "../store/settings.ts";
import { errorMessage, toast } from "../store/ui.ts";
import { useWiki } from "../store/wiki.ts";
import { currentSemanticIndex, semanticSearch } from "./semantic.ts";
import { embeddingModel, hasEmbeddings } from "./settings.ts";
import type { Derived } from "./workspace.ts";

/** Navigator over the common hierarchy: everything for the owner, the public part otherwise. */
export function hierarchyNavigator(derived: Derived, owner: boolean): TreeNavigator {
  const workspace = useWiki.getState().workspace;
  if (!workspace) throw new Error("Wiki not loaded.");
  return treeNavigator(workspace, owner ? "private" : "public", {
    summaries: derived.summaries,
    hierarchy: derived.hierarchy,
  });
}

/** True if an element (page, section of a reference index, discussion) is in a branch. */
export function inBranch(derived: Derived, scopeId: string, id: string): boolean {
  const { tree, hierarchy } = derived;
  if (scopeId === tree.rootId) return true;
  const node = tree.nodes.get(id);
  if (node) return isInBranch(tree, scopeId, node);
  const source = tree.nodes.get(tree.sections.get(id)?.sourceId ?? "");
  if (source) return isInBranch(tree, scopeId, source);
  const discussion = hierarchy.discussionById.get(id);
  return discussion ? discussionInBranch(tree, hierarchy, scopeId, discussion.path) : false;
}

/** Does a search in this branch read private content (pages, references, discussions)? */
export function branchInvolvesPrivate(derived: Derived, scopeId: string): boolean {
  const { tree, hierarchy } = derived;
  const scope = tree.nodes.get(scopeId);
  if (!scope) return true;
  if (!scope.isPublic || descendants(tree, scopeId).some((d) => !d.isPublic)) return true;
  if (sourcesInBranch(tree, scopeId).some((s) => !s.isPublic)) return true;
  // Discussions are personal: their content counts as private.
  return derived.discussions.some(
    (d) => d.meta.kind !== "quiz" && discussionInBranch(tree, hierarchy, scopeId, d.path),
  );
}

/**
 * Elements closest in meaning to a text, in a branch (best first). Empty without search by
 * meaning (not set up, or the public part of a wiki): the tree search remains.
 */
async function semanticCandidates(
  derived: Derived,
  owner: boolean,
  text: string,
  scopeId: string,
  options: { limit?: number; signal?: AbortSignal } = {},
): Promise<Candidate[]> {
  const settings = useSettings.getState().settings;
  if (!owner || !hasEmbeddings(settings) || !text.trim()) return [];
  const index = await currentSemanticIndex(embeddingModel(settings)!);
  if (!index.items.some((i) => i.vector)) return [];
  const hits = await semanticSearch(index, text, options.signal, 60);
  return hits
    .filter((h) => inBranch(derived, scopeId, h.id))
    .slice(0, options.limit ?? 10)
    .map((h) => ({ id: h.id, score: h.score }));
}

/** Elements that share the words of a text, in a branch (best first). */
async function keywordCandidates(
  derived: Derived,
  text: string,
  scopeId: string,
  limit: number,
): Promise<Candidate[]> {
  const repository = useWiki.getState().workspace?.repository;
  if (!repository) return [];
  const found = await repository.search(text, { kinds: ["keywords"], limit: 60 });
  // (A message is read with its discussion.)
  const ids = found.map(({ node }) => (node instanceof Message ? node.discussion?.id : node.id));
  const unique = [...new Set(ids)].filter((id): id is string => id !== undefined);
  return unique
    .filter((id) => inBranch(derived, scopeId, id))
    .slice(0, limit)
    .map((id) => ({ id }));
}

/** How the user wants Eugenia to search: what she starts from, and the rounds of her tree search. */
export async function chosenSearch(
  derived: Derived,
  owner: boolean,
  text: string,
  scopeId: string,
  options: { limit: number; maxRounds: number; signal?: AbortSignal },
): Promise<{ candidates: Candidate[]; maxRounds: number }> {
  const { limit, maxRounds, ...rest } = options;
  const { kinds } = useReading.getState();
  const runs = (kind: SearchKind): boolean => kinds.includes(kind);
  const withoutMeaning = (error: unknown): Candidate[] => {
    if (isAbortError(error)) throw error;
    toast(`Search by meaning unavailable: ${errorMessage(error)}`, "error");
    return [];
  };
  const [byMeaning, byWords] = await Promise.all([
    runs("meaning")
      ? semanticCandidates(derived, owner, text, scopeId, { limit, ...rest }).catch(withoutMeaning)
      : [],
    runs("keywords") ? keywordCandidates(derived, text, scopeId, limit) : [],
  ]);
  // One of each in turn: the first ones are read at once.
  const candidates = new Map<string, Candidate>();
  for (let i = 0; i < limit; i++)
    for (const candidate of [byMeaning[i], byWords[i]])
      if (candidate && !candidates.has(candidate.id)) candidates.set(candidate.id, candidate);
  return {
    candidates: [...candidates.values()].slice(0, limit),
    maxRounds: runs("tree") ? maxRounds : 0,
  };
}
