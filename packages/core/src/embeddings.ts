/**
 * Search by meaning: what the wiki, the library and the discussions say, as vectors. MooD keeps
 * the vector of each node in its `_embedding.json`, never published: pages, sections of the
 * references, and messages of the discussions.
 */
import {
  Discussion,
  Message,
  Section,
  searchedNodes,
  type Node,
  type Repository,
} from "@openeugenia/mood";
import type { WikiView } from "./operations.ts";
import { changesOf } from "./repository.ts";
import { joinPath } from "./text.ts";
import type { WikiNode } from "./tree.ts";
import type { FileChange } from "./types.ts";

/** `stale`: different text or model. */
export type EmbeddingStatus = "current" | "stale" | "missing";

/** Kind of element searched by meaning: a page, a discussion, a section of a reference index. */
export type VectorKind = "page" | "discussion" | "section";

export interface VectorItem {
  /** Node that has the vector. */
  id: string;
  /** Element to show: the discussion of a message, otherwise the node itself. */
  elementId: string;
  kind: VectorKind;
  title: string;
  /** The page, or the reference of a section. */
  node?: WikiNode;
  /** `index.md` of a discussion. */
  discussionPath?: string;
  /** Place of a section in the index of its reference. */
  sectionKey?: string;
  /** Text sent to the model. */
  text: string;
  status: EmbeddingStatus;
  /** Vector recorded by the same model, even if stale (usable for searching). */
  vector?: Float32Array;
  /** Public content (may be sent to a remote provider without restriction). */
  isPublic: boolean;
}

export interface VectorCatalogOptions {
  /** Pages to include, with their sections (by default, all of them). */
  nodes?: Iterable<WikiNode>;
  /** Discussions to include, by path (by default, all of them). */
  discussions?: Iterable<string>;
}

/**
 * Everything that can be searched by meaning, with the state of its embedding for a model. The
 * flashcards, which repeat their knowledge item, and the quizzes, whose answers may be wrong, are
 * left out.
 */
export async function vectorItems(
  view: WikiView,
  model: string,
  options: VectorCatalogOptions = {},
): Promise<VectorItem[]> {
  const { repository, tree } = view;
  const pages = new Set([...(options.nodes ?? tree.nodes.values())].map((n) => n.path));
  const discussions = options.discussions && new Set(options.discussions);
  const out: VectorItem[] = [];
  for (const node of searchedNodes(repository)) {
    const place = placeOf(view, node);
    if (!place) continue;
    const isWanted = place.discussionPath
      ? (discussions?.has(place.discussionPath) ?? true)
      : pages.has(place.node!.path);
    if (!isWanted) continue;
    const status = await node.embedding_status(model);
    if (status === "empty") continue;
    const stored = await node.read_embedding();
    out.push({
      id: node.id,
      ...place,
      text: node.embedded_text(),
      status,
      ...(stored?.model === model ? { vector: stored.vector } : {}),
    });
  }
  return out;
}

/** Where a node is shown, or `null` if it is not in the wiki. */
function placeOf(
  { tree }: WikiView,
  node: Node,
): Omit<VectorItem, "id" | "text" | "status" | "vector"> | null {
  if (node.id === "") return null;
  const discussion = [node, ...node.ancestors()].find((n) => n instanceof Discussion);
  if (discussion) {
    return {
      elementId: discussion.id,
      kind: "discussion",
      title: discussion.title,
      discussionPath: joinPath(discussion.path, "index.md"),
      isPublic: discussion.visibility === "public",
    };
  }
  if (node instanceof Message) return null;
  const section = node instanceof Section ? tree.sections.get(node.id) : undefined;
  const page = section ? tree.nodes.get(section.sourceId) : tree.byPath.get(node.path);
  if (!page || (node instanceof Section && !section)) return null;
  return {
    elementId: node.id,
    kind: section ? "section" : "page",
    title: node.title,
    node: page,
    ...(section ? { sectionKey: section.key } : {}),
    isPublic: page.isPublic,
  };
}

/** Files to write once new vectors are computed (by identifier of the node). */
export function embeddingChanges(
  view: { repository: Repository },
  items: readonly VectorItem[],
  vectors: ReadonlyMap<string, ArrayLike<number>>,
  model: string,
  now?: Date,
): Promise<FileChange[]> {
  const { repository } = view;
  const computed = new Map<string, number[]>();
  for (const item of items) {
    const vector = vectors.get(item.id);
    if (vector) computed.set(item.text, Array.from(vector));
  }
  const nodes = items.flatMap((item) => (vectors.has(item.id) ? [item.id] : []));
  return changesOf(
    repository,
    () =>
      repository.embed({
        force: true,
        // (A text that changed since then waits for its own vector.)
        scope: {
          tree: () =>
            nodes.flatMap((id) => {
              const node = repository.get(id);
              return node && computed.has(node.embedded_text()) ? [node] : [];
            }),
        },
        embedder: { model, embed: async (texts) => texts.map((text) => computed.get(text)!) },
      }),
    now,
  );
}

export function cosineSimilarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length || a.length === 0) return Number.NaN;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na > 0 && nb > 0 ? dot / Math.sqrt(na * nb) : 0;
}

export interface SimilarityHit {
  id: string;
  score: number;
}

/** The items closest to the query, from most to least similar, each identifier once. */
export function rankBySimilarity(
  query: ArrayLike<number>,
  items: Iterable<{ id: string; vector: ArrayLike<number> }>,
  limit = 20,
): SimilarityHit[] {
  const best = new Map<string, number>();
  for (const { id, vector } of items) {
    const score = cosineSimilarity(query, vector);
    if (Number.isFinite(score) && score > (best.get(id) ?? -2)) best.set(id, score);
  }
  return [...best]
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/** Stored embedding vector of an element, with its state. */
export interface ElementVector {
  model: string;
  generated: string;
  /** `current`: computed from the current text of the element; `stale` otherwise. */
  status: "current" | "stale";
  values: Float32Array;
}

/** Embedding vector of a page or of a section, or `null` if it has none. */
export async function elementVector(
  view: { repository: Repository },
  id: string,
): Promise<ElementVector | null> {
  const node = view.repository.get(id);
  const stored = await node?.read_embedding();
  if (!node || !stored) return null;
  return {
    model: stored.model,
    generated: stored.generated_at ?? "",
    status: (await node.embedding_status(stored.model)) === "current" ? "current" : "stale",
    values: stored.vector,
  };
}
