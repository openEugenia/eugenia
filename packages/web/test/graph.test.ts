import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildHierarchy,
  discussionMeta,
  gitBlobSha,
  isDiscussionPath,
  loadWiki,
  readSourceIndex,
  type SourceIndexNode,
} from "@openeugenia/core";
import {
  alignedBranch,
  branchTo,
  buildGraph,
  discussionGraphId,
  focusGraph,
  layoutRadial,
  layoutTree,
  recordTrail,
  sectionGraphId,
} from "../src/lib/graph.ts";
import type { Derived } from "../src/lib/workspace.ts";

const DEMO = join(import.meta.dirname, "..", "..", "..", "examples", "demo-wiki");

function readDirectory(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (path: string): void => {
    for (const name of readdirSync(path)) {
      const full = join(path, name);
      if (statSync(full).isDirectory()) walk(full);
      else out.set(relative(DEMO, full), readFileSync(full, "utf8"));
    }
  };
  walk(dir);
  return out;
}

/** The demo wiki, as the graph sees it: its tree and its common hierarchy. */
async function demo() {
  const source = readDirectory(DEMO);
  const files = await Promise.all(
    [...source].map(async ([path, content]) => ({ path, sha: await gitBlobSha(content) })),
  );
  const readText = async (path: string): Promise<string> => source.get(path)!;
  const wiki = await loadWiki({ files, readText });
  const discussions = [...source.keys()]
    .filter((p) => isDiscussionPath(wiki.config, p))
    .map((path) => ({ path, meta: discussionMeta(source.get(path)!) }));
  const hierarchy = buildHierarchy(wiki.tree, discussions);
  const derived = { tree: wiki.tree, hierarchy } as unknown as Derived;
  const view = { config: wiki.config, tree: wiki.tree, files: wiki.files, readText };
  return { derived, view, tree: wiki.tree, hierarchy };
}

const byTitle = <T extends { title: string }>(items: T[], title: string): T | undefined =>
  items.find((i) => i.title === title);

describe("unified graph", async () => {
  const { derived, view, tree, hierarchy } = await demo();
  const root = tree.nodes.get(tree.rootId)!;
  const none = new Map<string, SourceIndexNode | null>();

  it("shows the focus unfolded and its children folded", () => {
    const { items, edges } = buildGraph(derived, tree.rootId, new Set(), none);
    expect(items[0]).toMatchObject({ id: tree.rootId, depth: 0, expanded: true, parentId: null });
    const children = items.filter((i) => i.parentId === tree.rootId);
    // Categories first, then the discussions placed at the root.
    expect(children.map((c) => c.kind)).toEqual([
      ...root.childIds.map(() => "category"),
      ...(hierarchy.discussionsAt.get(tree.rootId) ?? []).map(() => "discussion"),
    ]);
    expect(children.every((c) => !c.expanded && c.depth === 1)).toBe(true);
    // Only the links of the tree.
    expect(edges).toHaveLength(items.length - 1);
    expect(edges.every((e) => e.source === tree.rootId)).toBe(true);
  });

  it("places the sources in their category and the discussions under their page", () => {
    const religion = byTitle([...tree.nodes.values()], "Religion and beliefs")!;
    const { items } = buildGraph(derived, religion.id, new Set(), none);
    const sources = items.filter((i) => i.kind === "source").map((i) => i.title);
    expect(sources).toEqual((hierarchy.sourcesAt.get(religion.id) ?? []).map((s) => s.title));
    expect(sources.length).toBeGreaterThan(0);
    const discussion = items.find((i) => i.kind === "discussion")!;
    expect(discussion.id).toBe(discussionGraphId(discussion.discussion!.path));
    expect(discussion.parentId).toBe(religion.id);
  });

  it("unfolds a knowledge item into its flashcards", () => {
    const lilith = [...tree.nodes.values()].find(
      (n) => n.type === "knowledge" && n.title === "Lilith",
    )!;
    const { items } = buildGraph(derived, lilith.parentId!, new Set([lilith.id]), none);
    const cards = items.filter((i) => i.parentId === lilith.id && i.kind === "flashcard");
    expect(cards).toHaveLength(lilith.childIds.length);
    expect(cards[0]!.depth).toBe(2);
  });

  it("shows the sections of an index once it is read", async () => {
    const source = byTitle([...tree.nodes.values()], "Wikipedia: Black Moon Lilith")!;
    const category = source.filedIn!;
    const folded = buildGraph(derived, category, new Set([source.id]), none);
    // Not read yet: unfoldable, without children.
    expect(folded.items.find((i) => i.id === source.id)).toMatchObject({
      expandable: true,
      expanded: true,
      childCount: 0,
    });
    const index = (await readSourceIndex(view, source))!;
    const indexes = new Map([[source.id, index.root]]);
    const { items } = buildGraph(derived, category, new Set([source.id]), indexes);
    const sections = items.filter((i) => i.kind === "section");
    expect(sections.map((s) => s.title)).toEqual(index.root.children.map((c) => c.name));
    expect(sections[0]!.id).toBe(sectionGraphId(source.id, index.root.children[0]!.key));
    expect(sections[0]!.source?.id).toBe(source.id);
  });

  it("falls back to the root for an unknown focus", () => {
    const { items } = buildGraph(derived, "unknown", new Set(), none);
    expect(items[0]!.id).toBe(tree.rootId);
  });

  it("shows only the branch of the active item, its siblings and its children", () => {
    const religion = byTitle([...tree.nodes.values()], "Religion and beliefs")!;
    const lilith = [...tree.nodes.values()].find(
      (n) => n.type === "knowledge" && n.title === "Lilith",
    )!;
    const graph = focusGraph(derived, tree.rootId, [tree.rootId, religion.id, lilith.id], none);
    expect(graph.activeId).toBe(lilith.id);
    expect(graph.branch).toEqual([tree.rootId, religion.id, lilith.id]);
    const ids = new Set(graph.items.map((i) => i.id));
    // The siblings of the active item, its children…
    const siblings = buildGraph(derived, religion.id, new Set(), none).items.filter(
      (i) => i.parentId === religion.id,
    );
    expect(siblings.length).toBeGreaterThan(1);
    for (const s of siblings) expect(ids.has(s.id)).toBe(true);
    const children = graph.items.filter((i) => i.parentId === lilith.id);
    expect(children.length).toBe(lilith.childIds.length + 1); // its flashcards and a discussion
    // …and nothing else: not the siblings of the items above it.
    expect(graph.items.filter((i) => i.parentId === tree.rootId).map((i) => i.id)).toEqual([
      religion.id,
    ]);
    expect(graph.items).toHaveLength(2 + siblings.length + children.length);
    expect(graph.edges).toHaveLength(graph.items.length - 1);
    expect(graph.items.every((i) => i.id === graph.items[0]!.id || ids.has(i.parentId!))).toBe(
      true,
    );
  });

  it("stops the branch where it no longer matches the wiki", () => {
    const religion = byTitle([...tree.nodes.values()], "Religion and beliefs")!;
    const cut = focusGraph(derived, tree.rootId, [tree.rootId, religion.id, "gone", "x"], none);
    expect(cut.activeId).toBe(religion.id);
    // Another focus: its root is the active item.
    const other = focusGraph(derived, religion.id, [tree.rootId, religion.id], none);
    expect(other.branch).toEqual([religion.id]);
    expect(other.items.filter((i) => i.parentId === religion.id).length).toBeGreaterThan(1);
  });

  it("lays the whole demo wiki out without overlap, in both layouts", () => {
    const all = new Set([...tree.nodes.keys()]);
    const { items } = buildGraph(derived, tree.rootId, all, none);
    expect(items.length).toBeGreaterThan(20);
    // The active item: the deepest one, selected (larger).
    const deepest = items.reduce((a, b) => (b.depth > a.depth ? b : a));
    const size: Sized = (id) =>
      id === deepest.id
        ? { width: 352, height: 320 }
        : { width: items.find((i) => i.id === id)!.kind === "flashcard" ? 208 : 240, height: 92 };
    const line = alignedBranch(items, deepest.id, new Map());
    expect(line.length).toBe(deepest.depth + 1);
    const horizontal = layoutTree(items, size, { line });
    expect(overlaps(horizontal, size)).toEqual([]);
    const radial = layoutRadial(items, size, { line });
    expect(overlaps(radial.positions, size)).toEqual([]);
    for (const id of line.slice(1)) {
      expect(middleOf(horizontal.get(id)!, size(id)).y).toBe(0);
      expect(middleOf(radial.positions.get(id)!, size(id)).y).toBeCloseTo(0, 6);
    }
  });
});

type Box = { x: number; y: number; width: number; height: number };
type Sized = (id: string) => { width: number; height: number };

/** Pairs of cards that overlap. */
function overlaps(positions: Map<string, { x: number; y: number }>, size: Sized): string[] {
  const boxes: [string, Box][] = [...positions].map(([id, p]) => [id, { ...p, ...size(id) }]);
  const found: string[] = [];
  boxes.forEach(([a, p], i) => {
    for (const [b, q] of boxes.slice(i + 1)) {
      const apart =
        p.x + p.width <= q.x + 0.01 ||
        q.x + q.width <= p.x + 0.01 ||
        p.y + p.height <= q.y + 0.01 ||
        q.y + q.height <= p.y + 0.01;
      if (!apart) found.push(`${a} × ${b}`);
    }
  });
  return found;
}

const middleOf = (p: { x: number; y: number }, s: { width: number; height: number }) => ({
  x: p.x + s.width / 2,
  y: p.y + s.height / 2,
});

describe("tree layout", () => {
  const items = [
    { id: "r", parentId: null, depth: 0 },
    { id: "a", parentId: "r", depth: 1 },
    { id: "b", parentId: "r", depth: 1 },
    { id: "a1", parentId: "a", depth: 2 },
  ];
  const sizes: Record<string, { width: number; height: number }> = {
    r: { width: 300, height: 100 },
    a: { width: 200, height: 40 },
    b: { width: 240, height: 60 },
    a1: { width: 100, height: 200 },
  };

  it("places one column per depth, as wide as its widest card", () => {
    const at = layoutTree(items, (id) => sizes[id]!, { columnGap: 50, rowGap: 10 });
    expect(at.get("r")!.x).toBe(0);
    expect(at.get("a")!.x).toBe(350);
    expect(at.get("b")!.x).toBe(350);
    expect(at.get("a1")!.x).toBe(350 + 240 + 50);
  });

  it("centers each card on the block of its children, the root on y = 0, without overlap", () => {
    const at = layoutTree(items, (id) => sizes[id]!, { columnGap: 50, rowGap: 10 });
    // The children of the root take 270 (200 + 10 + 60), centered on it.
    expect(at.get("r")!.y).toBe(-50);
    expect(at.get("a1")!.y).toBe(-135);
    // "a" is as high as its child (200): centered on it.
    expect(at.get("a")!.y).toBe(-135 + 80);
    // "b" comes after the block of "a".
    expect(at.get("b")!.y).toBe(-135 + 210);
    expect(overlaps(at, (id) => sizes[id]!)).toEqual([]);
  });
});

describe("branch of the active item", () => {
  // r ─ a ─ a1, a2
  //   ─ b ─ b1, b2 ─ x
  //         b3
  //   ─ c
  const items = [
    { id: "r", parentId: null, depth: 0 },
    { id: "a", parentId: "r", depth: 1 },
    { id: "a1", parentId: "a", depth: 2 },
    { id: "a2", parentId: "a", depth: 2 },
    { id: "b", parentId: "r", depth: 1 },
    { id: "b1", parentId: "b", depth: 2 },
    { id: "b2", parentId: "b", depth: 2 },
    { id: "x", parentId: "b2", depth: 3 },
    { id: "b3", parentId: "b", depth: 2 },
    { id: "c", parentId: "r", depth: 1 },
  ];
  const size: Sized = (id) =>
    id === "b2" ? { width: 352, height: 320 } : { width: 240, height: 92 };

  it("goes from the root down to the item", () => {
    expect(branchTo(items, "x")).toEqual(["r", "b", "b2", "x"]);
    expect(branchTo(items, "r")).toEqual(["r"]);
    expect(branchTo(items, "hidden")).toEqual([]);
  });

  it("continues through the children last visited, while they are shown", () => {
    const trail = recordTrail(new Map(), ["r", "b", "b2", "x"]);
    expect(trail).toEqual(
      new Map([
        ["r", "b"],
        ["b", "b2"],
        ["b2", "x"],
      ]),
    );
    expect(alignedBranch(items, "b", trail)).toEqual(["r", "b", "b2", "x"]);
    // A child no longer shown ends the line.
    expect(alignedBranch(items, "a", new Map([["a", "gone"]]))).toEqual(["r", "a"]);
    // Going down to a sibling replaces the step, and keeps the steps below the other one.
    const next = recordTrail(trail, ["r", "b", "b3"]);
    expect(next.get("b")).toBe("b3");
    expect(next.get("b2")).toBe("x");
  });

  it("lies on one horizontal line in the tree, the other children above and below", () => {
    const line = alignedBranch(items, "b2", new Map());
    expect(line).toEqual(["r", "b", "b2"]);
    const at = layoutTree(items, size, { line });
    const center = (id: string) => middleOf(at.get(id)!, size(id));
    for (const id of line) expect(center(id).y).toBe(0);
    // Siblings in their order, on both sides of the line.
    expect(center("a").y).toBeLessThan(0);
    expect(center("c").y).toBeGreaterThan(0);
    expect(center("b1").y).toBeLessThan(0);
    expect(center("b3").y).toBeGreaterThan(0);
    // Below the active item, its children are centered on it.
    expect(center("x").y).toBe(0);
    // The children of "a" stay clear of the branch of "b".
    expect(center("a2").y).toBeLessThan(at.get("b1")!.y);
    expect(overlaps(at, size)).toEqual([]);
  });

  it("is a ray from the center in the concentric layout, each level on one circle", () => {
    const line = alignedBranch(items, "b2", new Map());
    const { positions, radii } = layoutRadial(items, size, { line });
    const center = (id: string) => middleOf(positions.get(id)!, size(id));
    expect(center("r")).toEqual({ x: 0, y: 0 });
    for (const item of items) {
      const c = center(item.id);
      expect(Math.hypot(c.x, c.y)).toBeCloseTo(radii[item.depth]!, 6);
    }
    expect(radii[1]).toBeGreaterThan(0);
    expect(radii[2]).toBeGreaterThan(radii[1]!);
    expect(radii[3]).toBeGreaterThan(radii[2]!);
    // The branch on the ray that goes right from the center.
    for (const id of ["b", "b2"]) {
      expect(center(id).y).toBeCloseTo(0, 6);
      expect(center(id).x).toBeGreaterThan(0);
    }
    // The siblings before above it, the siblings after below it.
    expect(center("a").y).toBeLessThan(0);
    expect(center("c").y).toBeGreaterThan(0);
    expect(center("b1").y).toBeLessThan(0);
    expect(center("b3").y).toBeGreaterThan(0);
    expect(overlaps(positions, size)).toEqual([]);
  });

  it("never overlaps, whatever the tree and the active item", () => {
    // A deterministic random tree of 160 items, up to 6 levels deep.
    let seed = 7;
    const random = (): number => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    const big = [{ id: "n0", parentId: null as string | null, depth: 0 }];
    while (big.length < 160) {
      const parent = big[Math.floor(random() * big.length)]!;
      if (parent.depth >= 5) continue;
      big.push({ id: `n${big.length}`, parentId: parent.id, depth: parent.depth + 1 });
    }
    for (const active of ["n0", "n3", "n42", "n101", "n159"]) {
      const sized: Sized = (id) =>
        id === active ? { width: 352, height: 320 } : { width: 240, height: 92 };
      const line = alignedBranch(big, active, new Map());
      const horizontal = layoutTree(big, sized, { line });
      expect(overlaps(horizontal, sized)).toEqual([]);
      const radial = layoutRadial(big, sized, { line });
      expect(overlaps(radial.positions, sized)).toEqual([]);
      for (const id of line) {
        expect(middleOf(horizontal.get(id)!, sized(id)).y).toBe(0);
        expect(middleOf(radial.positions.get(id)!, sized(id)).y).toBeCloseTo(0, 6);
      }
    }
  });
});
