/**
 * The unified graph (§9.2, view 7): the common hierarchy of the wiki as one tree — categories,
 * knowledge items and their flashcards, the sources filed in the categories and the sections
 * of their index, the discussions placed under the pages. Only the links of this tree are
 * drawn. Around the active item, only its branch from the root, its siblings and its children
 * are shown; the layout is computed (a tree from left to right, or concentric circles around
 * the root), never dragged, and the branch of the active item lies on one straight line.
 *
 * This module has no React dependency: it builds the visible items and their positions.
 */
import {
  hierarchyAncestors,
  markdownToText,
  truncate,
  type DiscussionKind,
  type SourceIndexNode,
  type ThreadMessage,
  type WikiNode,
} from "@openeugenia/core";
import type { Route } from "./router.ts";
import type { Derived, DiscussionEntry } from "./workspace.ts";

export type GraphKind =
  "category" | "knowledge" | "flashcard" | "source" | "section" | "discussion" | "message";

export interface GraphItem {
  /** Page identifier, `<source id>#<path>` for a section, `discussion:<path>` for a discussion. */
  id: string;
  kind: GraphKind;
  title: string;
  parentId: string | null;
  depth: number;
  /** Number of children, when known (the sections of an index are known once it is loaded). */
  childCount: number;
  /** The item has (or may have) children. */
  expandable: boolean;
  expanded: boolean;
  /** Page (category, knowledge, flashcard, source). */
  node?: WikiNode;
  /** Section: its source and its node in the index. */
  source?: WikiNode;
  section?: SourceIndexNode;
  /** Discussion. */
  discussion?: DiscussionEntry;
  /** Message of a conversation (discussion mode): its conversation, itself. */
  message?: GraphMessage;
}

/** A message in the discussion mode of the graph. */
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

export function discussionGraphId(path: string): string {
  return `discussion:${path}`;
}

export function sectionGraphId(sourceId: string, key: string): string {
  return `${sourceId}#${key}`;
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

/**
 * The page of an element: its own page, the page of a part of an index, a discussion (that of a
 * message).
 */
export function pageRoute(
  item: Pick<GraphItem, "id" | "node" | "source" | "section" | "discussion" | "message">,
): Route {
  if (item.message) return { name: "discussion", path: item.message.conversation };
  if (item.source && item.section)
    return { name: "node", id: item.source.id, section: item.section.key };
  if (item.discussion) return { name: "discussion", path: item.discussion.path };
  return { name: "node", id: item.node?.id ?? item.id };
}

type Child =
  | { kind: "page"; node: WikiNode }
  | { kind: "section"; source: WikiNode; section: SourceIndexNode }
  | { kind: "discussion"; entry: DiscussionEntry };

/** Children of an element, in display order: categories, knowledge, sources, discussions. */
function childrenOf(
  derived: Derived,
  item: Pick<GraphItem, "kind" | "node" | "source" | "section">,
  indexes: ReadonlyMap<string, SourceIndexNode | null>,
): Child[] | null {
  const { tree, hierarchy } = derived;
  const discussions = (id: string): Child[] =>
    (hierarchy.discussionsAt.get(id) ?? [])
      .filter((entry) => inGraph(entry))
      .map((entry) => ({ kind: "discussion" as const, entry }));
  const pages = (ids: readonly string[]): WikiNode[] =>
    ids.map((id) => tree.nodes.get(id)).filter((n): n is WikiNode => n !== undefined);
  switch (item.kind) {
    case "category": {
      const node = item.node!;
      const kids = pages(node.childIds);
      return [
        ...kids
          .filter((n) => n.type === "category")
          .map((n) => ({ kind: "page" as const, node: n })),
        ...kids
          .filter((n) => n.type !== "category")
          .map((n) => ({ kind: "page" as const, node: n })),
        ...(hierarchy.sourcesAt.get(node.id) ?? []).map((n) => ({
          kind: "page" as const,
          node: n,
        })),
        ...discussions(node.id),
      ];
    }
    case "knowledge":
      return [
        ...pages(item.node!.childIds).map((n) => ({ kind: "page" as const, node: n })),
        ...discussions(item.node!.id),
      ];
    case "source": {
      const source = item.node!;
      const index = indexes.get(source.id);
      // The sections are known once the index is read.
      if (source.sourceIndex?.root && index === undefined) return null;
      return [
        ...(index?.children ?? []).map((section) => ({
          kind: "section" as const,
          source,
          section,
        })),
        ...discussions(source.id),
      ];
    }
    case "section":
      return item.section!.children.map((section) => ({
        kind: "section" as const,
        source: item.source!,
        section,
      }));
    default:
      return [];
  }
}

/** A discussion has its card in the graph; a quiz does not (its answers are in the flashcards). */
function inGraph(entry: DiscussionEntry): boolean {
  return entry.meta.kind !== "quiz";
}

function kindOf(node: WikiNode): GraphKind {
  if (node.type === "knowledge" || node.type === "flashcard" || node.type === "source") {
    return node.type;
  }
  return "category";
}

/**
 * Visible items of the graph from a focus node: the focus, then the children of every unfolded
 * item. A source whose index is not loaded yet counts as unfoldable.
 */
export function buildGraph(
  derived: Derived,
  focusId: string,
  expanded: ReadonlySet<string>,
  indexes: ReadonlyMap<string, SourceIndexNode | null>,
): { items: GraphItem[]; edges: GraphEdge[] } {
  const items: GraphItem[] = [];
  const edges: GraphEdge[] = [];
  const focus = derived.tree.nodes.get(focusId) ?? derived.tree.nodes.get(derived.tree.rootId)!;
  const visit = (
    base: Omit<GraphItem, "childCount" | "expandable" | "expanded" | "depth">,
    depth: number,
  ): void => {
    const children = childrenOf(derived, base, indexes);
    const known = children ?? [];
    const expandable = children === null || known.length > 0;
    // The focus is always unfolded.
    const open = expandable && (depth === 0 || expanded.has(base.id));
    items.push({ ...base, depth, childCount: known.length, expandable, expanded: open });
    if (base.parentId) {
      edges.push({ id: `${base.parentId}->${base.id}`, source: base.parentId, target: base.id });
    }
    if (!open) return;
    for (const child of known) {
      if (child.kind === "page") {
        visit(
          {
            id: child.node.id,
            kind: kindOf(child.node),
            title: child.node.title,
            parentId: base.id,
            node: child.node,
          },
          depth + 1,
        );
      } else if (child.kind === "section") {
        visit(
          {
            id: sectionGraphId(child.source.id, child.section.key),
            kind: "section",
            title: child.section.name,
            parentId: base.id,
            source: child.source,
            section: child.section,
          },
          depth + 1,
        );
      } else {
        visit(
          {
            id: discussionGraphId(child.entry.path),
            kind: "discussion",
            title: child.entry.meta.title || "Discussion",
            parentId: base.id,
            discussion: child.entry,
          },
          depth + 1,
        );
      }
    }
  };
  visit({ id: focus.id, kind: kindOf(focus), title: focus.title, parentId: null, node: focus }, 0);
  return { items, edges };
}

/**
 * The branch of the graph of the whole wiki down to an element (its root first, the element
 * last), from its identifier in the graph (see `GraphItem.id`); null when the element is not in
 * the graph (a source filed in no category, an unknown page or discussion, a quiz). The parts of an index
 * are found from their key (a folder path), before the index is read.
 */
export function graphPath(derived: Derived, id: string): string[] | null {
  const { tree, hierarchy } = derived;
  if (id.startsWith("message:")) return null;
  if (id.startsWith("discussion:")) {
    const path = id.slice("discussion:".length);
    const place = hierarchy.placeOf.get(path);
    const entry = place === undefined ? undefined : hierarchy.discussionsAt.get(place);
    if (!entry?.some((e) => e.path === path && inGraph(e))) return null;
    const above = graphPath(derived, place!);
    return above && [...above, id];
  }
  const hash = id.indexOf("#");
  if (hash >= 0) {
    const sourceId = id.slice(0, hash);
    const parts = id
      .slice(hash + 1)
      .split("/")
      .filter(Boolean);
    const above = graphPath(derived, sourceId);
    return (
      above && [
        ...above,
        ...parts.map((_, i) => sectionGraphId(sourceId, parts.slice(0, i + 1).join("/"))),
      ]
    );
  }
  const node = tree.nodes.get(id);
  if (!node) return null;
  if (node.type === "source" && (node.virtual || !node.filedIn || !tree.nodes.has(node.filedIn)))
    return null;
  if (node.type !== "source" && node.id !== tree.rootId && node.parentId === null) return null;
  return [...hierarchyAncestors(tree, node).map((a) => a.id), node.id];
}

/** The graph around the active item (see `focusGraph`). */
export interface FocusGraph {
  items: GraphItem[];
  edges: GraphEdge[];
  /** From the root down to the active item. */
  branch: string[];
  activeId: string;
}

/**
 * The items shown around the active one: its branch from the root, its siblings and its
 * children — nothing else. `path`: the branch wanted, root first; it stops where it no longer
 * matches the wiki (a page moved or deleted), the deepest item still there being the active one.
 */
export function focusGraph(
  derived: Derived,
  focusId: string,
  path: readonly string[],
  indexes: ReadonlyMap<string, SourceIndexNode | null>,
): FocusGraph {
  const full = buildGraph(derived, focusId, new Set(path), indexes);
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
  return { items, edges, branch, activeId };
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

/** The messages of the discussion mode around one page (see `talkGraph`). */
export interface TalkGraph {
  /** The messages shown (the page itself is not among them). */
  items: GraphItem[];
  edges: GraphEdge[];
  /** From the page down to the active message (the page alone when it is the active one). */
  branch: string[];
  /** The branch, continued below the active message by the answers last visited (or newest). */
  line: string[];
  activeId: string;
}

/** The conversations of a page: those started from it (or about it); the root has the others. */
export function conversationsOf(derived: Derived, nodeId: string): DiscussionEntry[] {
  const own = derived.discussionsByNode.get(nodeId) ?? [];
  const loose =
    nodeId === derived.tree.rootId
      ? derived.discussions.filter((d) => !d.meta.about && !d.meta.scope_node)
      : [];
  return [...own, ...loose].filter((d) => derived.threads.has(d.path));
}

/** The page a conversation is held under in the discussion mode. */
export function conversationPage(derived: Derived, entry: DiscussionEntry): string {
  const id = entry.meta.about ?? entry.meta.scope_node;
  return id && derived.tree.nodes.has(id) ? id : derived.tree.rootId;
}

/**
 * The discussion mode of the graph around a page: its conversations as one tree of messages
 * under it — each conversation started by a message answering the page, each message answered
 * by the messages that reply to it, from the oldest to the newest. Shown: the branch from the
 * page down to the active message (`wanted`, else the page), the other answers to the message
 * it answers, its own answers, and below it the conversation followed down through the answers
 * last visited (`trail`), else the newest ones. `pending`: Eugenia's answer being written.
 */
export function talkGraph(
  derived: Derived,
  nodeId: string,
  wanted: string | undefined,
  trail: ReadonlyMap<string, string>,
  pending: GraphMessage | null = null,
): TalkGraph {
  const all: GraphItem[] = [];
  const conversations = conversationsOf(derived, nodeId).slice().reverse();
  for (const entry of conversations) {
    const thread = derived.threads.get(entry.path)!;
    const messages = pending?.conversation === entry.path ? [...thread, pending.data] : thread;
    for (const m of messages) {
      all.push({
        id: messageGraphId(entry.path, m.id),
        kind: "message",
        title: truncate(markdownToText(m.content).split("\n")[0] ?? "", 90) || "…",
        parentId: m.parent ? messageGraphId(entry.path, m.parent) : nodeId,
        depth: 0,
        childCount: 0,
        expandable: false,
        expanded: false,
        message: {
          conversation: entry.path,
          kind: entry.meta.kind,
          data: m,
          ...(pending && m === pending.data ? { pending: true } : {}),
        },
      });
    }
  }
  const byId = new Map(all.map((i) => [i.id, i]));
  const children = new Map<string, GraphItem[]>();
  for (const item of all) {
    children.set(item.parentId!, [...(children.get(item.parentId!) ?? []), item]);
  }
  const kidsOf = (id: string): GraphItem[] => children.get(id) ?? [];
  // Depths, from the page down.
  const depthOf = (item: GraphItem): number => {
    let depth = 1;
    for (let at = byId.get(item.parentId!); at && depth <= all.length; at = byId.get(at.parentId!))
      depth++;
    return depth;
  };
  for (const item of all) {
    item.depth = depthOf(item);
    item.childCount = kidsOf(item.id).length;
    item.expandable = item.childCount > 0;
  }

  const activeId = wanted && byId.has(wanted) ? wanted : nodeId;
  const branch: string[] = [];
  for (let at: string | undefined = activeId; at && at !== nodeId; at = byId.get(at)?.parentId!)
    branch.unshift(at);
  branch.unshift(nodeId);
  const continuation: string[] = [];
  for (let at = activeId; ;) {
    const kids = kidsOf(at);
    const next = kids.find((k) => k.id === trail.get(at)) ?? kids.at(-1);
    if (!next || continuation.length > all.length) break;
    continuation.push(next.id);
    at = next.id;
  }
  const parentOfActive = byId.get(activeId)?.parentId ?? null;
  const shown = new Set<string>([...branch, ...continuation]);
  for (const item of all) {
    if (item.parentId === activeId || (parentOfActive !== null && item.parentId === parentOfActive))
      shown.add(item.id);
  }
  shown.delete(nodeId);
  const items = all.filter((i) => shown.has(i.id));
  for (const item of items) item.expanded = kidsOf(item.id).some((k) => shown.has(k.id));
  const edges = items.map((i) => ({
    id: `${i.parentId}->${i.id}`,
    source: i.parentId!,
    target: i.id,
  }));
  return { items, edges, branch, line: [...branch, ...continuation], activeId };
}

/**
 * Positions (top left corner) of the discussion mode: a tree from top to bottom — the page at the
 * top, at (0, 0) the middle of its top edge; one row per depth, as high as its highest card; the
 * line (the branch and its continuation) straight down, the other answers on both sides. The
 * same layout as `layoutTree`, turned a quarter.
 */
export function layoutTalk(
  nodeId: string,
  items: readonly Pick<GraphItem, "id" | "parentId" | "depth">[],
  size: (id: string) => Size,
  options: { rowGap?: number; columnGap?: number; line?: readonly string[] } = {},
): Map<string, Point> {
  const turned = (id: string): Size => {
    const s = size(id);
    return { width: s.height, height: s.width };
  };
  const positions = layoutTree([{ id: nodeId, parentId: null, depth: 0 }, ...items], turned, {
    columnGap: options.rowGap ?? 36,
    rowGap: options.columnGap ?? 20,
    line: options.line ?? [],
  });
  const out = new Map<string, Point>();
  for (const [id, p] of positions) out.set(id, { x: p.y, y: p.x });
  return out;
}
