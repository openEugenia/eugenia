import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildHierarchy,
  discussionMeta,
  gitBlobSha,
  isDiscussionPath,
  loadWiki,
  parseDiscussion,
  quizEvents,
  readSourceIndex,
  threadOf,
  type SourceIndexNode,
} from "@openeugenia/core";
import {
  addedAs,
  alignedBranch,
  answerGraphId,
  branchTo,
  buildGraph,
  discussionGraphId,
  discussionsOf,
  focusGraph,
  graphPath,
  groupGraphId,
  layoutTree,
  libraryChildren,
  proposalGraphId,
  quizCards,
  readProposalGraphId,
  sourcesOf,
  messageGraphId,
  pageRoute,
  readAnswerGraphId,
  readMessageGraphId,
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
  // The messages of the conversations, the answers given in the quizzes.
  const docs = discussions.map((d) => ({
    path: d.path,
    doc: parseDiscussion(source.get(d.path)!),
  }));
  const threads = new Map(
    docs
      .filter(({ doc }) => doc.fields.kind !== "quiz")
      .map(({ path, doc }) => [path, threadOf(doc)]),
  );
  const events = docs.flatMap(({ path, doc }) => quizEvents(doc, path));
  const derived = { tree: wiki.tree, hierarchy, threads, quizEvents: events } as unknown as Derived;
  const view = { config: wiki.config, tree: wiki.tree, files: wiki.files, readText };
  return { derived, view, tree: wiki.tree, hierarchy };
}

const byTitle = <T extends { title: string }>(items: T[], title: string): T | undefined =>
  items.find((i) => i.title === title);

describe("unified graph", async () => {
  const { derived, view, tree, hierarchy } = await demo();
  const root = tree.nodes.get(tree.rootId)!;
  const none = new Map<string, SourceIndexNode | null>();
  const page = (title: string, type?: string) =>
    [...tree.nodes.values()].find((n) => n.title === title && (!type || n.type === type))!;
  /** Every item of the graph, every one of them unfolded. */
  const everything = (indexes = none) => {
    let expanded = new Set<string>();
    let graph = buildGraph(derived, expanded, indexes);
    for (let i = 0; i < 20; i++) {
      const next = new Set(graph.items.map((item) => item.id));
      if (next.size === expanded.size) break;
      expanded = next;
      graph = buildGraph(derived, expanded, indexes);
    }
    return graph;
  };

  it("shows the root unfolded and its children folded: the library, the categories, the discussions", () => {
    const { items, edges } = buildGraph(derived, new Set(), none);
    expect(items[0]).toMatchObject({ id: tree.rootId, depth: 0, expanded: true, parentId: null });
    const children = items.filter((i) => i.parentId === tree.rootId);
    expect(children.map((c) => c.kind)).toEqual([
      "library",
      ...root.childIds.map(() => "category"),
      "group",
    ]);
    expect(children[0]).toMatchObject({ id: tree.libraryId, title: "Library" });
    // The discussions of the root, folded in a group of their own, below.
    expect(children.at(-1)).toMatchObject({
      id: groupGraphId("discussions", tree.rootId),
      group: { kind: "discussions" },
      childCount: discussionsOf(derived, tree.rootId).length,
      expanded: false,
    });
    expect(children.every((c) => !c.expanded && c.depth === 1)).toBe(true);
    // Only the links of the tree.
    expect(edges).toHaveLength(items.length - 1);
    expect(edges.every((e) => e.source === tree.rootId)).toBe(true);
  });

  it("folds the sources of an element above its sub-elements, its discussions below", () => {
    const religion = page("Religion and beliefs");
    const { items } = buildGraph(derived, new Set([religion.id]), none);
    const children = items.filter((i) => i.parentId === religion.id);
    const filed = hierarchy.sourcesAt.get(religion.id) ?? [];
    expect(filed.length).toBeGreaterThan(0);
    expect(children[0]).toMatchObject({
      id: groupGraphId("sources", religion.id),
      kind: "group",
      group: { kind: "sources", owner: religion },
      childCount: filed.length,
    });
    // Its sub-elements in the middle.
    expect(children.slice(1, 1 + religion.childIds.length).map((c) => c.id)).toEqual(
      religion.childIds,
    );
    // Unfolded, its sources — prefixed by their group, with their whole tree.
    const group = groupGraphId("sources", religion.id);
    const open = buildGraph(derived, new Set([religion.id, group]), none).items;
    const sources = open.filter((i) => i.parentId === group);
    expect(sources.map((i) => i.ref).sort()).toEqual(filed.map((n) => n.id).sort());
    expect(sources.every((i) => i.kind === "source" && i.id === `${group}~${i.ref}`)).toBe(true);
    const source = sources[0]!;
    expect(graphPath(derived, source.id)).toEqual([tree.rootId, religion.id, group, source.id]);
    expect(graphPath(derived, `${source.id}#a/b`)).toEqual([
      tree.rootId,
      religion.id,
      group,
      source.id,
      `${group}~${source.ref}#a`,
      `${group}~${source.ref}#a/b`,
    ]);
    // A source that is not filed there is not found there.
    const other = libraryChildren(derived).find((n) => !filed.includes(n))!;
    expect(graphPath(derived, `${group}~${other.id}`)).toBeNull();
    // A knowledge item: the sources it cites.
    const lilith = page("Lilith", "knowledge");
    const cited = sourcesOf(derived, lilith);
    expect(cited.length).toBeGreaterThan(0);
    const under = buildGraph(derived, new Set([religion.id, lilith.id]), none).items;
    expect(under.find((i) => i.parentId === lilith.id)).toMatchObject({
      id: groupGraphId("sources", lilith.id),
      childCount: cited.length,
    });
  });

  it("places every source in the library and the discussions under their page, in a group", () => {
    const { items } = buildGraph(derived, new Set([tree.libraryId]), none);
    const sources = items.filter((i) => i.parentId === tree.libraryId);
    const all = [...tree.nodes.values()].filter((n) => n.type === "source" && !n.virtual);
    expect(sources.every((i) => i.kind === "source" && i.id === i.ref)).toBe(true);
    expect(sources.map((i) => i.title)).toEqual(
      all
        .map((n) => n.title)
        .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" })),
    );
    // A discussion (not a quiz), in the discussions of the page it is placed under.
    const [place, list] = [...hierarchy.discussionsAt].find(([, l]) =>
      l.some((d) => d.meta.kind !== "quiz"),
    )!;
    const entry = list.find((d) => d.meta.kind !== "quiz")!;
    const group = groupGraphId("discussions", place);
    const placed = buildGraph(derived, new Set([...graphPath(derived, place)!, group]), none).items;
    const discussion = placed.find((i) => i.kind === "discussion")!;
    expect(discussion.id).toBe(discussionGraphId(entry.path));
    expect(discussion.parentId).toBe(group);
    expect(graphPath(derived, discussion.id)).toEqual([
      ...graphPath(derived, place)!,
      group,
      discussion.id,
    ]);
  });

  it("leaves the quizzes out: the answers given are in the flashcards", () => {
    const quizzes = [...hierarchy.placeOf.keys()].filter((path) =>
      [...hierarchy.discussionsAt.values()].some((list) =>
        list.some((d) => d.path === path && d.meta.kind === "quiz"),
      ),
    );
    expect(quizzes.length).toBeGreaterThan(0);
    const { items } = everything();
    for (const path of quizzes) {
      expect(items.some((i) => i.id === discussionGraphId(path))).toBe(false);
      expect(graphPath(derived, discussionGraphId(path))).toBeNull();
    }
    expect(items.some((i) => i.kind === "discussion")).toBe(true);
  });

  it("opens the page of each element", () => {
    const source = page("Wikipedia: Black Moon Lilith");
    const { items } = everything();
    const discussion = items.find((i) => i.kind === "discussion")!;
    expect(pageRoute(items[0]!)).toEqual({ name: "node", id: tree.rootId });
    expect(pageRoute(discussion)).toEqual({
      name: "discussion",
      path: discussion.discussion!.path,
    });
    const section = { id: sectionGraphId(source.id, "a/b"), source, section: { key: "a/b" } };
    expect(pageRoute(section as never)).toEqual({ name: "node", id: source.id, section: "a/b" });
    expect(pageRoute(items.find((i) => i.kind === "library")!)).toEqual({ name: "library" });
    // The sources of a category: the library, filtered; the discussions of a page: its page.
    const religion = page("Religion and beliefs");
    const groups = items.filter((i) => i.group?.owner.id === religion.id);
    expect(groups.map(pageRoute)).toEqual([
      { name: "library", category: religion.id },
      ...(groups.length > 1 ? [{ name: "node", id: religion.id }] : []),
    ]);
    // An answer: the quiz it was given in.
    const answer = items.find((i) => i.kind === "answer")!;
    expect(pageRoute(answer)).toEqual({ name: "discussion", path: answer.answer!.source });
  });

  it("finds the sources of the library from a few words, the active one kept", () => {
    const all = libraryChildren(derived);
    expect(all.length).toBeGreaterThan(1);
    const found = libraryChildren(derived, "black MOON");
    expect(found.map((n) => n.title)).toEqual(
      all.filter((n) => /black moon/i.test(n.title)).map((n) => n.title),
    );
    expect(found.length).toBeGreaterThan(0);
    expect(found.length).toBeLessThan(all.length);
    const other = all.find((n) => !found.includes(n))!;
    expect(libraryChildren(derived, "zzz")).toEqual([]);
    expect(libraryChildren(derived, "zzz", new Set([other.id]))).toEqual([other]);
    const graph = focusGraph(derived, [tree.rootId, tree.libraryId], none, {
      libraryQuery: "black moon",
    });
    expect(graph.items.filter((i) => i.parentId === tree.libraryId).map((i) => i.id)).toEqual(
      found.map((n) => n.id),
    );
    // The source active stays, whatever the search.
    const kept = focusGraph(derived, [tree.rootId, tree.libraryId, other.id], none, {
      libraryQuery: "black moon",
    });
    expect(kept.activeId).toBe(other.id);
  });

  it("hangs the answers given to a flashcard under it, the latest first", () => {
    const answered = [...new Set(derived.quizEvents.map((e) => e.card))];
    expect(answered.length).toBeGreaterThan(0);
    const card = tree.nodes.get(answered[0]!)!;
    const events = derived.quizEvents
      .filter((e) => e.card === card.id)
      .sort((a, b) => a.at.localeCompare(b.at));
    const branch = graphPath(derived, card.id)!;
    const graph = focusGraph(derived, branch, none);
    const answers = graph.items.filter((i) => i.parentId === card.id);
    expect(answers.map((i) => i.kind)).toEqual(events.map(() => "answer"));
    expect(answers.map((i) => i.answer!.at)).toEqual(events.map((e) => e.at).reverse());
    expect(answers[0]!.id).toBe(answerGraphId(card.id, events.length - 1));
    expect(readAnswerGraphId(answers[0]!.id)).toEqual({ card: card.id, n: events.length - 1 });
    expect(graphPath(derived, answerGraphId(card.id, 0))).toEqual([
      ...branch,
      answerGraphId(card.id, 0),
    ]);
    expect(graphPath(derived, answerGraphId(card.id, events.length))).toBeNull();
    expect(readAnswerGraphId(card.id)).toBeNull();
  });

  it("unfolds a knowledge item into its flashcards", () => {
    const lilith = page("Lilith", "knowledge");
    const { items } = buildGraph(derived, new Set([lilith.parentId!, lilith.id]), none);
    const cards = items.filter((i) => i.parentId === lilith.id && i.kind === "flashcard");
    expect(cards).toHaveLength(lilith.childIds.length);
    expect(cards[0]!.depth).toBe(3);
  });

  it("shows the parts of an index once it is read, and the knowledge it proposes to add", async () => {
    const source = page("Wikipedia: Black Moon Lilith");
    const expanded = new Set([tree.libraryId, source.id]);
    const folded = buildGraph(derived, expanded, none);
    // Not read yet: unfoldable, without children.
    expect(folded.items.find((i) => i.id === source.id)).toMatchObject({
      expandable: true,
      expanded: true,
      childCount: 0,
    });
    const index = (await readSourceIndex(view, source))!;
    const indexes = new Map([[source.id, index.root]]);
    const { items } = buildGraph(derived, expanded, indexes);
    const sections = items.filter((i) => i.kind === "section");
    expect(sections.map((s) => s.title)).toEqual(index.root.children.map((c) => c.name));
    expect(sections[0]!.id).toBe(sectionGraphId(source.id, index.root.children[0]!.key));
    expect(sections[0]!.source?.id).toBe(source.id);
    // A part that proposes knowledge: each item under it, its flashcard under the item.
    const proposing = (function find(node: SourceIndexNode): SourceIndexNode | undefined {
      return node.knowledge.length > 0 ? node : node.children.map(find).find(Boolean);
    })(index.root)!;
    expect(proposing).toBeDefined();
    const path = graphPath(derived, sectionGraphId(source.id, proposing.key))!;
    const first = proposalGraphId(source.id, proposing.key, 0);
    const open = buildGraph(derived, new Set([...path, first]), indexes).items;
    const proposals = open.filter((i) => i.kind === "proposal");
    expect(proposals.map((i) => i.title)).toEqual(proposing.knowledge.map((k) => k.title));
    expect(proposals[0]).toMatchObject({
      id: first,
      parentId: proposing.key ? sectionGraphId(source.id, proposing.key) : source.id,
      proposal: { source, key: proposing.key, n: 0, candidate: proposing.knowledge[0] },
    });
    const card = open.find((i) => i.parentId === first)!;
    expect(card).toMatchObject({
      id: proposalGraphId(source.id, proposing.key, 0, true),
      kind: "proposed-card",
      title: proposing.knowledge[0]!.question,
    });
    expect(graphPath(derived, card.id)).toEqual([...path, first, card.id]);
    expect(readProposalGraphId(card.id)).toEqual({
      source: source.id,
      key: proposing.key,
      n: 0,
      card: true,
    });
    expect(readProposalGraphId(source.id)).toBeNull();
  });

  it("shows a proposal added to the wiki as the knowledge item itself, reviewed from its source", async () => {
    const source = page("Wikipedia: Black Moon Lilith");
    const index = (await readSourceIndex(view, source))!;
    const indexes = new Map([[source.id, index.root]]);
    const proposing = (function find(node: SourceIndexNode): SourceIndexNode | undefined {
      return node.knowledge.length > 0 && node.key ? node : node.children.map(find).find(Boolean);
    })(index.root)!;
    const candidate = proposing.knowledge[0]!;
    // A knowledge item of the wiki drawn from the source, with the title of the proposal.
    const known = page("Lilith", "knowledge");
    const added = { ...known, title: candidate.title, extractedFrom: source.id };
    const nodes = new Map(tree.nodes).set(known.id, added);
    const wiki = { ...derived, tree: { ...tree, nodes } } as Derived;
    expect(addedAs([added], candidate.title.toUpperCase())).toBe(added);
    const part = sectionGraphId(source.id, proposing.key);
    const path = graphPath(wiki, part)!;
    const alias = `${part}~${known.id}`;
    const { items } = buildGraph(wiki, new Set([...path, alias]), indexes);
    // The same knowledge item, in place of the proposal, with its flashcards.
    expect(items.find((i) => i.id === alias)).toMatchObject({
      kind: "knowledge",
      ref: known.id,
      parentId: part,
      node: added,
    });
    expect(items.some((i) => i.id === proposalGraphId(source.id, proposing.key, 0))).toBe(false);
    const flashcards = items.filter((i) => i.parentId === alias && i.kind === "flashcard");
    expect(flashcards.map((i) => i.ref)).toEqual(known.childIds);
    expect(flashcards[0]!.id).toBe(`${part}~${known.childIds[0]}`);
    // Its branch, from the part of the index; not a knowledge item drawn from another source.
    expect(graphPath(wiki, alias)).toEqual([...path, alias]);
    expect(graphPath(wiki, flashcards[0]!.id)).toEqual([...path, alias, flashcards[0]!.id]);
    const unrelated = [...nodes.values()].find(
      (n) => n.type === "knowledge" && n.extractedFrom !== source.id && !n.refs.includes(source.id),
    )!;
    expect(graphPath(wiki, `${part}~${unrelated.id}`)).toBeNull();
    // A quiz from the source, or from the part: the flashcards of the same knowledge.
    const fromSource = quizCards(wiki, source).map((c) => c.id);
    expect(fromSource).toEqual(expect.arrayContaining(known.childIds));
    expect(fromSource.every((id) => nodes.get(id)?.type === "flashcard")).toBe(true);
    expect(quizCards(wiki, source, proposing).map((c) => c.id)).toEqual(known.childIds);
    const elsewhere = index.root.children.find(
      (c) => c.key !== proposing.key && !c.children.length,
    )!;
    expect(quizCards(wiki, source, elsewhere)).toEqual([]);
  });

  it("shows only the branch of the active item, its siblings and its children", () => {
    const religion = page("Religion and beliefs");
    const lilith = page("Lilith", "knowledge");
    const graph = focusGraph(derived, [tree.rootId, religion.id, lilith.id], none);
    expect(graph.activeId).toBe(lilith.id);
    expect(graph.branch).toEqual([tree.rootId, religion.id, lilith.id]);
    const ids = new Set(graph.items.map((i) => i.id));
    // The siblings of the active item (with the groups of its parent), its children…
    const siblings = buildGraph(derived, new Set([religion.id]), none).items.filter(
      (i) => i.parentId === religion.id,
    );
    expect(siblings.length).toBeGreaterThan(1);
    for (const s of siblings) expect(ids.has(s.id)).toBe(true);
    const children = graph.items.filter((i) => i.parentId === lilith.id);
    // Its sources (folded), its flashcards, its discussions (folded).
    expect(children.map((c) => c.kind)).toEqual([
      "group",
      ...lilith.childIds.map(() => "flashcard"),
      "group",
    ]);
    // …and nothing else: not the siblings of the items above it.
    expect(graph.items.filter((i) => i.parentId === tree.rootId).map((i) => i.id)).toEqual([
      religion.id,
    ]);
    expect(graph.items).toHaveLength(2 + siblings.length + children.length);
    expect(graph.edges).toHaveLength(graph.items.length - 1);
  });

  it("finds the branch of any element in the graph", () => {
    const religion = page("Religion and beliefs");
    const lilith = page("Lilith", "knowledge");
    expect(graphPath(derived, lilith.id)).toEqual([tree.rootId, religion.id, lilith.id]);
    expect(graphPath(derived, tree.rootId)).toEqual([tree.rootId]);
    // A source: in the library; the parts of its index, from their key.
    const source = page("Wikipedia: Black Moon Lilith");
    const library = [tree.rootId, tree.libraryId];
    expect(graphPath(derived, tree.libraryId)).toEqual(library);
    expect(graphPath(derived, source.id)).toEqual([...library, source.id]);
    expect(graphPath(derived, sectionGraphId(source.id, "a/b"))).toEqual([
      ...library,
      source.id,
      sectionGraphId(source.id, "a"),
      sectionGraphId(source.id, "a/b"),
    ]);
    // The groups of an element; an empty group is not in the graph.
    expect(graphPath(derived, groupGraphId("sources", religion.id))).toEqual([
      tree.rootId,
      religion.id,
      groupGraphId("sources", religion.id),
    ]);
    expect(graphPath(derived, groupGraphId("sources", tree.rootId))).toBeNull();
    const history = page("History");
    expect(graphPath(derived, groupGraphId("discussions", history.id))).toBeNull();
    // Each branch is one of the graph: shown when it is the active one.
    const [path] = [...hierarchy.placeOf].find(([p]) =>
      [...hierarchy.discussionsAt.values()].some((l) =>
        l.some((d) => d.path === p && d.meta.kind !== "quiz"),
      ),
    )!;
    const group = groupGraphId("sources", religion.id);
    const filed = `${group}~${hierarchy.sourcesAt.get(religion.id)![0]!.id}`;
    for (const id of [lilith.id, source.id, discussionGraphId(path), filed]) {
      const branch = graphPath(derived, id)!;
      expect(focusGraph(derived, branch, none).activeId).toBe(id);
    }
    expect(graphPath(derived, "unknown")).toBeNull();
    expect(graphPath(derived, discussionGraphId("nowhere.md"))).toBeNull();
  });

  it("stops the branch where it no longer matches the wiki", () => {
    const religion = page("Religion and beliefs");
    const cut = focusGraph(derived, [tree.rootId, religion.id, "gone", "x"], none);
    expect(cut.activeId).toBe(religion.id);
    expect(focusGraph(derived, ["elsewhere"], none).activeId).toBe(tree.rootId);
  });

  it("lays the whole demo wiki out without overlap", () => {
    const { items } = everything();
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

describe("conversations", () => {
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
  const page = { id: "P", type: "category", title: "P", childIds: [], parentId: null, tags: [] };
  const derived = {
    tree: { rootId: "P", libraryId: "L", nodes: new Map([["P", page]]) },
    hierarchy: {
      // From the newest to the oldest.
      discussionsAt: new Map([
        ["P", [entry("discussions/b/index.md"), entry("discussions/a/index.md")]],
      ]),
      placeOf: new Map([
        ["discussions/a/index.md", "P"],
        ["discussions/b/index.md", "P"],
      ]),
      sourcesAt: new Map(),
    },
    threads,
    quizEvents: [],
  } as unknown as Derived;
  const none = new Map<string, SourceIndexNode | null>();
  const group = groupGraphId("discussions", "P");
  const conv = (path: string) => discussionGraphId(`discussions/${path}/index.md`);
  const id = (path: string, m: string) => messageGraphId(`discussions/${path}/index.md`, m);

  it("names a message in the graph by its conversation and itself", () => {
    expect(readMessageGraphId(id("a", "q2"))).toEqual({
      conversation: "discussions/a/index.md",
      message: "q2",
    });
    expect(readMessageGraphId("01ABC")).toBeNull();
  });

  it("follows each discussion by its messages, each reply under the message it answers", () => {
    const { items } = buildGraph(
      derived,
      new Set([group, conv("a"), id("a", "q"), id("a", "r1")]),
      none,
    );
    expect(items.filter((i) => i.parentId === "P").map((i) => i.id)).toEqual([group]);
    expect(items.filter((i) => i.parentId === group).map((i) => i.id)).toEqual([
      conv("b"),
      conv("a"),
    ]);
    expect(items.filter((i) => i.parentId === conv("a")).map((i) => i.id)).toEqual([id("a", "q")]);
    // Two answers to the question, side by side.
    expect(items.filter((i) => i.parentId === id("a", "q")).map((i) => i.id)).toEqual([
      id("a", "r1"),
      id("a", "r2"),
    ]);
    expect(items.find((i) => i.id === id("a", "q2"))).toMatchObject({
      kind: "message",
      depth: 5,
      title: "Message q2",
    });
    // The branch of a message, from the root down through its conversation.
    expect(graphPath(derived, id("a", "q2"))).toEqual([
      "P",
      group,
      conv("a"),
      id("a", "q"),
      id("a", "r1"),
      id("a", "q2"),
    ]);
    expect(graphPath(derived, id("a", "nowhere"))).toBeNull();
  });

  it("shows only the children of the active message, as for any element", () => {
    const graph = focusGraph(derived, ["P", group, conv("a"), id("a", "q")], none);
    const shown = new Set(graph.items.map((i) => i.id));
    expect(shown.has(id("a", "r1"))).toBe(true);
    expect(shown.has(id("a", "r2"))).toBe(true);
    // Not the messages further down.
    expect(shown.has(id("a", "q2"))).toBe(false);
    expect(graph.edges).toHaveLength(graph.items.length - 1);
  });

  it("writes Eugenia's answer under the message it answers, as it comes", () => {
    const draft = { ...at("answering", "r3", "eugenia"), content: "Writ" };
    const pending = {
      conversation: "discussions/a/index.md",
      kind: "discussion" as const,
      data: draft,
      pending: true,
    };
    const path = graphPath(derived, id("a", "answering"), pending)!;
    expect(path.at(-2)).toBe(id("a", "r3"));
    const writing = focusGraph(derived, path, none, { pending });
    expect(writing.activeId).toBe(id("a", "answering"));
    const card = writing.items.find((i) => i.id === id("a", "answering"))!;
    expect(card.message!.pending).toBe(true);
    expect(card.title).toBe("Writ");
    expect(card.expandable).toBe(false);
  });
});
