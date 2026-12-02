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
  graphPath,
  layoutTalk,
  layoutTree,
  messageGraphId,
  pageRoute,
  readMessageGraphId,
  talkGraph,
  recordTrail,
  sectionGraphId,
} from "../src/lib/graph.ts";
import type { ThreadMessage } from "@openeugenia/core";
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
    // A discussion (not a quiz), under the page it is placed under.
    const [place, list] = [...hierarchy.discussionsAt].find(([, l]) =>
      l.some((d) => d.meta.kind !== "quiz"),
    )!;
    const entry = list.find((d) => d.meta.kind !== "quiz")!;
    const under = buildGraph(derived, place, new Set(), none).items;
    const discussion = under.find((i) => i.kind === "discussion")!;
    expect(discussion.id).toBe(discussionGraphId(entry.path));
    expect(discussion.parentId).toBe(place);
  });

  it("leaves the quizzes out: the answers given are in the flashcards", () => {
    const quizzes = [...hierarchy.placeOf.keys()].filter((path) =>
      [...hierarchy.discussionsAt.values()].some((list) =>
        list.some((d) => d.path === path && d.meta.kind === "quiz"),
      ),
    );
    expect(quizzes.length).toBeGreaterThan(0);
    const all = new Set([...tree.nodes.keys()]);
    const { items } = buildGraph(derived, tree.rootId, all, none);
    for (const path of quizzes) {
      expect(items.some((i) => i.id === discussionGraphId(path))).toBe(false);
      expect(graphPath(derived, discussionGraphId(path))).toBeNull();
    }
    expect(items.some((i) => i.kind === "discussion")).toBe(true);
  });

  it("opens the page of each element", () => {
    const source = byTitle([...tree.nodes.values()], "Wikipedia: Black Moon Lilith")!;
    const all = new Set([...tree.nodes.keys()]);
    const { items } = buildGraph(derived, tree.rootId, all, none);
    const discussion = items.find((i) => i.kind === "discussion")!;
    expect(pageRoute(items[0]!)).toEqual({ name: "node", id: tree.rootId });
    expect(pageRoute(discussion)).toEqual({
      name: "discussion",
      path: discussion.discussion!.path,
    });
    const section = { id: sectionGraphId(source.id, "a/b"), source, section: { key: "a/b" } };
    expect(pageRoute(section as never)).toEqual({ name: "node", id: source.id, section: "a/b" });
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

  it("finds the branch of any element in the graph of the whole wiki", () => {
    const religion = byTitle([...tree.nodes.values()], "Religion and beliefs")!;
    const lilith = [...tree.nodes.values()].find(
      (n) => n.type === "knowledge" && n.title === "Lilith",
    )!;
    expect(graphPath(derived, lilith.id)).toEqual([tree.rootId, religion.id, lilith.id]);
    expect(graphPath(derived, tree.rootId)).toEqual([tree.rootId]);
    // A source: under the category it is filed in; the parts of its index, from their key.
    const source = byTitle([...tree.nodes.values()], "Wikipedia: Black Moon Lilith")!;
    const category = graphPath(derived, source.filedIn!)!;
    expect(graphPath(derived, source.id)).toEqual([...category, source.id]);
    expect(graphPath(derived, sectionGraphId(source.id, "a/b"))).toEqual([
      ...category,
      source.id,
      sectionGraphId(source.id, "a"),
      sectionGraphId(source.id, "a/b"),
    ]);
    // A discussion: under the page it is placed under.
    const [path, place] = [...hierarchy.placeOf][0]!;
    expect(graphPath(derived, discussionGraphId(path))).toEqual([
      ...graphPath(derived, place)!,
      discussionGraphId(path),
    ]);
    // Each branch is one of the graph: shown when it is the active one.
    for (const id of [lilith.id, source.id, discussionGraphId(path)]) {
      const branch = graphPath(derived, id)!;
      expect(focusGraph(derived, tree.rootId, branch, none).activeId).toBe(id);
    }
    expect(graphPath(derived, "unknown")).toBeNull();
    expect(graphPath(derived, discussionGraphId("nowhere.md"))).toBeNull();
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

  it("lays the whole demo wiki out without overlap", () => {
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
    for (const id of line) expect(middleOf(horizontal.get(id)!, size(id)).y).toBe(0);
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

  it("stacks each column on its own, the children of a card centered on it, the root on y = 0", () => {
    const at = layoutTree(items, (id) => sizes[id]!, { columnGap: 50, rowGap: 10 });
    expect(at.get("r")!.y).toBe(-50);
    // The children of the root take 110 (40 + 10 + 60), centered on it: "b" right below "a",
    // however high the child of "a" is.
    expect(at.get("a")!.y).toBe(-55);
    expect(at.get("b")!.y).toBe(-55 + 40 + 10);
    // The child of "a", centered on it (at -35).
    expect(at.get("a1")!.y).toBe(-35 - 100);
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
    // The siblings of "b" stay right above and below it, whatever its children take…
    expect(center("a").y).toBe(-46 - 14 - 46);
    expect(center("c").y).toBe(46 + 14 + 46);
    // …and the children of "a" are pushed clear of those of "b".
    expect(center("a2").y).toBeLessThan(at.get("b1")!.y);
    expect(overlaps(at, size)).toEqual([]);
  });

  it("keeps the siblings of the active item right above and below it, however many children it has", () => {
    // What the graph shows: the branch, the siblings of the active item, its 30 children.
    const shown = [
      { id: "r", parentId: null, depth: 0 },
      { id: "s1", parentId: "r", depth: 1 },
      { id: "active", parentId: "r", depth: 1 },
      { id: "s2", parentId: "r", depth: 1 },
      ...Array.from({ length: 30 }, (_, i) => ({ id: `k${i}`, parentId: "active", depth: 2 })),
    ];
    const sized: Sized = (id) =>
      id === "active" ? { width: 352, height: 320 } : { width: 240, height: 92 };
    const at = layoutTree(shown, sized, { line: ["r", "active"] });
    const center = (id: string) => middleOf(at.get(id)!, sized(id));
    expect(center("active").y).toBe(0);
    expect(center("s1").y).toBe(-160 - 14 - 46);
    expect(center("s2").y).toBe(160 + 14 + 46);
    // Its children, centered on it, far above and below.
    expect(center("k0").y + center("k29").y).toBeCloseTo(0, 6);
    expect(center("k0").y).toBeLessThan(center("s1").y - 1000);
    expect(overlaps(at, sized)).toEqual([]);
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
      for (const id of line) expect(middleOf(horizontal.get(id)!, sized(id)).y).toBe(0);
      // The children of each item in the order of the tree, the groups in the order of their parents.
      const ys = (ids: string[]) => ids.map((id) => horizontal.get(id)!.y);
      for (const item of big) {
        const kids = big.filter((b) => b.parentId === item.id).map((b) => b.id);
        const at = ys(kids);
        expect(at).toEqual([...at].sort((p, q) => p - q));
      }
    }
  });
});

describe("discussion mode", () => {
  // A page, two conversations: "a" (q → r1, r2; r1 → q2 → r3) and "b" (n).
  const at = (
    id: string,
    parent: string | null,
    role: "user" | "eugenia" = "user",
  ): ThreadMessage => ({
    id,
    parent,
    role,
    timestamp: "2026-11-20T09:00:00Z",
    content: `Message ${id}`,
  });
  const threads = new Map<string, ThreadMessage[]>([
    [
      "discussions/a/index.md",
      [
        at("q", null),
        at("r1", "q", "eugenia"),
        at("r2", "q", "eugenia"),
        at("q2", "r1"),
        at("r3", "q2", "eugenia"),
      ],
    ],
    ["discussions/b/index.md", [at("n", null)]],
  ]);
  const entry = (path: string) => ({
    path,
    meta: { id: path, kind: "discussion" as const, title: path, about: "P", messages: 1 },
  });
  const derived = {
    tree: { rootId: "R", nodes: new Map() },
    // From the newest to the oldest.
    discussions: [entry("discussions/b/index.md"), entry("discussions/a/index.md")],
    discussionsByNode: new Map([
      ["P", [entry("discussions/b/index.md"), entry("discussions/a/index.md")]],
    ]),
    threads,
  } as unknown as Derived;
  const id = (path: string, m: string) => messageGraphId(`discussions/${path}/index.md`, m);

  it("names a message in the graph by its conversation and itself", () => {
    expect(readMessageGraphId(id("a", "q2"))).toEqual({
      conversation: "discussions/a/index.md",
      message: "q2",
    });
    expect(readMessageGraphId("01ABC")).toBeNull();
  });

  it("hangs the conversations under the page, each reply under the message it answers", () => {
    const view = talkGraph(derived, "P", undefined, new Map());
    // From the page: its conversations, the newest one followed down.
    expect(view.activeId).toBe("P");
    expect(view.items.filter((i) => i.parentId === "P").map((i) => i.id)).toEqual([
      id("a", "q"),
      id("b", "n"),
    ]);
    expect(view.line).toEqual(["P", id("b", "n")]);
    // A message: its branch, the other answers to its message, its answers, and below it the
    // conversation followed down (the newest answers).
    const deep = talkGraph(derived, "P", id("a", "r1"), new Map());
    expect(deep.branch).toEqual(["P", id("a", "q"), id("a", "r1")]);
    expect(deep.line).toEqual(["P", id("a", "q"), id("a", "r1"), id("a", "q2"), id("a", "r3")]);
    // (Not the other conversations: they are siblings of a message above the active one.)
    expect(new Set(deep.items.map((i) => i.id))).toEqual(
      new Set([id("a", "q"), id("a", "r1"), id("a", "r2"), id("a", "q2"), id("a", "r3")]),
    );
    expect(deep.items.find((i) => i.id === id("a", "q2"))!.depth).toBe(3);
    // Eugenia's answer being written: under the message it answers, followed down.
    const draft = { ...at("answering", "r3", "eugenia"), content: "Writ" };
    const writing = talkGraph(derived, "P", id("a", "r3"), new Map(), {
      conversation: "discussions/a/index.md",
      kind: "discussion",
      data: draft,
      pending: true,
    });
    expect(writing.line.at(-1)).toBe(id("a", "answering"));
    expect(writing.items.find((i) => i.id === id("a", "answering"))!.message!.pending).toBe(true);
  });

  it("lays the messages out from top to bottom, the line straight down, the other answers beside", () => {
    const view = talkGraph(derived, "P", id("a", "r1"), new Map());
    const size = (key: string) =>
      key === "P" ? { width: 352, height: 120 } : { width: 320, height: 100 };
    const placed = layoutTalk("P", view.items, size, { line: view.line });
    // The page at the top, the middle of its top edge at (0, 0).
    expect(placed.get("P")).toEqual({ x: -176, y: 0 });
    const middle = (key: string) => placed.get(key)!.x + size(key).width / 2;
    for (const key of view.line) expect(middle(key)).toBe(0);
    // Each row below the previous one.
    const rows = view.line.map((key) => placed.get(key)!.y);
    expect(rows).toEqual([...rows].sort((a, b) => a - b));
    expect(new Set(rows).size).toBe(rows.length);
    // The other answer to the question, beside the one on the line, on the same row.
    expect(placed.get(id("a", "r2"))!.y).toBe(placed.get(id("a", "r1"))!.y);
    expect(placed.get(id("a", "r2"))!.x).toBeGreaterThan(placed.get(id("a", "r1"))!.x);
  });
});
