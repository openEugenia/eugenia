import { describe, expect, it } from "vitest";
import {
  buildHierarchy,
  buildPublication,
  categoryForSource,
  cosineSimilarity,
  deleteNode,
  discussionInBranch,
  discussionsInBranch,
  elementVector,
  embeddingChanges,
  findIndexNode,
  hierarchyAncestors,
  indexAncestry,
  indexKnowledge,
  isInBranch,
  normalizeKnowledgeTree,
  parsePage,
  readSourceIndex,
  sourceIndexChanges,
  sourceIndexState,
  sourceIndexText,
  sourceSections,
  sourcesIn,
  sourcesInBranch,
  updatePage,
  validateWiki,
  vectorItems,
  type KnowledgeNode,
} from "../src/index.ts";
import { applyChanges, CONFIG, discussion, memoryWiki, page, type Files } from "./helpers.ts";

const TREE: KnowledgeNode = {
  name: "Article on Lilith",
  description: "The figure of Lilith, from Mesopotamia to astrology.",
  children: [
    {
      name: "Origins",
      description: "Lilith comes from Mesopotamian demonology.",
      knowledge: [
        {
          title: "Mesopotamian origin of Lilith",
          statement: "**Lilith** comes from Mesopotamian demonology.",
          question: "Where does the figure of Lilith come from?",
          answer: "Mesopotamian demonology",
        },
      ],
      children: [{ name: "Lilitu", description: "Mesopotamian wind demons.", children: [] }],
    },
    { name: "Black Moon", description: "In astrology, the apogee of the Moon.", children: [] },
  ],
};

const BASE: Files = {
  ".notes/config.yml": CONFIG,
  "wiki/index.md": page({ id: "R", title: "Root", visibility: "public" }),
  "wiki/religion/index.md": page({ id: "REL", title: "Religion", visibility: "public" }),
  "wiki/religion/myths/index.md": page({ id: "MYT", title: "Myths", visibility: "private" }),
  "wiki/religion/myths/lilith/index.md": page(
    { id: "K", type: "knowledge", title: "Lilith" },
    "**Lilith** is a female demon.",
  ),
  "wiki/religion/myths/lilith/card/index.md": page(
    { id: "C", type: "flashcard", title: "Card" },
    "## Question\nWho?\n\n## Expected answer\nLilith",
  ),
  "library/article/index.md": page(
    {
      id: "SRC",
      type: "reference",
      title: "Article on Lilith",
      category: "MYT",
      visibility: "public",
    },
    "Lilith comes from Mesopotamia.",
  ),
  "library/book/index.md": page({ id: "BOOK", type: "reference", title: "Book", category: "REL" }),
  "library/loose/index.md": page({ id: "LOOSE", type: "reference", title: "Loose" }),
  "library/lost/index.md": page({ id: "LOST", type: "reference", title: "Lost", category: "GONE" }),
  "library/odd/index.md": page({ id: "ODD", type: "reference", title: "Odd", category: "K" }),
  ...discussion(
    "2026-01-01-1000-about-card",
    { id: "D1", title: "About the card", about: "C" },
    {
      "1": { content: "Who is Lilith?" },
      "1/1": { fields: { author: "ai" }, content: "A demon." },
    },
  ),
  ...discussion("2026-01-01-1100-about-source", {
    id: "D2",
    title: "About the reference",
    about: "SRC",
  }),
  ...discussion("2026-01-01-1200-quiz", { id: "Q", type: "quiz", title: "Quiz", about: "REL" }),
  ...discussion("2026-01-01-1300-note", { id: "N", kind: "note", title: "Note", about: "R" }),
};

const D = (name: string): string => `discussions/2026-01-01-${name}/index.md`;

async function placed(files: Files) {
  const wiki = await memoryWiki(files);
  const hierarchy = buildHierarchy(
    wiki.tree,
    [...wiki.discussions].map(([path, meta]) => ({ path, meta })),
  );
  return { wiki, hierarchy };
}

describe("common hierarchy", () => {
  it("files each reference in its category, at the root otherwise", async () => {
    const { wiki } = await placed(BASE);
    const filed = (id: string): string | undefined => wiki.tree.nodes.get(id)?.filedIn;
    expect(filed("SRC")).toBe("MYT");
    expect(filed("BOOK")).toBe("REL");
    expect(filed("LOOSE")).toBe("R");
    expect(filed("LOST")).toBe("R");
    expect(filed("ODD")).toBe("R");
    const codes = validateWiki(wiki.view).map((p) => `${p.code}:${p.nodeId}`);
    expect(codes).toContain("unknown-node:LOST");
    expect(codes).toContain("wrong-class:ODD");
    expect(sourcesIn(wiki.tree, "MYT").map((s) => s.id)).toEqual(["SRC"]);
    expect(
      sourcesInBranch(wiki.tree, "REL")
        .map((s) => s.id)
        .sort(),
    ).toEqual(["BOOK", "SRC"]);
    const source = wiki.tree.nodes.get("SRC")!;
    expect(hierarchyAncestors(wiki.tree, source).map((n) => n.id)).toEqual(["R", "REL", "MYT"]);
    expect(isInBranch(wiki.tree, "REL", source)).toBe(true);
    expect(isInBranch(wiki.tree, "REL", wiki.tree.nodes.get("LOOSE")!)).toBe(false);
  });

  it("places each discussion under the page it was started from", async () => {
    const { wiki, hierarchy } = await placed(BASE);
    const place = (path: string): string | undefined => hierarchy.placeOf.get(D(path));
    // From a flashcard: under its knowledge item.
    expect(place("1000-about-card")).toBe("K");
    expect(place("1100-about-source")).toBe("SRC");
    expect(place("1200-quiz")).toBe("REL");
    expect(place("1300-note")).toBe("R");
    expect(hierarchy.discussionById.get("D2")?.path).toBe(D("1100-about-source"));
    expect(hierarchy.sourcesAt.get("MYT")?.map((s) => s.id)).toEqual(["SRC"]);
    // A discussion about a reference belongs to the branch of the category of the reference.
    expect(discussionInBranch(wiki.tree, hierarchy, "MYT", D("1100-about-source"))).toBe(true);
    expect(discussionInBranch(wiki.tree, hierarchy, "MYT", D("1300-note"))).toBe(false);
  });

  it("files a reference in another category, or at the root", async () => {
    const { wiki } = await placed(BASE);
    const [change] = await updatePage(wiki.view, "LOOSE", { category: "MYT" });
    expect(change).toMatchObject({ op: "write", path: "library/loose/index.md" });
    expect(parsePage((change as { content: string }).content).fields.category).toBe("MYT");
    const [cleared] = await updatePage(wiki.view, "SRC", { category: null });
    expect(parsePage((cleared as { content: string }).content).fields.category).toBeUndefined();
  });

  it("moves up what was filed in a deleted branch", async () => {
    const { wiki } = await placed(BASE);
    const changes = await deleteNode(wiki.view, "MYT", { recursive: true });
    const after = await placed(applyChanges(BASE, changes));
    // The reference moves to the parent category, the discussion of the deleted knowledge too.
    expect(after.wiki.tree.nodes.get("SRC")?.filedIn).toBe("REL");
    expect(after.hierarchy.placeOf.get(D("1000-about-card"))).toBe("REL");
    const unknown = validateWiki(after.wiki.view).filter((p) => p.code === "unknown-node");
    expect(unknown.map((p) => p.nodeId)).toEqual(["LOST"]);

    const fromSource = await deleteNode(wiki.view, "SRC");
    const afterSource = await placed(applyChanges(BASE, fromSource));
    expect(afterSource.hierarchy.placeOf.get(D("1100-about-source"))).toBe("MYT");

    // At the root, the category disappears.
    const top = await deleteNode(wiki.view, "REL", { recursive: true });
    const afterTop = applyChanges(BASE, top);
    expect(parsePage(afterTop["library/book/index.md"]!).fields.category).toBeUndefined();
  });
});

/** The files, with an index of the article generated like the app does. */
async function indexed(files: Files, root: KnowledgeNode = TREE): Promise<Files> {
  const wiki = await memoryWiki(files);
  const source = wiki.tree.nodes.get("SRC")!;
  const changes = await sourceIndexChanges(wiki.view, source, {
    model: "mistral-large-latest",
    text: sourceIndexText(wiki.view, source),
    root,
    now: new Date("2026-11-23T10:00:00.500Z"),
  });
  return applyChanges(files, changes);
}

const INDEX = "library/article/_index";

describe("index of a reference (_index/, one node per section)", () => {
  it("writes one node per section, and reads the tree back", async () => {
    const files = await indexed(BASE);
    expect(
      Object.keys(files)
        .filter((p) => /^library.article._/.test(p))
        .sort(),
    ).toEqual([
      `${INDEX}/black-moon/index.md`,
      `${INDEX}/index.md`,
      `${INDEX}/origins/_knowledge.md`,
      `${INDEX}/origins/index.md`,
      `${INDEX}/origins/lilitu/index.md`,
    ]);
    expect(files[`${INDEX}/index.md`]).toMatch(
      /^---\ntype: summary\nmodel: mistral-large-latest\ngenerated_at: 2026-11-23T10:00:00Z\nmade_from:\n +SRC: \w{7}\n---\n\nThe figure of Lilith, from Mesopotamia to astrology\.\n$/,
    );
    expect(files[`${INDEX}/origins/index.md`]).toMatch(/^---\nid: \w{26}\ntype: section\n/);
    expect(files[`${INDEX}/origins/_knowledge.md`]).toMatch(/^---\ntype: knowledge-proposals\n/);
    expect(files[`${INDEX}/origins/_knowledge.md`]!.split("---\n")[2]).toBe(
      [
        "",
        "### Mesopotamian origin of Lilith",
        "**Lilith** comes from Mesopotamian demonology.",
        "",
        "- Question: Where does the figure of Lilith come from?",
        "- Answer: Mesopotamian demonology",
        "",
      ].join("\n"),
    );
    const wiki = await memoryWiki(files);
    const source = wiki.tree.nodes.get("SRC")!;
    expect(source.sourceIndex?.root?.path).toBe(`${INDEX}/index.md`);
    expect(source.sourceIndex?.pages).toHaveLength(4);
    // The sections are nodes, but not pages of the library.
    expect(validateWiki(wiki.view).filter((p) => p.path?.includes("/_index/"))).toEqual([]);
    expect([...wiki.tree.nodes.values()].filter((n) => n.path.includes("_index"))).toEqual([]);
    const doc = readSourceIndex(wiki.view, source)!;
    expect(doc).toMatchObject({ model: "mistral-large-latest", generated: "2026-11-23T10:00:00Z" });
    expect(doc.root.id).toBe("SRC");
    expect(doc.root.children.map((c) => c.key)).toEqual(["origins", "black-moon"]);
    expect(doc.root.children[0]!.knowledge).toEqual(TREE.children[0]!.knowledge);

    const sections = sourceSections(doc.root);
    expect(sections.map((s) => `${s.key} ${s.name} [${s.path.join("/")}]`)).toEqual([
      "origins Origins []",
      "origins/lilitu Lilitu [Origins]",
      "black-moon Black Moon []",
    ]);
    expect(sections[0]!.childKeys).toEqual(["origins/lilitu"]);
    expect(wiki.tree.sections.get(sections[1]!.id)).toEqual({
      sourceId: "SRC",
      key: "origins/lilitu",
    });
    expect(findIndexNode(doc.root, "origins/lilitu")?.name).toBe("Lilitu");
    expect(findIndexNode(doc.root, "origins/other")).toBeUndefined();
    expect(indexAncestry(doc.root, "origins/lilitu").map((n) => n.name)).toEqual([
      "Article on Lilith",
      "Origins",
      "Lilitu",
    ]);
    expect(indexKnowledge(doc.root).map((k) => k.key)).toEqual(["origins"]);
  });

  it("replaces a previous index, and follows its reference when it is renamed", async () => {
    const files = await indexed(BASE);
    const again = await indexed(files, { ...TREE, children: [TREE.children[1]!] });
    expect(
      Object.keys(again)
        .filter((p) => p.includes("/_index/"))
        .sort(),
    ).toEqual([`${INDEX}/black-moon/index.md`, `${INDEX}/index.md`]);
    // The section that is still there keeps its identifier.
    const id = (text: string): string => /^id: (\w+)$/m.exec(text)![1]!;
    expect(id(again[`${INDEX}/black-moon/index.md`]!)).toBe(
      id(files[`${INDEX}/black-moon/index.md`]!),
    );
    const wiki = await memoryWiki(files);
    const renamed = applyChanges(files, await updatePage(wiki.view, "SRC", { title: "Lilith" }));
    expect(renamed["library/lilith/_index/origins/lilitu/index.md"]).toBe(
      files[`${INDEX}/origins/lilitu/index.md`],
    );
  });

  it("cleans the generated tree and detects a changed reference", async () => {
    expect(
      normalizeKnowledgeTree({
        name: "  Root  ",
        description: " About ",
        knowledge: [{ title: "", statement: "  A **fact**. ", question: "Q?", answer: "A" }],
        children: [
          {
            name: " ",
            description: "",
            children: [{ name: "Kept", description: "", children: [] }],
          },
        ],
      }),
    ).toEqual({
      name: "Root",
      description: "About",
      knowledge: [{ title: "Knowledge", statement: "A **fact**.", question: "Q?", answer: "A" }],
      children: [{ name: "Kept", description: "", knowledge: [], children: [] }],
    });
    const files = await indexed(BASE);
    const state = async (changed: Files) => {
      const wiki = await memoryWiki(changed);
      return sourceIndexState(wiki.view, wiki.tree.nodes.get("SRC")!);
    };
    expect(await state(files)).toMatchObject({
      status: "current",
      text: "# Article on Lilith\n\nLilith comes from Mesopotamia.",
      meta: { model: "mistral-large-latest", generated: "2026-11-23T10:00:00Z" },
    });
    const path = "library/article/index.md";
    const edited = { ...files, [path]: files[path]!.replace("Mesopotamia.", "Sumer.") };
    expect((await state(edited)).status).toBe("stale");
    expect((await state(BASE)).status).toBe("missing");
  });
});

describe("search by meaning across the hierarchy", () => {
  const unit = (i: number): number[] => Array.from({ length: 8 }, (_, j) => (j === i ? 1 : 0));

  it("lists pages, discussions (except quizzes) and the sections of the indexes", async () => {
    const wiki = await memoryWiki(await indexed(BASE));
    const items = await vectorItems(wiki.view, "mistral-embed");
    const byKind = (kind: string): string[] =>
      items
        .filter((i) => i.kind === kind)
        .map((i) => i.id)
        .sort();
    // One vector per message, and one for a discussion whose title says something.
    const discussed = items.filter((i) => i.kind === "discussion");
    expect(new Set(discussed.map((i) => i.elementId))).toEqual(new Set(["D1", "D2", "N"]));
    expect(discussed.filter((i) => i.elementId === "D1").map((i) => i.text)).toEqual([
      "About the card",
      "Who is Lilith?",
      "A demon.",
    ]);
    expect(discussed.every((i) => !i.isPublic)).toBe(true);
    expect(discussed.find((i) => i.elementId === "D1")!.discussionPath).toBe(D("1000-about-card"));
    expect(
      items
        .filter((i) => i.kind === "section")
        .map((i) => i.sectionKey)
        .sort(),
    ).toEqual(["black-moon", "origins", "origins/lilitu"]);
    expect(byKind("page")).toContain("SRC");
    expect(byKind("page")).not.toContain("C");
    const lilitu = items.find((i) => i.sectionKey === "origins/lilitu")!;
    expect(lilitu.text).toContain("Mesopotamian wind demons.");
    expect(lilitu).toMatchObject({ status: "missing", isPublic: true });
    expect(lilitu.node?.id).toBe("SRC");

    // Only some of them.
    const some = await vectorItems(wiki.view, "mistral-embed", {
      nodes: [wiki.tree.nodes.get("SRC")!],
      discussions: [],
    });
    expect(some.map((i) => i.kind).sort()).toEqual(["page", "section", "section", "section"]);
  });

  it("writes one vector beside each node, and keeps the current ones", async () => {
    const files = await indexed(BASE);
    const wiki = await memoryWiki(files);
    const items = await vectorItems(wiki.view, "mistral-embed");
    const vectors = new Map(items.map((item, i) => [item.id, unit(i % 8)]));
    const written = applyChanges(
      files,
      await embeddingChanges(wiki.view, items, vectors, "mistral-embed"),
    );
    expect(Object.keys(written)).toContain(`${INDEX}/origins/lilitu/_embedding.json`);
    expect(Object.keys(written)).toContain(
      "discussions/2026-01-01-1000-about-card/1/1/_embedding.json",
    );

    // Every vector is current; only one section changes.
    const again = await memoryWiki(written);
    const current = await vectorItems(again.view, "mistral-embed");
    expect(current.filter((i) => i.status !== "current" || !i.vector)).toEqual([]);
    const { id } = current.find((i) => i.sectionKey === "black-moon")!;
    const changes = await embeddingChanges(
      again.view,
      current,
      new Map([[id, unit(3)]]),
      "mistral-embed",
    );
    expect(changes.map((c) => c.path)).toEqual([`${INDEX}/black-moon/_embedding.json`]);
    const updated = await memoryWiki(applyChanges(written, changes));
    const vector = await elementVector(updated.view, id);
    expect(vector).toMatchObject({ status: "current", model: "mistral-embed" });
    expect(cosineSimilarity(vector!.values, unit(3))).toBeGreaterThan(0.99);
  });
});

describe("publication of the common hierarchy", async () => {
  const files: Files = {
    ...(await indexed(BASE)),
    [`${INDEX}/origins/_embedding.json`]: "{}",
    "library/book/_index/index.md": page({ model: "m" }, "What the book says."),
  };

  it("publishes the index of a public reference, and a category only if it is public", async () => {
    const wiki = await memoryWiki(files);
    const publication = await buildPublication(wiki.view);
    const paths = publication.files.map((f) => f.path);
    expect(paths).toContain("library/article/_index/index.md");
    expect(paths).toContain("library/article/_index/origins/lilitu/index.md");
    expect(paths.filter((p) => /_embedding|_knowledge/.test(p))).toEqual([]);
    expect(paths).not.toContain("library/book/_index/index.md");
    expect(publication.stats.indexes).toBe(1);
    const content = (path: string): string =>
      (publication.files.find((f) => f.path === path) as { content: string }).content;
    // "Myths" is private: the public reference is published without its category.
    expect(parsePage(content("library/article/index.md")).fields.category).toBeUndefined();
    // The record of a private reference keeps a public category.
    expect(parsePage(content("library/book/index.md")).fields.category).toBe("REL");
    expect(publication.index.texts["library/book/index.md"]).toContain("category: REL");
  });
});

describe("discussions of a branch", () => {
  it("counts the discussions placed in a branch", async () => {
    const wiki = await memoryWiki(BASE);
    const hierarchy = buildHierarchy(
      wiki.tree,
      [...wiki.discussions].map(([path, meta]) => ({ path, meta })),
    );
    const ids = (id: string): string[] =>
      discussionsInBranch(wiki.tree, hierarchy, id).map((d) => d.meta.id);
    expect(ids("MYT")).toEqual(["D2", "D1"]);
    expect(ids("REL")).toEqual(["Q", "D2", "D1"]);
    expect(ids("R")).toHaveLength(4);
  });
});

describe("category of a reference drawn from its knowledge", () => {
  const parents: Record<string, string> = { S: "R", A: "S", P: "S", H: "R", N: "A" };
  const parentOf = (id: string): string | undefined => parents[id];
  it("takes the deepest common category, or the most used one", () => {
    expect(categoryForSource(["A", "A"], parentOf, "R")).toBe("A");
    expect(categoryForSource(["A", "N"], parentOf, "R")).toBe("A");
    expect(categoryForSource(["A", "P"], parentOf, "R")).toBe("S");
    expect(categoryForSource(["H", "A", "A"], parentOf, "R")).toBe("A");
    expect(categoryForSource(["H", "A"], parentOf, "R")).toBe("H");
    expect(categoryForSource([], parentOf, "R")).toBe("R");
  });
});
