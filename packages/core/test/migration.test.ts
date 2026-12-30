import { describe, expect, it } from "vitest";
import {
  gitBlobSha,
  hasErrors,
  migrateWiki,
  parseConfig,
  parseFlashcardBody,
  readDiscussion,
  readSourceIndex,
  validateWiki,
  type Migration,
} from "../src/index.ts";
import { applyChanges, memoryWiki, type Files, type MemoryWiki } from "./helpers.ts";

/** A file of the format 2: the frontmatter as it was written, then the text. */
const old = (frontmatter: string, body = ""): string => `---\n${frontmatter}\n---\n\n${body}\n`;

async function migrate(files: Files): Promise<Migration> {
  const list = Object.entries(files).map(async ([path, content]) => ({
    path,
    sha: await gitBlobSha(content),
  }));
  return migrateWiki({ files: await Promise.all(list), readText: async (path) => files[path]! });
}

/** The converted files, and the wiki they make, which must be valid. */
async function migrated(
  files: Files,
): Promise<{ files: Files; wiki: MemoryWiki; notes: string[] }> {
  const { needed, changes, notes } = await migrate(files);
  expect(needed).toBe(true);
  const after = applyChanges(files, changes);
  const wiki = await memoryWiki(after);
  expect(wiki.configProblems).toEqual([]);
  // Once converted, a wiki is not converted again.
  expect((await migrate(after)).needed).toBe(false);
  return { files: after, wiki, notes };
}

const CONFIG = "title: Old wiki\nroot: wiki/\n";
const BASE: Files = {
  ".notes/config.yml": CONFIG,
  "wiki/index.md": old("id: R\ntype: category\ntitle: Root\nvisibility: public"),
};

describe("migration from format 2", () => {
  it("has nothing to do for a wiki in the current format, or without a wiki", async () => {
    expect(await migrate({ ".notes/config.yml": "format: 3\nroot: wiki/\n" })).toEqual({
      needed: false,
      changes: [],
      notes: [],
    });
    expect((await migrate({ "README.md": "# Hello" })).needed).toBe(false);
  });

  it("renames the types and the fields, and keeps the others", async () => {
    const { files, wiki, notes } = await migrated({
      ...BASE,
      ".notes/config.yml": `${CONFIG}folder_name_max_length: 40\nmastery:\n  alpha: 0.4\ncustom: 1\n`,
      "wiki/fact/index.md": old(
        "id: K\ntype: knowledge\ntitle: Fact\ncreated: 2026-01-02T03:04:05.678Z\nupdated: 2026-01-03\nsources:\n  - ref: S\n  - ref: S\n    locator: p. 3\n  - description: A talk\nextracted_from: S\nmood: happy",
        "A **fact**.",
      ),
      "library/site/index.md": old(
        "id: S\ntype: source\nkind: web\ntitle: Site\npublished: 2019\nurl: example.org/page\ncategory: R",
        "Notes.",
      ),
    });
    expect(files["wiki/fact/index.md"]).toBe(
      "---\nid: K\ntype: knowledge\ntitle: Fact\nextracted_from: S\nreferences:\n  - S\n  - reference: S\n    locator: p. 3\n  - description: A talk\nmood: happy\ncreated_at: 2026-01-02T03:04:05Z\nmodified_at: 2026-01-03T00:00:00Z\n---\n\nA **fact**.\n",
    );
    expect(wiki.tree.nodes.get("S")).toMatchObject({
      type: "reference",
      referenceKind: "website",
      published: "2019",
      url: "https://example.org/page",
      filedIn: "R",
      // It had the default visibility, which is now written.
      declaredVisibility: "private",
    });
    const config = files[".notes/config.yml"]!;
    expect(config).toContain("format: 3\n");
    expect(config).not.toContain("folder_name_max_length");
    expect(parseConfig(config).config).toMatchObject({
      mastery: { alpha: 0.4 },
      extra: { custom: 1 },
    });
    expect(notes).toEqual([]);
    expect(validateWiki(wiki)).toEqual([]);
  });

  it("gives an identifier to the pages without one, the same each time", async () => {
    const source: Files = {
      ".notes/config.yml": CONFIG,
      "wiki/index.md": old("title: Root"),
      "wiki/a/index.md": "Only text, no fields.\n",
      "wiki/folder/sub/index.md": old("title: Sub\ntype: category"),
    };
    const { files, wiki } = await migrated(source);
    const nodes = [...wiki.tree.nodes.values()];
    expect(nodes.map((n) => n.path).sort()).toEqual([
      "library",
      "wiki",
      "wiki/a",
      "wiki/folder",
      "wiki/folder/sub",
    ]);
    expect(nodes.every((n) => /^\w{26}$/.test(n.id) && !n.virtual)).toBe(true);
    expect(wiki.tree.byPath.get("wiki/folder")!.title).toBe("Folder");
    expect(wiki.tree.byPath.get("wiki/a")!.title).toBe("A");
    expect((await migrated(source)).files).toEqual(files);
    expect(hasErrors(validateWiki(wiki))).toBe(false);
  });

  it("moves the pages of a repository without a root folder to wiki/", async () => {
    const { files, wiki } = await migrated({
      ".notes/config.yml": 'title: Old\nroot: ""\n',
      "index.md": old(
        "id: R\ntitle: Root",
        "![](r.png) [A](a/index.md), [book](library/book/index.md)",
      ),
      "r.png": "PNG",
      "a/index.md": old("id: A\ntitle: A", "[Root](../index.md) ![](p.png) [b](../library/book/)"),
      "a/p.png": "PNG",
      "library/book/index.md": old("id: B\ntype: source\ntitle: Book", "On [A](../../a/index.md)."),
      "discussions/2026-01-01-1000-x.md": old(
        "id: D\ntype: discussion\ntitle: X\nabout: A",
        "## user · 2026-01-01T10:00:00Z\nSee [A](../a/index.md).",
      ),
      "README.md": "See [A](a/index.md).\n",
      LICENSE: "Mine.",
    });
    expect(Object.keys(files).sort()).toEqual([
      ".notes/config.yml",
      "LICENSE",
      "README.md",
      "discussions/2026-01-01-1000-x/1/index.md",
      "discussions/2026-01-01-1000-x/index.md",
      "library/book/index.md",
      "library/index.md",
      "wiki/a/index.md",
      "wiki/a/p.png",
      "wiki/index.md",
      "wiki/r.png",
    ]);
    expect(wiki.config.root).toBe("wiki");
    expect(files["README.md"]).toBe("See [A](wiki/a/index.md).\n");
    expect(files["wiki/index.md"]).toContain(
      "![](r.png) [A](a/index.md), [book](../library/book/index.md)",
    );
    expect(files["library/book/index.md"]).toContain("On [A](../../wiki/a/index.md).");
    expect(validateWiki(wiki)).toEqual([]);
  });

  it("puts each message in the one it answers", async () => {
    const { wiki } = await migrated({
      ...BASE,
      ".notes/config.yml": `${CONFIG}discussions: talks\n`,
      // One file: a chain of messages.
      "talks/2026-01-01-1000-chain.md": old(
        "id: D1\ntype: discussion\ntitle: Chain\nscope_node: R",
        '## user · 2026-01-01T10:00:00Z\nWho?\n\n## eugenia · 2026-01-01T10:00:00Z\n<!-- eugenia: {"based_on": ["R"]} -->\nLilith.\n\\## user · 2026-01-01T10:00:09Z\n\n## user · 2026-01-01T10:01:00Z\nAnd Eve?',
      ),
      // A folder: a file for each message, with the one it answers.
      "talks/2026-01-02-1000-tree/index.md": old("id: D2\ntype: discussion\ntitle: Tree\nabout: R"),
      "talks/2026-01-02-1000-tree/a-user.md": old(
        "id: 01M1\ntype: message\nauthor: user\ncreated: 2026-01-02T10:00:00Z",
        "Question, see [root](../../wiki/index.md)",
      ),
      "talks/2026-01-02-1000-tree/b-eugenia.md": old(
        "id: 01M2\ntype: message\nauthor: eugenia\nparent: 01M1\ncreated: 2026-01-02T10:00:01Z",
        "Answer",
      ),
      "talks/2026-01-02-1000-tree/c-user.md": old(
        "id: 01M3\ntype: message\nauthor: user\nparent: 01M2\ncreated: 2026-01-02T10:00:02Z",
        "One",
      ),
      "talks/2026-01-02-1000-tree/d-user.md": old(
        "id: 01M4\ntype: message\nauthor: user\nparent: 01M2\ncreated: 2026-01-02T10:00:03Z",
        "Two",
      ),
      "talks/_embeddings/2026-01-01-1000-chain.json": "{}",
    });
    expect(wiki.config.discussions).toBe("talks");
    expect([...wiki.files.keys()].filter((p) => p.startsWith("talks/")).sort()).toEqual([
      "talks/2026-01-01-1000-chain/1/1/1/index.md",
      "talks/2026-01-01-1000-chain/1/1/index.md",
      "talks/2026-01-01-1000-chain/1/index.md",
      "talks/2026-01-01-1000-chain/index.md",
      "talks/2026-01-02-1000-tree/1/1/1/index.md",
      "talks/2026-01-02-1000-tree/1/1/2/index.md",
      "talks/2026-01-02-1000-tree/1/1/index.md",
      "talks/2026-01-02-1000-tree/1/index.md",
      "talks/2026-01-02-1000-tree/index.md",
    ]);
    const chain = readDiscussion(wiki, "talks/2026-01-01-1000-chain/index.md");
    expect(chain.fields.about).toBe("R");
    expect(chain.messages.map((m) => [m.role, m.content])).toEqual([
      ["user", "Who?"],
      ["eugenia", "Lilith.\n## user · 2026-01-01T10:00:09Z"],
      ["user", "And Eve?"],
    ]);
    expect(chain.messages[1]!.meta!.based_on).toEqual(["R"]);
    const tree = readDiscussion(wiki, "talks/2026-01-02-1000-tree/index.md");
    expect(tree.messages.map((m) => [m.meta!.id, m.meta!.parent])).toEqual([
      ["01M1", undefined],
      ["01M2", "01M1"],
      ["01M3", "01M2"],
      ["01M4", "01M2"],
    ]);
    expect(tree.messages[0]!.content).toBe("Question, see [root](../../wiki/index.md)");
    expect(validateWiki(wiki)).toEqual([]);
  });

  it("keeps the trace of the reviews, on flashcards in French too, or deleted since", async () => {
    const { wiki } = await migrated({
      ...BASE,
      "wiki/k/index.md": old("id: K\ntype: knowledge\ntitle: Fait", "Un **fait**."),
      "wiki/k/c/index.md": old(
        "id: C\ntype: flashcard\ntitle: Carte",
        "## Question\nQuoi ?\n\n## Réponse attendue\nUn fait.",
      ),
      "discussions/2026-01-01-1000-quiz.md": old(
        "id: Q\ntype: discussion\nkind: quiz\ntitle: Quiz\nscope_node: K",
        [
          '## eugenia · 2026-01-01T10:00:00Z\n<!-- eugenia: {"card": "C", "role": "question"} -->\nQuoi ?',
          "## user · 2026-01-01T10:00:10Z\nUn fait",
          '## eugenia · 2026-01-01T10:00:12Z\n<!-- eugenia: {"card": "C", "role": "feedback", "score": 0.9} -->\nOui.',
          '## eugenia · 2026-01-01T10:01:00Z\n<!-- eugenia: {"card": "GONE", "role": "question"} -->\nEt ?',
          '## eugenia · 2026-01-01T10:01:10Z\n<!-- eugenia: {"card": "GONE", "role": "feedback", "score": 0, "self": true} -->\nAuto-évaluation.',
          '## eugenia · 2026-01-01T10:02:00Z\n<!-- eugenia: {"role": "summary"} -->\nBilan.',
        ].join("\n\n"),
      ),
    });
    const source = "discussions/2026-01-01-1000-quiz/index.md";
    expect(wiki.quizEvents).toEqual([
      {
        card: "C",
        score: 0.9,
        at: "2026-01-01T10:00:12Z",
        source,
        answer: "Un fait",
        feedback: "Oui.",
      },
      {
        card: "GONE",
        score: 0,
        at: "2026-01-01T10:01:10Z",
        source,
        self: true,
        feedback: "Auto-évaluation.",
      },
    ]);
    expect(wiki.discussions.get(source)).toMatchObject({ kind: "quiz", about: "K", messages: 6 });
    const card = await wiki.readText("wiki/k/c/index.md");
    expect(parseFlashcardBody(card.split("---\n")[2]!).answer).toBe("Un fait.");
    expect(validateWiki(wiki)).toEqual([]);
  });

  it("gives the sections of an index an identifier, that discussions and knowledge refer to", async () => {
    const { files, wiki } = await migrated({
      ...BASE,
      "wiki/k/index.md": old(
        'id: K\ntype: knowledge\ntitle: Fact\nextracted_from: "S#one/two"',
        "A **fact**.",
      ),
      "library/book/index.md": old("id: S\ntype: source\ntitle: Book", "The text."),
      "library/book/_index/index.md": old(
        "type: source-index\ntitle: Book\nmodel: m\ntext_sha: abc1234\ngenerated: 2026-01-01T00:00:00Z",
        "What it says.",
      ),
      "library/book/_index/one/index.md": old("type: section\ntitle: One\norder: 1", "First."),
      "library/book/_index/one/two/index.md": old(
        "type: section\ntitle: Two\norder: 1",
        "Second.\n\n## Knowledge to extract\n\n### Fact\nA **fact**.\n\n- Question: What?\n- Answer: A fact",
      ),
      "discussions/2026-01-01-1000-x.md": old(
        'id: D\ntype: discussion\ntitle: X\nabout: "S#one"',
        '## eugenia · 2026-01-01T10:00:00Z\n<!-- eugenia: {"based_on": ["S#one/two"]} -->\nYes.',
      ),
    });
    const { root } = readSourceIndex(wiki, wiki.tree.nodes.get("S")!)!;
    expect(root.description).toBe("What it says.");
    const [one] = root.children;
    const [two] = one!.children;
    expect([one!.name, two!.name]).toEqual(["One", "Two"]);
    expect(two!.knowledge).toEqual([
      { title: "Fact", statement: "A **fact**.", question: "What?", answer: "A fact" },
    ]);
    expect(wiki.tree.nodes.get("K")!.extractedFrom).toBe(two!.id);
    const doc = readDiscussion(wiki, "discussions/2026-01-01-1000-x/index.md");
    expect(doc.fields.about).toBe(one!.id);
    expect(doc.messages[0]!.meta!.based_on).toEqual([two!.id]);
    expect(Object.values(files).join("\n")).not.toContain("S#one");
    expect(validateWiki(wiki)).toEqual([]);
  });

  it("keeps what it cannot convert, and says so", async () => {
    const broken = "---\ntitle: [oops\n---\nPrecious text\n";
    const { files, wiki, notes } = await migrated({
      ...BASE,
      "wiki/broken/index.md": broken,
      "wiki/date/index.md": old("id: DATE\ntitle: Date\ncreated: last summer"),
      "library/book/index.md": old("id: S\ntype: source\ntitle: Book\nfile: files/book.pdf"),
      "library/book/files/book.pdf": "PDF",
    });
    expect(files["wiki/broken/index.md"]).toBe(broken);
    expect(files["library/book/book.pdf"]).toBe("PDF");
    expect(wiki.tree.nodes.get("S")!.file).toBe("book.pdf");
    expect(notes).toEqual([
      expect.stringContaining("“wiki/broken/index.md” is left as it is"),
      "The date “last summer” of “Date” cannot be read: it is left out.",
    ]);
  });
});
