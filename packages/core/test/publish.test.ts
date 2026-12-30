import { describe, expect, it } from "vitest";
import {
  buildPublication,
  loadWiki,
  parsePage,
  parseSummary,
  writeSummary,
  type PublishedFile,
} from "../src/index.ts";
import {
  applyChanges,
  CONFIG as BASE_CONFIG,
  discussion,
  memoryWiki,
  page,
  type Files,
} from "./helpers.ts";

const CONFIG = `${BASE_CONFIG}private_repo: alice/wiki\nmastery:\n  alpha: 0.4\n`;

const knowledge = page(
  { id: "K", type: "knowledge", title: "Fact", extracted_from: "PRIV" },
  "A public **fact**.",
).replace(
  "extracted_from: PRIV\n",
  "extracted_from: PRIV\nreferences:\n  - reference: PUB\n    locator: p. 3\n  - PRIV\n  - GONE\n  - description: Article\n    url: https://example.org\n",
);

const BASE: Files = {
  ".notes/config.yml": CONFIG,
  "wiki/index.md": page(
    { id: "R", title: "Root", visibility: "public" },
    "See [Science](science/index.md) and [Secret](secret/index.md).",
  ),
  "wiki/science/index.md": page(
    { id: "S", title: "Science", visibility: "public" },
    "Image ![photo](photo.png), [notebook](../secret/notebook.pdf) and [article](../../library/article/index.md).",
  ),
  "wiki/science/photo.png": "PNG",
  "wiki/science/fact/index.md": knowledge,
  "wiki/science/fact/card/index.md": page(
    { id: "C", type: "flashcard", title: "Card" },
    "## Question\nWhat?\n\n## Expected answer\nA fact.",
  ),
  // Embeddings of public pages: computed on private content, never published.
  "wiki/_embedding.json": '{"format": "eugenia-embedding"}\n',
  "wiki/science/_embedding.json": '{"format": "eugenia-embedding"}\n',
  "wiki/secret/index.md": page({ id: "P", title: "Secret", visibility: "private" }, "Confidential"),
  "wiki/secret/notebook.pdf": "PDF",
  "library/article/index.md": page(
    {
      id: "PRIV",
      type: "reference",
      kind: "article",
      title: "Private article",
      authors: ["Jane Doe"],
      published_at: "2019",
      url: "https://example.org/article",
      tags: ["personal"],
      file: "article.pdf",
      reading: "unfinished",
    },
    "My private reading notes.",
  ),
  "library/article/article.pdf": "personal PDF",
  "library/article/scan.png": "PNG",
  "library/site/index.md": page(
    {
      id: "PUB",
      type: "reference",
      kind: "website",
      title: "Website",
      visibility: "public",
      url: "https://example.org/site",
      file: "copy.pdf",
    },
    "Screenshot: ![screenshot](screenshot.png)",
  ),
  "library/site/copy.pdf": "personal copy",
  "library/site/screenshot.png": "PNG",
  // Knowledge to extract, proposed by a model: for the user only.
  "library/site/_knowledge.md": page({ type: "knowledge-proposals" }, "### Fact\nA fact."),
  ...discussion("2026-01-01-1000-quiz", {
    id: "Q",
    type: "quiz",
    title: "Quiz",
    about: "R",
    visibility: "public",
  }),
  ...discussion("2026-01-01-1100-personal", {
    id: "D1",
    title: "Personal",
    about: "R",
    visibility: "private",
  }),
  ...discussion(
    "2026-01-02-1000-open",
    { id: "D2", kind: "question", title: "Open", visibility: "public", about: "P", scope: "K" },
    {
      "1": { content: "See [secret](../../../wiki/secret/index.md)" },
      "1/1": { fields: { author: "ai", based_on: ["P", "K"] }, content: "A fact." },
    },
  ),
};

async function withSummaries(files: Files): Promise<Files> {
  const wiki = await memoryWiki(files);
  const everything = { body: "Everything, including the secret.", model: "m" };
  const open = { body: "The public part: [Science](science/index.md).", model: "m" };
  return applyChanges(files, [
    ...(await writeSummary(wiki.view, "R", "private", everything)),
    ...(await writeSummary(wiki.view, "R", "public", open)),
  ]);
}

function content(files: PublishedFile[], path: string): string | undefined {
  const file = files.find((f) => f.path === path);
  return file && "content" in file ? file.content : undefined;
}

describe("publication", async () => {
  const files = await withSummaries(BASE);
  const wiki = await memoryWiki(files);
  const publication = await buildPublication(wiki.view, {
    publicRepo: "alice/wiki-public",
    now: new Date("2026-11-17T12:00:00Z"),
  });
  const paths = publication.files.map((f) => f.path).sort();

  it("never publishes embeddings, not even those of public pages", () => {
    expect(wiki.tree.nodes.get("S")!.embedding?.path).toBe("wiki/science/_embedding.json");
    expect(wiki.tree.nodes.get("S")!.attachments.map((a) => a.path)).not.toContain(
      "wiki/science/_embedding.json",
    );
    expect(paths.filter((p) => p.endsWith("_embedding.json"))).toEqual([]);
  });

  it("only publishes public nodes and reference records, without quizzes or personal files", () => {
    expect(publication.ok).toBe(true);
    expect(paths).toEqual([
      ".notes/config.yml",
      ".notes/index.json",
      "README.md",
      "discussions/2026-01-02-1000-open/1/1/index.md",
      "discussions/2026-01-02-1000-open/1/index.md",
      "discussions/2026-01-02-1000-open/index.md",
      "library/article/index.md",
      "library/site/index.md",
      "library/site/screenshot.png",
      "wiki/_summary.md",
      "wiki/index.md",
      "wiki/science/fact/card/index.md",
      "wiki/science/fact/index.md",
      "wiki/science/index.md",
      "wiki/science/photo.png",
    ]);
    expect(publication.stats).toMatchObject({
      knowledge: 1,
      flashcards: 1,
      sources: 1,
      records: 1,
    });
  });

  it("publishes only the bibliographic record of a private reference", () => {
    const record = content(publication.files, "library/article/index.md")!;
    const doc = parsePage(record);
    expect(doc.fields).toEqual({
      id: "PRIV",
      type: "reference",
      kind: "article",
      title: "Private article",
      visibility: "private",
      authors: ["Jane Doe"],
      published: "2019",
      url: "https://example.org/article",
    });
    expect(record).not.toContain("reading:");
    expect(doc.body).toBe("");
    expect(record).not.toContain("reading notes");
    expect(record).not.toContain("article.pdf");
    expect(record).not.toContain("personal");
  });

  it("publishes the public description as _summary.md", () => {
    const summary = parseSummary(content(publication.files, "wiki/_summary.md")!);
    expect(summary.body).toBe("The public part: [Science](science/index.md).");
    // It only names public pages.
    expect(Object.keys(summary.sources).sort()).toEqual(["R", "S"]);
  });

  it("turns links to unpublished content into text, but keeps links to reference records", () => {
    expect(parsePage(content(publication.files, "wiki/index.md")!).body).toBe(
      "See [Science](science/index.md) and Secret.",
    );
    const science = parsePage(content(publication.files, "wiki/science/index.md")!);
    expect(science.body).toBe(
      "Image ![photo](photo.png), notebook and [article](../../library/article/index.md).",
    );
    const folder = "discussions/2026-01-02-1000-open";
    expect(content(publication.files, `${folder}/1/index.md`)).toContain("See secret");
    // What was said about a private page is about the nearest public one.
    const open = content(publication.files, `${folder}/index.md`)!;
    expect(open).toContain("about: R\n");
    expect(open).toContain("scope: K\n");
    expect(content(publication.files, `${folder}/1/1/index.md`)).toMatch(
      /based_on:(?: \[K\]|\s+- K)\n/,
    );
  });

  it("keeps citations of private references, drops unknown ones and personal files", () => {
    const fact = parsePage(content(publication.files, "wiki/science/fact/index.md")!);
    expect(fact.fields.sources).toEqual([
      { ref: "PUB", locator: "p. 3" },
      { ref: "PRIV" },
      { description: "Article", url: "https://example.org" },
    ]);
    expect(fact.fields.extracted_from).toBe("PRIV");
    const site = parsePage(content(publication.files, "library/site/index.md")!);
    expect(site.fields.file).toBeUndefined();
    expect(site.fields.url).toBe("https://example.org/site");
  });

  it("publishes a configuration without personal settings, and an index", () => {
    const config = content(publication.files, ".notes/config.yml")!;
    expect(config).toContain("private_repo: alice/wiki");
    expect(config).not.toContain("mastery");
    expect(publication.index.version).toBe(5);
    expect(publication.index.files.map((f) => f.path)).not.toContain(".notes/index.json");
    expect(publication.index.files.every((f) => /^[0-9a-f]{40}$/.test(f.sha))).toBe(true);
  });

  it("gives a visitor the whole wiki in its index", async () => {
    const { files: listed, texts } = publication.index;
    const requested: string[] = [];
    const visited = await loadWiki({
      files: listed,
      readText: async (path) => {
        requested.push(path);
        return texts[path]!;
      },
    });
    expect(requested.every((path) => path in texts)).toBe(true);
    expect([...visited.tree.nodes.keys()].sort()).toEqual(
      ["C", "K", "PRIV", "PUB", "R", "S", "virtual:library"].sort(),
    );
    expect(visited.tree.nodes.get("K")).toMatchObject({
      type: "knowledge",
      refs: ["PUB", "PRIV"],
      sourced: true,
      extractedFrom: "PRIV",
    });
    expect(visited.tree.nodes.get("PRIV")).toMatchObject({
      isPublic: false,
      referenceKind: "article",
    });
    expect([...visited.discussions.values()].map((d) => d.id)).toEqual(["D2"]);
    expect(JSON.stringify(texts)).not.toMatch(/Confidential|reading notes|including the secret/);
  });

  it("does not publish what an unreadable private reference says", async () => {
    const bad = await memoryWiki({
      ...files,
      "library/article/index.md": "---\ntitle: [oops\n---\nNotes",
    });
    const result = await buildPublication(bad.view);
    expect(result.ok).toBe(true);
    const record = content(result.files, "library/article/index.md") ?? "";
    expect(record).not.toContain("Notes");
    expect(record).not.toContain("oops");
  });

  it("refuses a public description generated from a private node", async () => {
    const leaked = files["wiki/_summary.public.md"]!.replace(/^( +)R: /m, "$1P: abcdef0\n$1R: ");
    const bad = await memoryWiki({ ...files, "wiki/_summary.public.md": leaked });
    const result = await buildPublication(bad.view);
    expect(result.ok).toBe(false);
    expect(result.problems.find((p) => p.level === "error")?.code).toBe("private-description");
    expect(result.files.some((f) => f.path === "wiki/_summary.md")).toBe(false);
  });

  it("refuses a tree that breaks rule 3", async () => {
    const bad = await memoryWiki({
      ...files,
      "wiki/secret/leak/index.md": page({ id: "F", title: "Leak", visibility: "public" }),
    });
    const result = await buildPublication(bad.view);
    expect(result.ok).toBe(false);
    expect(result.problems.some((p) => p.code === "public-under-private")).toBe(true);
  });

  it("refuses a public page whose frontmatter is unreadable", async () => {
    const bad = await memoryWiki({
      ...files,
      "wiki/science/broken/index.md": "---\ntitle: [oops\n---\nText",
    });
    const result = await buildPublication(bad.view);
    expect(result.ok).toBe(false);
  });
});
