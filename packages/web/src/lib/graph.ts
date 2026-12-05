/**
 * The unified graph (§9.2, view 0): the common hierarchy of the wiki as one tree. Each element
 * shows its sub-elements in the middle — the categories and knowledge items of a category, the
 * flashcards of a knowledge item and the answers given to each of them, the parts of the index of
 * a source and the knowledge it proposes (with its flashcard), the messages of a discussion, each
 * reply under the message it answers —, and two groups folded on both sides: above, its
 * **sources** (the library itself under the root of the wiki: every source; the sources filed in
 * a category; the sources a knowledge item cites), below, its **discussions**. Only the links of
 * this tree are drawn. Around the active item, only its branch from the root, its siblings and
 * its children are shown; the layout is computed (a tree from left to right), never dragged, and
 * the branch of the active item lies on one straight line.
 *
 * A source lives in the library; in the sources of another element, it is shown again with its
 * whole tree, its identifiers in the graph prefixed by the group (`sources:<id>~<identifier>`),
 * so that the branch of every card is known from its identifier alone.
 *
 * This module has no React dependency: it builds the visible items and their positions.
 */
import {
  flashcardsUnder,
  hierarchyAncestors,
  indexKnowledge,
  knowledgeKey,
  markdownToText,
  truncate,
  type DiscussionKind,
  type KnowledgeCandidate,
  type QuizEvent,
  type SourceIndexNode,
  type ThreadMessage,
  type WikiNode,
} from "@openeugenia/core";
import type { Route } from "./router.ts";
import { normalizeTerm } from "./text.ts";
import type { Derived, DiscussionEntry } from "./workspace.ts";

export type GraphKind =
  | "library"
  | "category"
  | "knowledge"
  | "flashcard"
  | "answer"
  | "source"
  | "section"
  | "proposal"
  | "proposed-card"
  | "group"
  | "discussion"
  | "message";

/** The groups folded beside the sub-elements of an element. */
export type GroupKind = "sources" | "discussions";

export interface GraphItem {
  /**
   * Its identifier in the graph: a page (the library: its root), `<source id>#<path>` for a
   * section, `proposal:<source id>#<path>@<n>` for knowledge proposed by an index and `card:…`
   * for its flashcard, `sources:<id>` and `discussions:<id>` for the groups of an element,
   * `discussion:<path>` for a discussion, `message:<path>#<id>` for a message, `answer:<card
   * id>#<n>` for an answer to a flashcard; in the sources of an element other than the library,
   * prefixed by the group (`sources:<id>~…`).
   */
  id: string;
  /** The same element without the prefix of a group: its identifier in the library. */
  ref: string;
  kind: GraphKind;
  title: string;
  parentId: string | null;
  depth: number;
  /** Number of children, when known (the sections of an index are known once it is loaded). */
  childCount: number;
  /** The item has (or may have) children. */
  expandable: boolean;
  expanded: boolean;
  /** Page (category, knowledge, flashcard, source), or the root of the library. */
  node?: WikiNode;
  /** Section: its source and its node in the index. */
  source?: WikiNode;
  section?: SourceIndexNode;
  /** Knowledge proposed by the index of a source (`proposal`, `proposed-card`). */
  proposal?: GraphProposal;
  /** Group: what it gathers, and the page it belongs to. */
  group?: { kind: GroupKind; owner: WikiNode };
  /** Discussion. */
  discussion?: DiscussionEntry;
  /** Message of a conversation. */
  message?: GraphMessage;
  /** Answer given to a flashcard in a quiz, and its flashcard. */
  answer?: QuizEvent;
  card?: WikiNode;
}

/** A knowledge item proposed by the index of a source, to add to the wiki. */
export interface GraphProposal {
  source: WikiNode;
  /** The part of the index that proposes it (`""`: its root). */
  key: string;
  /** Its rank in that part. */
  n: number;
  candidate: KnowledgeCandidate;
}

/** A message of a conversation in the graph. */
export interface GraphMessage {
  /** Path of its conversation. */
  conversation: string;
  kind: DiscussionKind;
  data: ThreadMessage;
  /** Eugenia's answer being written (not saved yet). */
  pending?: boolean;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
}

/** What the graph shows besides the wiki itself. */
export interface GraphOptions {
  /** Eugenia's answer being written, under the message it answers. */
  pending?: GraphMessage | null;
  /** The quick search of the library: only the sources it finds are shown under it. */
  libraryQuery?: string;
  /** Shown whatever the quick search (the branch of the active card). */
  keep?: ReadonlySet<string>;
}

export function discussionGraphId(path: string): string {
  return `discussion:${path}`;
}

export function sectionGraphId(sourceId: string, key: string): string {
  return `${sourceId}#${key}`;
}

/** Identifier of a group of an element: its sources, or its discussions. */
export function groupGraphId(kind: GroupKind, ownerId: string): string {
  return `${kind}:${ownerId}`;
}

/** Identifier of a knowledge item proposed by an index, and of its flashcard. */
export function proposalGraphId(sourceId: string, key: string, n: number, card = false): string {
  return `${card ? "card" : "proposal"}:${sourceId}#${key}@${n}`;
}

/** The source, the part of its index and the rank of a proposal (or of its flashcard). */
export function readProposalGraphId(
  id: string,
): { source: string; key: string; n: number; card: boolean } | null {
  const card = id.startsWith("card:");
  if (!card && !id.startsWith("proposal:")) return null;
  const rest = id.slice(card ? "card:".length : "proposal:".length);
  const hash = rest.indexOf("#");
  const at = rest.lastIndexOf("@");
  const n = Number(rest.slice(at + 1));
  if (hash <= 0 || at < hash || !Number.isInteger(n) || n < 0) return null;
  return { source: rest.slice(0, hash), key: rest.slice(hash + 1, at), n, card };
}

/** Identifier of a message in the graph: `message:<conversation path>#<message id>`. */
export function messageGraphId(conversation: string, id: string): string {
  return `message:${conversation}#${id}`;
}

/** The conversation and the message of a message of the graph; null for anything else. */
export function readMessageGraphId(id: string): { conversation: string; message: string } | null {
  if (!id.startsWith("message:")) return null;
  const rest = id.slice("message:".length);
  const hash = rest.lastIndexOf("#");
  return hash > 0 ? { conversation: rest.slice(0, hash), message: rest.slice(hash + 1) } : null;
}

/** Identifier of an answer to a flashcard: `answer:<card id>#<n>`, `n` from the oldest (0). */
export function answerGraphId(cardId: string, n: number): string {
  return `answer:${cardId}#${n}`;
}

/** The flashcard and the rank of an answer of the graph; null for anything else. */
export function readAnswerGraphId(id: string): { card: string; n: number } | null {
  if (!id.startsWith("answer:")) return null;
  const rest = id.slice("answer:".length);
  const hash = rest.lastIndexOf("#");
  const n = Number(rest.slice(hash + 1));
  return hash > 0 && Number.isInteger(n) && n >= 0 ? { card: rest.slice(0, hash), n } : null;
}

/** The answers given to a flashcard, from the oldest. */
export function answersOf(derived: Pick<Derived, "quizEvents">, cardId: string): QuizEvent[] {
  return derived.quizEvents
    .filter((e) => e.card === cardId)
    .sort((a, b) => a.at.localeCompare(b.at));
}

/** A source found by the quick search of the library: every word in its title, authors, tags… */
export function libraryMatches(node: WikiNode, query: string): boolean {
  const words = normalizeTerm(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = normalizeTerm(
    [node.title, ...node.authors, ...node.tags, node.description ?? "", node.sourceKind ?? ""].join(
      " ",
    ),
  );
  return words.every((w) => text.includes(w));
}

const byTitle = (a: WikiNode, b: WikiNode): number =>
  a.title.localeCompare(b.title, undefined, { sensitivity: "base" });

/** The sources of the library, by title (those of the quick search, the kept ones). */
export function libraryChildren(
  derived: Pick<Derived, "tree">,
  query = "",
  keep: ReadonlySet<string> = new Set(),
): WikiNode[] {
  return [...derived.tree.nodes.values()]
    .filter((n) => n.type === "source" && !n.virtual)
    .filter((n) => keep.has(n.id) || libraryMatches(n, query))
    .sort(byTitle);
}

/**
 * The sources of an element, by title: those filed in a category, those a knowledge item cites
 * (or was extracted from); none for the other elements (the root has the library).
 */
export function sourcesOf(
  derived: Pick<Derived, "tree" | "hierarchy">,
  node: WikiNode,
): WikiNode[] {
  const { tree, hierarchy } = derived;
  if (node.id === tree.rootId) return [];
  if (node.type === "category" && node.space === "wiki")
    return [...(hierarchy.sourcesAt.get(node.id) ?? [])].sort(byTitle);
  if (node.type !== "knowledge") return [];
  const ids = new Set([...node.refs, ...(node.extractedFrom ? [node.extractedFrom] : [])]);
  return [...ids]
    .map((id) => tree.nodes.get(id))
    .filter((n): n is WikiNode => n?.type === "source" && !n.virtual)
    .sort(byTitle);
}

/** The discussions placed under an element, from the newest (not the quizzes). */
export function discussionsOf(derived: Pick<Derived, "hierarchy">, id: string): DiscussionEntry[] {
  return (derived.hierarchy.discussionsAt.get(id) ?? []).filter((entry) => inGraph(entry));
}

/**
 * The page of an element: its own page, the page of a part of an index (that of a proposal), a
 * discussion (that of a message), the quiz of an answer, the library, the page a group belongs to.
 */
export function pageRoute(
  item: Pick<
    GraphItem,
    | "id"
    | "kind"
    | "node"
    | "source"
    | "section"
    | "discussion"
    | "message"
    | "answer"
    | "card"
    | "proposal"
    | "group"
  >,
): Route {
  if (item.kind === "library") return { name: "library" };
  if (item.group)
    return item.group.kind === "sources" && item.group.owner.type === "category"
      ? { name: "library", category: item.group.owner.id }
      : { name: "node", id: item.group.owner.id };
  if (item.message) return { name: "discussion", path: item.message.conversation };
  if (item.answer)
    return item.answer.source
      ? { name: "discussion", path: item.answer.source }
      : { name: "node", id: item.card?.id ?? item.answer.card };
  if (item.proposal)
    return item.proposal.key
      ? { name: "node", id: item.proposal.source.id, section: item.proposal.key }
      : { name: "node", id: item.proposal.source.id };
  if (item.source && item.section)
    return { name: "node", id: item.source.id, section: item.section.key };
  if (item.discussion) return { name: "discussion", path: item.discussion.path };
  return { name: "node", id: item.node?.id ?? item.id };
}

type Child =
  /** `alias`: shown again here, its identifiers prefixed (a source in the sources of an element,
   * a knowledge item of the wiki under the part of an index that proposed it). */
  | { kind: "page"; node: WikiNode; alias?: boolean }
  | { kind: "library"; node: WikiNode }
  | { kind: "group"; group: GroupKind; owner: WikiNode; count: number }
  | { kind: "section"; source: WikiNode; section: SourceIndexNode }
  | { kind: "proposal"; proposal: GraphProposal; card: boolean }
  | { kind: "discussion"; entry: DiscussionEntry }
  | { kind: "message"; entry: GraphMessage }
  | { kind: "answer"; card: WikiNode; event: QuizEvent; n: number };

/** The messages of a conversation (with Eugenia's answer being written, if it belongs there). */
function threadWith(
  derived: Derived,
  conversation: string,
  pending: GraphMessage | null | undefined,
): ThreadMessage[] {
  const thread = derived.threads.get(conversation) ?? [];
  return pending?.conversation === conversation ? [...thread, pending.data] : thread;
}

/** The knowledge items of the wiki drawn from a source (extracted from it, or citing it). */
export function drawnFrom(
  derived: Pick<Derived, "tree"> & Partial<Pick<Derived, "knowledgeBySource">>,
  sourceId: string,
): WikiNode[] {
  const { tree } = derived;
  const ids = derived.knowledgeBySource
    ? (derived.knowledgeBySource.get(sourceId) ?? [])
    : [...tree.nodes.values()]
        .filter(
          (n) =>
            n.type === "knowledge" && (n.extractedFrom === sourceId || n.refs.includes(sourceId)),
        )
        .map((n) => n.id);
  return ids.map((id) => tree.nodes.get(id)).filter((n): n is WikiNode => n?.type === "knowledge");
}

/**
 * The flashcards a quiz reviews: those of a branch of the wiki; for a source, those of the
 * knowledge of the wiki drawn from it — the same knowledge, reviewed from the source — and, for a
 * part of its index (`section`), those of the knowledge it proposed.
 */
export function quizCards(
  derived: Pick<Derived, "tree"> & Partial<Pick<Derived, "knowledgeBySource">>,
  node: WikiNode,
  section?: SourceIndexNode,
): WikiNode[] {
  const { tree } = derived;
  if (node.type !== "source") return flashcardsUnder(tree, node.id);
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

/**
 * The knowledge item of the wiki a proposal of the index of a source became, if it was added:
 * drawn from the source, with the same title.
 */
export function addedAs(drawn: readonly WikiNode[], title: string): WikiNode | undefined {
  const key = knowledgeKey(title);
  return drawn.find((n) => knowledgeKey(n.title) === key);
}

/**
 * The knowledge proposed by a part of an index, each with its rank: the knowledge item of the
 * wiki itself once it is added (the same, with its flashcards, its mastery, its quizzes), else the
 * proposal, to add.
 */
function proposals(derived: Derived, source: WikiNode, section: SourceIndexNode): Child[] {
  const drawn = drawnFrom(derived, source.id);
  return section.knowledge.map((candidate, n) => {
    const added = addedAs(drawn, candidate.title);
    return added
      ? { kind: "page" as const, node: added, alias: true }
      : {
          kind: "proposal" as const,
          proposal: { source, key: section.key, n, candidate },
          card: false,
        };
  });
}

/** Children of an element, in display order: its sources, its sub-elements, its discussions. */
function childrenOf(
  derived: Derived,
  item: Pick<
    GraphItem,
    "kind" | "node" | "source" | "section" | "group" | "discussion" | "message" | "proposal"
  >,
  indexes: ReadonlyMap<string, SourceIndexNode | null>,
  options: GraphOptions,
): Child[] | null {
  const { tree } = derived;
  const pages = (ids: readonly string[]): WikiNode[] =>
    ids.map((id) => tree.nodes.get(id)).filter((n): n is WikiNode => n !== undefined);
  /** The two folded groups of a page, around its sub-elements. */
  const around = (node: WikiNode, middle: Child[]): Child[] => {
    const sources = sourcesOf(derived, node).length;
    const discussions = discussionsOf(derived, node.id).length;
    return [
      ...(sources > 0
        ? [{ kind: "group" as const, group: "sources" as const, owner: node, count: sources }]
        : []),
      ...middle,
      ...(discussions > 0
        ? [
            {
              kind: "group" as const,
              group: "discussions" as const,
              owner: node,
              count: discussions,
            },
          ]
        : []),
    ];
  };
  const messages = (
    conversation: DiscussionEntry["path"],
    kind: DiscussionKind,
    parent: string | null,
  ): Child[] => {
    const pending = options.pending;
    return threadWith(derived, conversation, pending)
      .filter((m) => m.parent === parent)
      .map((data) => ({
        kind: "message" as const,
        entry: {
          conversation,
          kind,
          data,
          ...(pending && data === pending.data ? { pending: true } : {}),
        },
      }));
  };
  switch (item.kind) {
    case "library":
      return libraryChildren(derived, options.libraryQuery, options.keep).map((node) => ({
        kind: "page" as const,
        node,
      }));
    case "category": {
      const node = item.node!;
      const kids = pages(node.childIds);
      const library = tree.nodes.get(tree.libraryId);
      return around(node, [
        // The library, at the top under the root of the wiki: its sources.
        ...(node.id === tree.rootId && library
          ? [{ kind: "library" as const, node: library }]
          : []),
        ...kids
          .filter((n) => n.type === "category")
          .map((n) => ({ kind: "page" as const, node: n })),
        ...kids
          .filter((n) => n.type !== "category")
          .map((n) => ({ kind: "page" as const, node: n })),
      ]);
    }
    case "knowledge":
      return around(
        item.node!,
        pages(item.node!.childIds).map((n) => ({ kind: "page" as const, node: n })),
      );
    case "flashcard": {
      // The answers given to it, the latest first.
      const card = item.node!;
      return answersOf(derived, card.id)
        .map((event, n) => ({ kind: "answer" as const, card, event, n }))
        .reverse();
    }
    case "source": {
      const source = item.node!;
      const index = indexes.get(source.id);
      // The parts of the index and the knowledge it proposes are known once it is read.
      if (source.sourceIndex?.root && index === undefined) return null;
      return around(source, [
        ...(index?.children ?? []).map((section) => ({
          kind: "section" as const,
          source,
          section,
        })),
        ...(index ? proposals(derived, source, index) : []),
      ]);
    }
    case "section":
      return [
        ...item.section!.children.map((section) => ({
          kind: "section" as const,
          source: item.source!,
          section,
        })),
        ...proposals(derived, item.source!, item.section!),
      ];
    case "proposal": {
      // Its flashcard, when the index proposes one.
      const { candidate } = item.proposal!;
      return candidate.question.trim() && candidate.answer.trim()
        ? [{ kind: "proposal" as const, proposal: item.proposal!, card: true }]
        : [];
    }
    case "group": {
      const { kind, owner } = item.group!;
      if (kind === "sources")
        return sourcesOf(derived, owner).map((node) => ({
          kind: "page" as const,
          node,
          alias: true,
        }));
      return discussionsOf(derived, owner.id).map((entry) => ({
        kind: "discussion" as const,
        entry,
      }));
    }
    case "discussion": {
      const entry = item.discussion!;
      return messages(entry.path, entry.meta.kind, null);
    }
    case "message": {
      const m = item.message!;
      return m.pending ? [] : messages(m.conversation, m.kind, m.data.id);
    }
    default:
      return [];
  }
}

/** A discussion has its card in the graph; a quiz does not (its answers are in the flashcards). */
function inGraph(entry: DiscussionEntry): boolean {
  return entry.meta.kind !== "quiz";
}

function kindOf(derived: Pick<Derived, "tree">, node: WikiNode): GraphKind {
  if (node.id === derived.tree.libraryId) return "library";
  if (node.type === "knowledge" || node.type === "flashcard" || node.type === "source") {
    return node.type;
  }
  return "category";
}

/** The first line of a message, as its title. */
function messageTitle(content: string): string {
  return truncate(markdownToText(content).split("\n")[0] ?? "", 90) || "…";
}

const GROUP_TITLES: Record<GroupKind, string> = {
  sources: "Sources",
  discussions: "Discussions",
};

type Base = Omit<GraphItem, "id" | "childCount" | "expandable" | "expanded" | "depth">;

function baseOf(derived: Derived, child: Child, parentId: string): Base {
  switch (child.kind) {
    case "page":
    case "library":
      return {
        ref: child.node.id,
        kind: kindOf(derived, child.node),
        title: child.kind === "library" ? "Library" : child.node.title,
        parentId,
        node: child.node,
      };
    case "group":
      return {
        ref: groupGraphId(child.group, child.owner.id),
        kind: "group",
        title: GROUP_TITLES[child.group],
        parentId,
        group: { kind: child.group, owner: child.owner },
      };
    case "section":
      return {
        ref: sectionGraphId(child.source.id, child.section.key),
        kind: "section",
        title: child.section.name,
        parentId,
        source: child.source,
        section: child.section,
      };
    case "proposal": {
      const { source, key, n, candidate } = child.proposal;
      return {
        ref: proposalGraphId(source.id, key, n, child.card),
        kind: child.card ? "proposed-card" : "proposal",
        title: child.card ? candidate.question : candidate.title,
        parentId,
        proposal: child.proposal,
      };
    }
    case "discussion":
      return {
        ref: discussionGraphId(child.entry.path),
        kind: "discussion",
        title: child.entry.meta.title || "Discussion",
        parentId,
        discussion: child.entry,
      };
    case "message":
      return {
        ref: messageGraphId(child.entry.conversation, child.entry.data.id),
        kind: "message",
        title: messageTitle(child.entry.data.content),
        parentId,
        message: child.entry,
      };
    case "answer":
      return {
        ref: answerGraphId(child.card.id, child.n),
        kind: "answer",
        title: child.event.answer?.trim() || "No answer typed",
        parentId,
        answer: child.event,
        card: child.card,
      };
  }
}

/**
 * Visible items of the graph from the root of the wiki: the root, then the children of every
 * unfolded item. A source whose index is not loaded yet counts as unfoldable. The sources of an
 * element other than the library are shown with the prefix of their group.
 */
export function buildGraph(
  derived: Derived,
  expanded: ReadonlySet<string>,
  indexes: ReadonlyMap<string, SourceIndexNode | null>,
  options: GraphOptions = {},
): { items: GraphItem[]; edges: GraphEdge[] } {
  const items: GraphItem[] = [];
  const edges: GraphEdge[] = [];
  const root = derived.tree.nodes.get(derived.tree.rootId)!;
  const visit = (base: Base, prefix: string, depth: number): void => {
    const id = prefix + base.ref;
    const children = childrenOf(derived, base, indexes, options);
    const known = children ?? [];
    const expandable = children === null || known.length > 0;
    // The root is always unfolded.
    const open = expandable && (depth === 0 || expanded.has(id));
    items.push({ ...base, id, depth, childCount: known.length, expandable, expanded: open });
    if (base.parentId)
      edges.push({ id: `${base.parentId}->${id}`, source: base.parentId, target: id });
    if (!open) return;
    // Under the sources of an element (not the library), the identifiers take its prefix.
    // A child shown again here (an alias) prefixes its identifiers, and those of its subtree,
    // with the identifier of its parent.
    for (const child of known) {
      const alias = child.kind === "page" && child.alias === true;
      visit(baseOf(derived, child, id), alias ? `${id}~` : prefix, depth + 1);
    }
  };
  visit({ ref: root.id, kind: "category", title: root.title, parentId: null, node: root }, "", 0);
  return { items, edges };
}

/**
 * The branch of the graph down to an element (the root of the wiki first, the element last),
 * from its identifier in the graph (see `GraphItem.id`); null when the element is not in the
 * graph (an unknown page, discussion or message, a quiz, an empty group). The parts of an index
 * and the knowledge they propose are found from their key, before the index is read.
 */
export function graphPath(
  derived: Derived,
  id: string,
  pending: GraphMessage | null = null,
): string[] | null {
  const { tree, hierarchy } = derived;
  // An element shown again (`<parent>~<identifier>`): the branch of its parent, then its own
  // from it down, prefixed — a source in the sources of an element, a knowledge item of the wiki
  // under the part of an index that proposed it.
  const tilde = id.lastIndexOf("~");
  if (tilde > 0) {
    const mount = id.slice(0, tilde);
    const above = graphPath(derived, mount, pending);
    const below = graphPath(derived, id.slice(tilde + 1), pending);
    if (!above || !below) return null;
    const local = mount.slice(mount.lastIndexOf("~") + 1);
    let start: string | undefined;
    if (local.startsWith("sources:")) {
      const owner = tree.nodes.get(local.slice("sources:".length));
      start = below[1] === tree.libraryId ? below[2] : undefined;
      if (!owner || !sourcesOf(derived, owner).some((s) => s.id === start)) return null;
    } else {
      const source = local.split("#")[0]!;
      start = below.find((step) => tree.nodes.get(step)?.type === "knowledge");
      const knowledge = start ? tree.nodes.get(start) : undefined;
      if (!knowledge || !(knowledge.extractedFrom === source || knowledge.refs.includes(source)))
        return null;
    }
    return [...above, ...below.slice(below.indexOf(start!)).map((step) => `${mount}~${step}`)];
  }
  if (id === tree.libraryId) return [tree.rootId, tree.libraryId];
  for (const kind of ["sources", "discussions"] as const) {
    if (!id.startsWith(`${kind}:`)) continue;
    const owner = tree.nodes.get(id.slice(kind.length + 1));
    if (!owner) return null;
    const count =
      kind === "sources"
        ? sourcesOf(derived, owner).length
        : discussionsOf(derived, owner.id).length;
    const above = count > 0 ? graphPath(derived, owner.id, pending) : null;
    return above && [...above, id];
  }
  const proposal = readProposalGraphId(id);
  if (proposal) {
    const above = graphPath(
      derived,
      proposal.key ? sectionGraphId(proposal.source, proposal.key) : proposal.source,
      pending,
    );
    const own = proposalGraphId(proposal.source, proposal.key, proposal.n);
    return above && (proposal.card ? [...above, own, id] : [...above, id]);
  }
  const message = readMessageGraphId(id);
  if (message) {
    const thread = threadWith(derived, message.conversation, pending);
    const byId = new Map(thread.map((m) => [m.id, m]));
    const chain: string[] = [];
    for (let at = byId.get(message.message); at; at = at.parent ? byId.get(at.parent) : undefined) {
      if (chain.length > thread.length) return null;
      chain.unshift(messageGraphId(message.conversation, at.id));
    }
    if (chain.length === 0) return null;
    const above = graphPath(derived, discussionGraphId(message.conversation), pending);
    return above && [...above, ...chain];
  }
  const answer = readAnswerGraphId(id);
  if (answer) {
    if (answer.n >= answersOf(derived, answer.card).length) return null;
    const above = graphPath(derived, answer.card, pending);
    return above && [...above, id];
  }
  if (id.startsWith("discussion:")) {
    const path = id.slice("discussion:".length);
    const place = hierarchy.placeOf.get(path);
    if (place === undefined || !discussionsOf(derived, place).some((e) => e.path === path))
      return null;
    const above = graphPath(derived, groupGraphId("discussions", place), pending);
    return above && [...above, id];
  }
  const hash = id.indexOf("#");
  if (hash >= 0) {
    const sourceId = id.slice(0, hash);
    const parts = id
      .slice(hash + 1)
      .split("/")
      .filter(Boolean);
    const above = graphPath(derived, sourceId, pending);
    return (
      above && [
        ...above,
        ...parts.map((_, i) => sectionGraphId(sourceId, parts.slice(0, i + 1).join("/"))),
      ]
    );
  }
  const node = tree.nodes.get(id);
  if (!node) return null;
  // Every source is in the library.
  if (node.type === "source") return node.virtual ? null : [tree.rootId, tree.libraryId, node.id];
  if (node.id !== tree.rootId && node.parentId === null) return null;
  return [...hierarchyAncestors(tree, node).map((a) => a.id), node.id];
}

/** The graph around the active item (see `focusGraph`). */
export interface FocusGraph {
  items: GraphItem[];
  edges: GraphEdge[];
  /** From the root down to the active item. */
  branch: string[];
  /** The line of the layout: the branch, continued below the active item by the trail. */
  line: string[];
  activeId: string;
}

/**
 * The items shown around the active one: its branch from the root, its siblings and its
 * children — nothing else. `path`: the branch wanted, root first; it stops where it no longer
 * matches the wiki (a page moved or deleted), the deepest item still there being the active one.
 */
export function focusGraph(
  derived: Derived,
  path: readonly string[],
  indexes: ReadonlyMap<string, SourceIndexNode | null>,
  options: GraphOptions & { trail?: ReadonlyMap<string, string> } = {},
): FocusGraph {
  const trail = options.trail ?? new Map<string, string>();
  const graphOptions: GraphOptions = {
    ...options,
    keep: new Set([...path, ...(options.keep ?? [])]),
  };
  const full = buildGraph(derived, new Set(path), indexes, graphOptions);
  const byId = new Map(full.items.map((i) => [i.id, i]));
  const branch = [full.items[0]!.id];
  if (path[0] === branch[0]) {
    for (const id of path.slice(1)) {
      if (byId.get(id)?.parentId !== branch.at(-1)) break;
      branch.push(id);
    }
  }
  const activeId = branch.at(-1)!;
  const parentId = byId.get(activeId)!.parentId;
  const onBranch = new Set(branch);
  const items = full.items.filter(
    (i) =>
      onBranch.has(i.id) ||
      i.parentId === activeId ||
      (parentId !== null && i.parentId === parentId),
  );
  const shown = new Set(items.map((i) => i.id));
  const edges = full.edges.filter((e) => shown.has(e.source) && shown.has(e.target));
  return { items, edges, branch, line: alignedBranch(items, activeId, trail), activeId };
}

export interface Size {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

type TreeItem = Pick<GraphItem, "id" | "parentId" | "depth">;

/**
 * The branch from the root of the graph down to `id` (root first); empty when `id` is not shown.
 */
export function branchTo(items: readonly TreeItem[], id: string): string[] {
  const parents = new Map(items.map((i) => [i.id, i.parentId]));
  if (!parents.has(id)) return [];
  const branch: string[] = [];
  for (let at: string | null | undefined = id; at != null; at = parents.get(at)) {
    if (branch.length > items.length) break;
    branch.push(at);
  }
  return branch.reverse();
}

/** The trail (parent → child last visited) with every step of this branch recorded. */
export function recordTrail(
  trail: ReadonlyMap<string, string>,
  branch: readonly string[],
): Map<string, string> {
  const next = new Map(trail);
  for (let i = 0; i + 1 < branch.length; i++) next.set(branch[i]!, branch[i + 1]!);
  return next;
}

/**
 * The line of the layout: the branch from the root to the active item, continued below it by the
 * children last visited (`trail`) while they are shown — going back up to a parent then down
 * again leaves the layout where it was.
 */
export function alignedBranch(
  items: readonly TreeItem[],
  activeId: string,
  trail: ReadonlyMap<string, string>,
): string[] {
  const line = branchTo(items, activeId);
  if (line.length === 0) return line;
  const parents = new Map(items.map((i) => [i.id, i.parentId]));
  for (let next = trail.get(activeId); next !== undefined; next = trail.get(next)) {
    if (parents.get(next) !== line.at(-1) || line.includes(next)) break;
    line.push(next);
  }
  return line;
}

/**
 * Positions (top left corner) of a tree laid out from left to right: one column per depth, as
 * wide as its widest card. Each column is stacked on its own, the children of an item kept
 * together: the line (the branch of the active item, see `alignedBranch`) is a horizontal line at
 * y = 0, the other children of its items right above and below it, in order; elsewhere the
 * children of an item are centered on it. A column only pushes apart what would overlap in it:
 * many children of an item never push its siblings away. Sizes are those measured on screen (or
 * an estimate before the first measure).
 */
export function layoutTree(
  items: readonly TreeItem[],
  size: (id: string) => Size,
  options: { columnGap?: number; rowGap?: number; line?: readonly string[] } = {},
): Map<string, Point> {
  const columnGap = options.columnGap ?? 72;
  const gap = options.rowGap ?? 14;
  const widths: number[] = [];
  for (const item of items) {
    widths[item.depth] = Math.max(widths[item.depth] ?? 0, size(item.id).width);
  }
  const columns: number[] = [];
  widths.forEach((_, depth) => {
    columns[depth] = depth === 0 ? 0 : columns[depth - 1]! + (widths[depth - 1] ?? 0) + columnGap;
  });

  const roots: string[] = [];
  const children = new Map<string, string[]>();
  for (const item of items) {
    if (item.parentId === null) roots.push(item.id);
    else children.set(item.parentId, [...(children.get(item.parentId) ?? []), item.id]);
  }
  const height = (id: string): number => size(id).height;
  const extent = (ids: readonly string[]): number =>
    ids.reduce((sum, id) => sum + height(id), 0) + Math.max(0, ids.length - 1) * gap;

  // Only a real branch from a root is aligned.
  const line: string[] = [];
  for (const id of options.line ?? []) {
    const parent = line.at(-1);
    if (parent === undefined ? !roots.includes(id) : !children.get(parent)?.includes(id)) break;
    line.push(id);
  }
  if (line.length === 0 && roots[0] !== undefined) line.push(roots[0]);
  const onLine = new Set(line);

  /** A group of siblings, from `top` down, in order. */
  type Group = { ids: string[]; top: number };
  const center = new Map<string, number>();
  const settle = (groups: Group[], anchor: number): void => {
    // The anchor stays; the groups above go up, those below go down, as far as needed.
    for (let i = anchor - 1; i >= 0; i--) {
      const below = groups[i + 1]!;
      groups[i]!.top = Math.min(groups[i]!.top, below.top - gap - extent(groups[i]!.ids));
    }
    for (let i = anchor + 1; i < groups.length; i++) {
      const above = groups[i - 1]!;
      groups[i]!.top = Math.max(groups[i]!.top, above.top + extent(above.ids) + gap);
    }
    for (const { ids, top } of groups) {
      let at = top;
      for (const id of ids) {
        center.set(id, at + height(id) / 2);
        at += height(id) + gap;
      }
    }
  };
  /** Where a group starts: its item on the line on y = 0, else centered on `middle`. */
  const topOf = (ids: readonly string[], middle: number): number => {
    const k = ids.findIndex((id) => onLine.has(id));
    if (k < 0) return middle - extent(ids) / 2;
    return -extent(ids.slice(0, k)) - (k > 0 ? gap : 0) - height(ids[k]!) / 2;
  };

  settle([{ ids: roots, top: topOf(roots, 0) }], 0);
  let previous = roots;
  for (;;) {
    // The groups of the next column, in the order of their parents down this one.
    const parents = [...previous].sort((a, b) => center.get(a)! - center.get(b)!);
    const groups: Group[] = parents.flatMap((parent) => {
      const ids = children.get(parent) ?? [];
      return ids.length > 0 ? [{ ids, top: topOf(ids, center.get(parent)!) }] : [];
    });
    if (groups.length === 0) break;
    // The children of the item of the line (it stays where it is), else the group nearest to 0.
    let anchor = parents.filter((p) => children.has(p)).findIndex((p) => onLine.has(p));
    if (anchor < 0) {
      const distance = (g: Group): number => Math.abs(g.top + extent(g.ids) / 2);
      anchor = groups.reduce((best, g, i) => (distance(g) < distance(groups[best]!) ? i : best), 0);
    }
    settle(groups, anchor);
    previous = groups.flatMap((g) => g.ids);
  }

  const positions = new Map<string, Point>();
  for (const item of items) {
    positions.set(item.id, {
      x: columns[item.depth] ?? 0,
      y: (center.get(item.id) ?? 0) - height(item.id) / 2,
    });
  }
  return positions;
}
