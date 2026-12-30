/** The knowledge items and the flashcards drawn from a reference. */
import {
  flashcardsUnder,
  indexKnowledge,
  knowledgeKey,
  type SourceIndexNode,
  type WikiNode,
} from "@openeugenia/core";
import type { Derived } from "./workspace.ts";

/** The knowledge items of the wiki drawn from a reference (extracted from it, or citing it). */
export function drawnFrom(
  derived: Pick<Derived, "tree" | "knowledgeBySource">,
  sourceId: string,
): WikiNode[] {
  return (derived.knowledgeBySource.get(sourceId) ?? []).flatMap(
    (id) => derived.tree.nodes.get(id) ?? [],
  );
}

/**
 * The flashcards a quiz reviews: those of a branch of the wiki; for a reference, those of the
 * knowledge of the wiki drawn from it — the same knowledge, reviewed from the reference — and, for a
 * part of its index (`section`), those of the knowledge it proposed.
 */
export function quizCards(
  derived: Pick<Derived, "tree" | "knowledgeBySource">,
  node: WikiNode,
  section?: SourceIndexNode,
): WikiNode[] {
  const { tree } = derived;
  if (node.type !== "reference") return flashcardsUnder(tree, node.id);
  let knowledge = drawnFrom(derived, node.id);
  if (section) {
    const proposed = new Set(indexKnowledge(section).map((k) => knowledgeKey(k.candidate.title)));
    knowledge = knowledge.filter((k) => proposed.has(knowledgeKey(k.title)));
  }
  return knowledge.flatMap((k) =>
    k.childIds
      .map((id) => tree.nodes.get(id))
      .filter((n): n is WikiNode => n?.type === "flashcard"),
  );
}
