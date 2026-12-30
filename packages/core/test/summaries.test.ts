import { describe, expect, it } from "vitest";
import {
  parseSummary,
  regenerationOrder,
  summaryInvolvesPrivate,
  summaryStates,
  writeSummary,
} from "../src/index.ts";
import { applyChanges, CONFIG, memoryWiki, page, type Files } from "./helpers.ts";

/** The files, with a new description of a category. */
async function described(
  files: Files,
  nodeId: string,
  options: { scope?: "private" | "public"; locked?: boolean } = {},
): Promise<Files> {
  const wiki = await memoryWiki(files);
  const { scope = "private", locked } = options;
  const body = `Description of ${wiki.tree.nodes.get(nodeId)!.title}.`;
  const summary = { body, model: "m", ...(locked ? { locked } : {}) };
  return applyChanges(files, await writeSummary(wiki.view, nodeId, scope, summary));
}

const BASE: Files = {
  ".notes/config.yml": CONFIG,
  "wiki/index.md": page({ id: "R", title: "Root" }),
  "wiki/sci/index.md": page({ id: "S", title: "Science" }),
  "wiki/sci/astro/index.md": page({ id: "A", title: "Astronomy" }),
  "wiki/sci/astro/moon/index.md": page(
    { id: "L", type: "flashcard", title: "Moon" },
    "## Knowledge\nThe **Moon**.",
  ),
  "wiki/sci/bio/index.md": page({ id: "B", type: "flashcard", title: "Biology" }),
};

describe("descriptions of the categories", async () => {
  // Bottom-up generation: astro, then science, then root.
  let files: Files = BASE;
  for (const id of ["A", "S", "R"]) files = await described(files, id);

  it("writes and reads back a description", () => {
    const doc = parseSummary(files["wiki/sci/_summary.md"]!);
    expect(doc).toMatchObject({ body: "Description of Science.", model: "m", locked: false });
    // It is made from the category and from its children.
    expect(Object.keys(doc.sources).sort()).toEqual(["A", "B", "S"]);
  });

  it("all descriptions are fresh after a bottom-up generation", async () => {
    const wiki = await memoryWiki(files);
    const states = await summaryStates(wiki.view, "private");
    expect(Object.fromEntries(states)).toMatchObject({
      R: "fresh",
      S: "fresh",
      A: "fresh",
      L: "none",
      B: "none",
    });
  });

  it("a change makes the parent's and ancestors' descriptions stale", async () => {
    const changed = {
      ...files,
      "wiki/sci/astro/moon/index.md": page(
        { id: "L", type: "flashcard", title: "Moon" },
        "Changed",
      ),
    };
    const wiki = await memoryWiki(changed);
    const states = await summaryStates(wiki.view, "private");
    expect(states.get("A")).toBe("stale");
    expect(states.get("S")).toBe("stale");
    expect(states.get("R")).toBe("stale");
    expect(regenerationOrder(wiki.tree, states).map((n) => n.id)).toEqual(["A", "S", "R"]);
  });

  it("a locked description is never offered and does not propagate its staleness", async () => {
    let lockedFiles = await described(files, "A", { locked: true });
    for (const id of ["S", "R"]) lockedFiles = await described(lockedFiles, id);
    const changed = {
      ...lockedFiles,
      "wiki/sci/astro/mars/index.md": page({ id: "M", type: "flashcard", title: "Mars" }),
    };
    const wiki = await memoryWiki(changed);
    const states = await summaryStates(wiki.view, "private");
    expect(states.get("A")).toBe("locked");
    expect(states.get("S")).toBe("fresh");
    expect(regenerationOrder(wiki.tree, states)).toEqual([]);
  });

  it("adding a child makes the description stale", async () => {
    const changed = {
      ...files,
      "wiki/sci/astro/mars/index.md": page({ id: "M", type: "flashcard", title: "Mars" }),
    };
    const wiki = await memoryWiki(changed);
    const states = await summaryStates(wiki.view, "private");
    expect(states.get("A")).toBe("stale");
  });

  it("reports missing descriptions, and the public scope only sees public children", async () => {
    const wiki = await memoryWiki({
      ...BASE,
      "wiki/index.md": page({ id: "R", title: "Root", visibility: "public" }),
      "wiki/sci/index.md": page({ id: "S", title: "Science", visibility: "public" }),
      "wiki/sci/astro/index.md": page({ id: "A", title: "Astronomy", visibility: "private" }),
    });
    const pub = await summaryStates(wiki.view, "public");
    expect(pub.get("R")).toBe("missing");
    expect(pub.get("S")).toBe("missing");
    expect(pub.get("A")).toBe("none");
    // A private child is not even named in the public description.
    const written = await described(wiki.source, "S", { scope: "public" });
    const { sources } = parseSummary(written["wiki/sci/_summary.public.md"]!);
    expect(Object.keys(sources).sort()).toEqual(["B", "S"]);
  });

  it("a private description involves private content as soon as a descendant is private", async () => {
    const wiki = await memoryWiki({
      ...BASE,
      "wiki/index.md": page({ id: "R", title: "Root", visibility: "public" }),
      "wiki/sci/index.md": page({ id: "S", title: "Science", visibility: "public" }),
      "wiki/sci/astro/index.md": page({ id: "A", title: "Astronomy", visibility: "public" }),
      "wiki/sci/astro/moon/index.md": page({
        id: "L",
        type: "flashcard",
        title: "Moon",
        visibility: "private",
      }),
      "wiki/sci/bio/index.md": page({
        id: "B",
        type: "flashcard",
        title: "Biology",
        visibility: "public",
      }),
    });
    const sci = wiki.tree.nodes.get("S")!;
    expect(summaryInvolvesPrivate(wiki.tree, sci, "private")).toBe(true);
    expect(summaryInvolvesPrivate(wiki.tree, sci, "public")).toBe(false);
    expect(summaryInvolvesPrivate(wiki.tree, wiki.tree.nodes.get("B")!, "private")).toBe(false);
  });
});
