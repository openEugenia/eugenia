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
import type { SourceIndexNode, WikiNode } from "@openeugenia/core";
import type { Derived, DiscussionEntry } from "./workspace.ts";

export type GraphKind =
  "category" | "knowledge" | "flashcard" | "source" | "section" | "discussion";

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
    (hierarchy.discussionsAt.get(id) ?? []).map((entry) => ({
      kind: "discussion" as const,
      entry,
    }));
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

interface Shape {
  roots: string[];
  children: Map<string, string[]>;
}

function shapeOf(items: readonly TreeItem[]): Shape {
  const roots: string[] = [];
  const children = new Map<string, string[]>();
  for (const item of items) {
    if (item.parentId === null) roots.push(item.id);
    else children.set(item.parentId, [...(children.get(item.parentId) ?? []), item.id]);
  }
  return { roots, children };
}

/**
 * Positions along the axis that runs across the depths (the center of each item), shared by both
 * layouts. The line (`line`: root first, each item a child of the previous one) lies on 0; at each
 * of its items, the other children are stacked on both sides of the branch that follows — those
 * before it on the negative side, those after on the positive side, in order. Every other branch
 * is a block, each item centered on the block of its children (the last item of the line too).
 * `start` and `end` bound everything.
 */
function stack(
  { roots, children }: Shape,
  line: readonly string[],
  extent: (id: string) => number,
  gap: number,
): { center: Map<string, number>; start: number; end: number } {
  const center = new Map<string, number>();
  const kidsOf = (id: string): string[] => children.get(id) ?? [];
  const blocks = new Map<string, number>();
  const kidsExtent = (kids: readonly string[]): number =>
    kids.reduce((sum, kid) => sum + block(kid), 0) + Math.max(0, kids.length - 1) * gap;
  const block = (id: string): number => {
    let value = blocks.get(id);
    if (value === undefined) {
      value = Math.max(extent(id), kidsExtent(kidsOf(id)));
      blocks.set(id, value);
    }
    return value;
  };
  const place = (id: string, start: number): void => {
    const total = block(id);
    center.set(id, start + total / 2);
    const kids = kidsOf(id);
    let at = start + (total - kidsExtent(kids)) / 2;
    for (const kid of kids) {
      place(kid, at);
      at += block(kid) + gap;
    }
  };

  // Only a real branch from a root is aligned.
  const valid: string[] = [];
  for (const id of line) {
    const parent = valid.at(-1);
    if (parent === undefined ? !roots.includes(id) : !kidsOf(parent).includes(id)) break;
    valid.push(id);
  }
  if (valid.length === 0 && roots[0] !== undefined) valid.push(roots[0]);
  const last = valid.at(-1);
  if (last === undefined) return { center, start: 0, end: 0 };

  let start = -block(last) / 2;
  let end = block(last) / 2;
  place(last, start);
  for (let i = valid.length - 2; i >= 0; i--) {
    const id = valid[i]!;
    const kids = kidsOf(id);
    const k = kids.indexOf(valid[i + 1]!);
    for (let j = k - 1; j >= 0; j--) {
      start -= block(kids[j]!) + gap;
      place(kids[j]!, start);
    }
    for (let j = k + 1; j < kids.length; j++) {
      place(kids[j]!, end + gap);
      end += gap + block(kids[j]!);
    }
    // Its own card counts only for what is stacked around it at the level above.
    center.set(id, 0);
    start = Math.min(start, -extent(id) / 2);
    end = Math.max(end, extent(id) / 2);
  }
  for (const root of roots) {
    if (root === valid[0]) continue;
    place(root, end + gap * 4);
    end += gap * 4 + block(root);
  }
  return { center, start, end };
}

/**
 * Positions (top left corner) of a tree laid out from left to right: one column per depth, as
 * wide as its widest card. The line (the branch of the active item, see `alignedBranch`) is a
 * horizontal line at y = 0, the other children of its items above and below it; elsewhere each
 * item is centered on the block of its children. Sizes are those measured on screen (or an
 * estimate before the first measure).
 */
export function layoutTree(
  items: readonly TreeItem[],
  size: (id: string) => Size,
  options: { columnGap?: number; rowGap?: number; line?: readonly string[] } = {},
): Map<string, Point> {
  const columnGap = options.columnGap ?? 72;
  const rowGap = options.rowGap ?? 14;
  const widths: number[] = [];
  for (const item of items) {
    widths[item.depth] = Math.max(widths[item.depth] ?? 0, size(item.id).width);
  }
  const columns: number[] = [];
  widths.forEach((_, depth) => {
    columns[depth] = depth === 0 ? 0 : columns[depth - 1]! + (widths[depth - 1] ?? 0) + columnGap;
  });
  const { center } = stack(shapeOf(items), options.line ?? [], (id) => size(id).height, rowGap);
  const positions = new Map<string, Point>();
  for (const item of items) {
    positions.set(item.id, {
      x: columns[item.depth] ?? 0,
      y: (center.get(item.id) ?? 0) - size(item.id).height / 2,
    });
  }
  return positions;
}

export interface RadialLayout {
  /** Top left corner of each card. */
  positions: Map<string, Point>;
  /** Radius of the circle of each depth (0 for the root, at the center). */
  radii: number[];
}

/** Cards on one circle (sorted by `along`) that stay apart at this radius. */
function apart(
  around: readonly { along: number; size: Size }[],
  radius: number,
  gap: number,
): boolean {
  const at = (along: number): Point => ({
    x: radius * Math.cos(along / radius),
    y: radius * Math.sin(along / radius),
  });
  return around.every((a, i) => {
    // Neighbours, and the last and the first behind the root.
    const b = around[(i + 1) % around.length]!;
    if (around.length < 2 || (around.length === 2 && i === 1)) return true;
    const p = at(a.along);
    const q = at(b.along);
    return (
      Math.abs(p.x - q.x) >= (a.size.width + b.size.width) / 2 + gap ||
      Math.abs(p.y - q.y) >= (a.size.height + b.size.height) / 2 + gap
    );
  });
}

/**
 * Positions of a tree laid out in concentric circles: the root at the center (0, 0), the items of
 * each depth on one circle. The line (see `alignedBranch`) is a ray from the center to the right;
 * along each circle, the cards keep the distances they have down a column of the tree (`layoutTree`)
 * — the other children of the items of the line spread above and below the ray, in order. Each
 * circle is far enough from the previous one, whatever the angles, and large enough for its cards
 * not to overlap (it grows until they don't). A single root is expected.
 */
export function layoutRadial(
  items: readonly TreeItem[],
  size: (id: string) => Size,
  options: { ringGap?: number; rowGap?: number; line?: readonly string[] } = {},
): RadialLayout {
  const ringGap = options.ringGap ?? 56;
  const rowGap = options.rowGap ?? 14;
  // Arc length from the ray, along the circle of each item.
  const { center: along } = stack(
    shapeOf(items),
    options.line ?? [],
    (id) => size(id).height,
    rowGap,
  );
  const alongOf = (id: string): number => along.get(id) ?? 0;

  const levels: string[][] = [];
  for (const item of items) (levels[item.depth] ??= []).push(item.id);
  const radii: number[] = [];
  let previous = 0; // half diagonal of the largest card of the previous circle
  levels.forEach((ids, depth) => {
    const half = Math.max(
      ...ids.map((id) => {
        const s = size(id);
        return Math.hypot(s.width, s.height) / 2;
      }),
    );
    if (depth === 0) {
      radii[0] = 0;
      previous = half;
      return;
    }
    const around = ids
      .map((id) => ({ along: alongOf(id), size: size(id) }))
      .sort((a, b) => a.along - b.along);
    const span = around.at(-1)!.along - around[0]!.along;
    // Clear of the previous circle whatever the angles, never quite closed behind the root…
    let radius = Math.max(
      (radii[depth - 1] ?? 0) + previous + half + ringGap,
      span / (1.8 * Math.PI),
    );
    // …and large enough for its cards to stay apart (a chord is a little shorter than its arc).
    for (let i = 0; i < 400 && !apart(around, radius, rowGap / 2); i++) radius *= 1.05;
    radii[depth] = radius;
    previous = half;
  });

  const positions = new Map<string, Point>();
  for (const item of items) {
    const radius = radii[item.depth] ?? 0;
    const angle = radius > 0 ? alongOf(item.id) / radius : 0;
    const s = size(item.id);
    positions.set(item.id, {
      x: radius * Math.cos(angle) - s.width / 2,
      y: radius * Math.sin(angle) - s.height / 2,
    });
  }
  return { positions, radii };
}
