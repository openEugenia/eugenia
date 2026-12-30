/**
 * Search in the common hierarchy for Eugenia's answers (§8.5): the wiki, its references (and the
 * sections of their index) and its discussions, with the search of MooD.
 */
import { descendants, discussionInBranch, isInBranch, sourcesInBranch } from "@openeugenia/core";
import {
  embedderOf,
  isAbortError,
  wikiReader,
  type KnowledgeExcerpt,
  type TaskContext,
  type WikiReader,
  type WikiSearchOptions,
} from "@openeugenia/ai";
import type { Embedder } from "@openeugenia/mood";
import { useReading } from "../store/reading.ts";
import { useSettings } from "../store/settings.ts";
import { errorMessage, toast } from "../store/ui.ts";
import { useWiki } from "../store/wiki.ts";
import { embeddingAccess } from "./ai.ts";
import { currentSemanticIndex } from "./semantic.ts";
import { embeddingModel, hasEmbeddings } from "./settings.ts";
import type { Derived } from "./workspace.ts";

/** What Eugenia reads of the wiki: everything for the owner, the public part otherwise. */
export function readerOf(derived: Derived, owner: boolean): WikiReader {
  const workspace = useWiki.getState().workspace;
  if (!workspace) throw new Error("Wiki not loaded.");
  return wikiReader(workspace, owner ? "private" : "public", derived.hierarchy);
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

/** The model of the search by meaning, if it is set up and has embeddings to compare. */
async function embedderFor(derived: Derived, scopeId: string): Promise<Embedder | undefined> {
  const settings = useSettings.getState().settings;
  if (!hasEmbeddings(settings)) return undefined;
  // (The embeddings are loaded with the index.)
  const index = await currentSemanticIndex(embeddingModel(settings)!);
  const isReady = index.items.some((i) => i.vector && inBranch(derived, scopeId, i.elementId));
  return isReady ? embedderOf((await embeddingAccess()).provider) : undefined;
}

/**
 * Searches an element of the wiki and what it contains, in the way that the user chose (§8.5), and
 * reads what is found. Without a model or embeddings to search by meaning, or if that model fails,
 * the other kinds of search remain.
 */
export async function searchWiki(
  context: TaskContext,
  derived: Derived,
  owner: boolean,
  query: string,
  scopeId: string,
  options: Pick<WikiSearchOptions, "limit" | "maxRequests" | "without" | "onStep"> = {},
): Promise<KnowledgeExcerpt[]> {
  const reader = readerOf(derived, owner);
  const { kinds } = useReading.getState();
  const search = (more: WikiSearchOptions): Promise<KnowledgeExcerpt[]> =>
    reader.search(context, query, scopeId, { ...options, ...more });
  const withoutMeaning = (): Promise<KnowledgeExcerpt[]> =>
    search({ kinds: kinds.filter((kind) => kind !== "meaning") });
  const report = (error: unknown): void => {
    if (isAbortError(error)) throw error;
    toast(`Search by meaning unavailable: ${errorMessage(error)}`, "error");
  };

  let model: Embedder | undefined;
  if (owner && kinds.includes("meaning")) {
    try {
      model = await embedderFor(derived, scopeId);
    } catch (error) {
      report(error);
    }
  }
  if (!model) return withoutMeaning();
  const { model: name, embed } = model;
  let hasFailed = false;
  const embedder: Embedder = {
    model: name,
    embed: (texts, signal) =>
      embed(texts, signal).catch((error: unknown) => {
        hasFailed = true;
        throw error;
      }),
  };
  try {
    return await search({ kinds, embedder });
  } catch (error) {
    // The question is compared with the embeddings before the AI reads the tree: nothing is lost.
    if (!hasFailed) throw error;
    report(error);
    return withoutMeaning();
  }
}
