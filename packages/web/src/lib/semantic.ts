/**
 * Search by meaning (§14) across the common hierarchy: embeddings of the pages, of the sections
 * of the reference indexes and of the messages of the discussions, each in the `_embedding.json` of
 * its folder, in the private repository; computation of the missing or stale ones by the
 * embedding provider (Mistral by default), and ranking of the elements by closeness of meaning to
 * a query.
 */
import {
  basename,
  embeddingChanges,
  rankBySimilarity,
  vectorItems,
  type FileChange,
  type SimilarityHit,
  type VectorItem,
} from "@openeugenia/core";
import { embedTexts, type EmbedTextsOptions } from "@openeugenia/mood";
import { useWiki } from "../store/wiki.ts";
import { embeddingAccess } from "./ai.ts";
import type { Derived, Workspace } from "./workspace.ts";

export interface SemanticIndex {
  model: string;
  items: VectorItem[];
}

export function pendingItems(index: SemanticIndex): VectorItem[] {
  return index.items.filter((e) => e.status !== "current");
}

/** Loads the vectors in batches: the repository then reads each one from memory. */
export async function prefetchEmbeddings(workspace: Workspace): Promise<void> {
  const files = [...workspace.files.values()];
  await workspace.prefetch(files.filter((f) => basename(f.path) === "_embedding.json"));
}

/** Loads the embeddings (batched reads) and compares each element with its current text. */
export async function loadSemanticIndex(model: string): Promise<SemanticIndex> {
  const { workspace, derived } = useWiki.getState();
  if (!workspace || !derived) throw new Error("Wiki not loaded.");
  await prefetchEmbeddings(workspace);
  return { model, items: await vectorItems(workspace, model) };
}

let cached: { derived: Derived; model: string; index: Promise<SemanticIndex> } | null = null;

/** Catalog of the current state of the wiki, reused until the next change. */
export function currentSemanticIndex(model: string): Promise<SemanticIndex> {
  const derived = useWiki.getState().derived;
  if (cached && cached.derived === derived && cached.model === model) return cached.index;
  const index = loadSemanticIndex(model);
  if (derived) cached = { derived, model, index };
  index.catch(() => {
    if (cached?.index === index) cached = null;
  });
  return index;
}

export interface IndexingResult {
  indexed: number;
  /** Private elements not sent: private content is kept for a local AI. */
  skippedPrivate: number;
}

/** Computes the missing or stale embeddings of `items` and stages them (no commit). */
export async function stageEmbeddings(
  items: readonly VectorItem[],
  options: EmbedTextsOptions = {},
): Promise<{ changes: FileChange[]; skippedPrivate: number; indexed: number }> {
  const todo = items.filter((e) => e.status !== "current");
  if (todo.length === 0) return { changes: [], skippedPrivate: 0, indexed: 0 };
  const { provider, allowsPrivate } = await embeddingAccess(todo.some((e) => !e.isPublic));
  const plan = allowsPrivate ? todo : todo.filter((e) => e.isPublic);
  const { embedderOf } = await import("@openeugenia/ai");
  const vectors = await embedTexts(
    embedderOf(provider),
    plan.map((e) => e.text),
    options,
  );
  const computed = new Map(plan.map((e, i) => [e.id, vectors[i]!]));
  const workspace = useWiki.getState().workspace!;
  const changes = await embeddingChanges(workspace, plan, computed, provider.info.model);
  if (changes.length > 0) {
    await useWiki.getState().stage(changes, `Semantic index: ${plan.length} element(s)`);
  }
  return { changes, skippedPrivate: todo.length - plan.length, indexed: plan.length };
}

/** Computes the missing or stale embeddings and saves them in a single commit. */
export async function indexEmbeddings(
  index: SemanticIndex,
  options: EmbedTextsOptions = {},
): Promise<IndexingResult> {
  const { changes, skippedPrivate, indexed } = await stageEmbeddings(index.items, options);
  if (changes.length > 0) {
    await useWiki.getState().commit(
      `Semantic index: ${indexed} element(s)`,
      changes.map((c) => c.path),
    );
  }
  return { indexed, skippedPrivate };
}

/** Elements closest to a query, according to their recorded embeddings. */
export async function semanticSearch(
  index: SemanticIndex,
  query: string,
  signal?: AbortSignal,
  limit = 20,
): Promise<SimilarityHit[]> {
  const { provider } = await embeddingAccess();
  const { embedderOf } = await import("@openeugenia/ai");
  const [vector] = await embedTexts(embedderOf(provider), [query], signal ? { signal } : {});
  return rankBySimilarity(
    vector!,
    index.items.flatMap((e) => (e.vector ? [{ id: e.elementId, vector: e.vector }] : [])),
    limit,
  );
}
