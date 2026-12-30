/**
 * What the graph of a wiki shows besides its tree (see `Graph` of MooD): the answers given to a
 * flashcard under it, the knowledge that the index of a reference proposes under the part that
 * proposes it — or the knowledge item itself once it is in the wiki —, and the references found by
 * the quick search of the library.
 *
 * This module does not depend on React: it only reads the repository.
 */
import {
  Flashcard,
  Knowledge,
  knowledgeKey,
  Message,
  readProposals,
  type KnowledgeCandidate,
  type WikiNode,
  type WikiTree,
} from "@openeugenia/core";
import {
  Discussion,
  Library,
  Reference,
  Section,
  type Node,
  type Repository,
} from "@openeugenia/mood";
import { Graph, type Card, type Extra } from "@openeugenia/mood/react";
import type { Route } from "./router.ts";
import { normalizeTerm } from "./text.ts";

/** Knowledge proposed by the index of a reference, that is not in the wiki yet. */
export interface Proposal {
  candidate: KnowledgeCandidate;
  /** The card is the one of its flashcard. */
  flashcard: boolean;
}

export class WikiGraph extends Graph {
  /** The quick search of the library. */
  readonly #query: string;
  #answers: Map<string, Message[]> | undefined;
  #drawn: Map<string, Knowledge[]> | undefined;

  constructor(repository: Repository, query = "") {
    super(repository);
    this.#query = query;
  }

  override contentsOf(node: Node): readonly (Node | Extra)[] {
    if (node instanceof Library) return node.children.filter((n) => isFound(n, this.#query));
    if (node instanceof Flashcard) return this.answersTo(node);
    if (node instanceof Reference || node instanceof Section)
      return [...node.children, ...this.#proposedBy(node)];
    return super.contentsOf(node);
  }

  /** A discussion about nothing in particular is about the whole wiki. */
  override placeOf(discussion: Discussion): Node | undefined {
    return super.placeOf(discussion) ?? this.repository.roots.find((n) => !(n instanceof Library));
  }

  /**
   * The answers given to a flashcard, the latest first. What the user knew without typing it is
   * only in the feedback.
   */
  answersTo(flashcard: Node): readonly Message[] {
    if (!this.#answers) {
      this.#answers = new Map();
      for (const feedback of this.repository.find(Message)) {
        const { kind, flashcard } = feedback.attributes;
        if (kind !== "feedback" || !flashcard) continue;
        const { parent } = feedback;
        const typed = parent instanceof Message && parent.author === "user";
        push(this.#answers, flashcard, typed ? parent : feedback);
      }
      const when = (m: Message): string => `${m.attributes.created_at ?? ""} ${m.id}`;
      for (const answers of this.#answers.values())
        answers.sort((a, b) => when(b).localeCompare(when(a)));
    }
    return this.#answers.get(flashcard.id) ?? [];
  }

  /** Each item, or the knowledge item it became: the same one, with its flashcards. */
  #proposedBy(node: Reference | Section): (Node | Extra)[] {
    const reference = referenceOf(node);
    const drawn = reference ? this.#drawnFrom(reference) : [];
    return readProposals(this.repository, node).map((candidate, i): Node | Extra => {
      const key = knowledgeKey(candidate.title);
      const added = drawn.find((k) => knowledgeKey(k.title) === key);
      return added ?? proposalCard(candidate, String(i + 1));
    });
  }

  #drawnFrom(reference: Node): readonly Knowledge[] {
    if (!this.#drawn) {
      this.#drawn = new Map();
      for (const knowledge of this.repository.find(Knowledge))
        for (const id of new Set(knowledge.references().map((r) => r.id)))
          push(this.#drawn, id, knowledge);
    }
    return this.#drawn.get(reference.id) ?? [];
  }
}

/** The reference that a section of its index belongs to. */
export const referenceOf = (node: Node): Reference | undefined =>
  [...node.ancestors(), node].find((n) => n instanceof Reference);

function proposalCard(candidate: KnowledgeCandidate, name: string): Extra {
  const card = (flashcard: boolean): Omit<Extra, "name" | "title" | "kind"> => {
    const { color, shape = "card" } = (flashcard ? Flashcard : Knowledge).style;
    return {
      ...(color ? { color } : {}),
      shape,
      data: { candidate, flashcard } satisfies Proposal,
    };
  };
  const complete = candidate.question !== "" && candidate.answer !== "";
  return {
    ...card(false),
    name,
    title: candidate.title,
    kind: "Knowledge to add",
    children: complete
      ? [
          {
            ...card(true),
            name: "flashcard",
            title: candidate.question,
            kind: "Flashcard to add",
          },
        ]
      : [],
  };
}

/** What a card of `WikiGraph` that is not a node proposes. */
export const proposalOf = (card: Card): Proposal | undefined => card.extra?.data as Proposal;

/** A reference found by the quick search: every word in its title, authors, tags… */
function isFound(node: Node, query: string): boolean {
  const words = normalizeTerm(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const { authors = [], kind = "" } = node instanceof Reference ? node.attributes : {};
  const text = normalizeTerm(
    [node.title, ...authors, ...node.tags, node.description, kind].join(" "),
  );
  return words.every((w) => text.includes(w));
}

function push<K, T>(lists: Map<K, T[]>, key: K, item: T): void {
  const list = lists.get(key);
  if (list) list.push(item);
  else lists.set(key, [item]);
}

// ---------------------------------------------------------------------------
// The pages of the app about the nodes of the graph
// ---------------------------------------------------------------------------

/** The page of a node; that of its reference, for a section of an index. */
export function pageOf(tree: WikiTree, node: Node): WikiNode | undefined {
  const page = node instanceof Section ? referenceOf(node) : node;
  return page && tree.byPath.get(page.path);
}

/** The discussion that a node is or belongs to. */
export const discussionOf = (node: Node): Discussion | undefined =>
  [...node.ancestors(), node].find((n) => n instanceof Discussion);

/** The page of the app about a node. */
export function routeOfNode(tree: WikiTree, node: Node): Route | undefined {
  const discussion = discussionOf(node);
  if (discussion) return { name: "discussion", path: `${discussion.path}/index.md` };
  const page = pageOf(tree, node);
  if (!page) return undefined;
  if (page.id === tree.libraryId) return { name: "library" };
  const section = tree.sections.get(node.id)?.key;
  return { name: "node", id: page.id, ...(section ? { section } : {}) };
}

/** The node that a page of the app is about, and that the graph shows behind it. */
export function nodeOfRoute(
  { repository, tree }: { repository: Repository; tree: WikiTree },
  route: Route,
): Node | undefined {
  if (route.name === "discussion" && route.path) return repository.at(route.path);
  if (route.name === "library" && !route.category) return repository.at(tree.config.library);
  const id =
    route.name === "new"
      ? (route.category ?? route.parentId)
      : route.name === "discussion"
        ? route.about
        : route.name === "library"
          ? route.category
          : "id" in route
            ? route.id
            : undefined;
  const page = id === undefined ? undefined : tree.nodes.get(id);
  if (!page) return undefined;
  const { section } = route as { section?: string };
  return (section && repository.at(`${page.path}/_index/${section}`)) || repository.at(page.path);
}
