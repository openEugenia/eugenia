import { describe, expect, it } from "vitest";
import {
  buildPublication,
  canBeImported,
  checkImports,
  importedRepos,
  importAdded,
  importPage,
  importSource,
  keepImport,
  updateImports,
  versionText,
} from "../src/index.ts";
import { applyChanges, CONFIG, memoryWiki, page, type Files, type MemoryWiki } from "./helpers.ts";

const ALICE = "https://github.com/alice/wiki-public";

/** A public wiki, as its owner publishes it. */
const THEIRS: Files = {
  ".notes/config.yml": CONFIG,
  "wiki/index.md": page({ id: "A-root", title: "Wiki of Alice", visibility: "public" }),
  "wiki/moon/index.md": page(
    { id: "moon", title: "The Moon", visibility: "public", order: 4 },
    "See [the Sun](../sun/index.md).",
  ),
  "wiki/moon/_summary.md": "---\ntype: summary\nmade_from:\n  moon: abc1234\n---\n\nAbout it.\n",
  "wiki/moon/_embedding.json": "{}",
  "wiki/moon/apogee/index.md": page(
    { id: "apogee", type: "knowledge", title: "Apogee", references: ["article"], order: 1 },
    "The **apogee** is the farthest point.",
  ),
  "wiki/moon/apogee/card/index.md": page(
    { id: "card", type: "flashcard", title: "Farthest point" },
    "## Question\nWhat is the farthest point?\n\n## Expected answer\nThe apogee.",
  ),
  "wiki/sun/index.md": page({ id: "sun", title: "The Sun", visibility: "public" }),
  "library/index.md": page({
    id: "A-lib",
    type: "library",
    title: "Library",
    visibility: "public",
  }),
  "library/article/index.md": page(
    { id: "article", type: "reference", title: "An article", kind: "article", category: "moon" },
    "Long text",
  ),
  "library/article/_index/index.md": "---\ntype: summary\n---\n\nWhat it says.\n",
  "library/article/_index/origins/index.md": page(
    { id: "origins", type: "section", title: "Origins", order: 1 },
    "It is old.",
  ),
  "library/book/index.md": page({
    id: "book",
    type: "reference",
    title: "A private book",
    visibility: "private",
  }),
};

const MINE: Files = {
  ".notes/config.yml": CONFIG,
  "wiki/index.md": page({ id: "root", title: "Mine", visibility: "public" }),
  "wiki/astronomy/index.md": page({ id: "astro", title: "Astronomy", visibility: "public" }),
  "library/index.md": page({ id: "lib", type: "library", title: "Library", visibility: "public" }),
};

const theirWiki = async (files = THEIRS) => {
  const wiki = await memoryWiki(files);
  return {
    wiki,
    source: importSource(ALICE, wiki.view),
    page: (id: string) => wiki.tree.nodes.get(id)!,
  };
};

/** My wiki, once the Moon of Alice is in my astronomy. */
async function withTheMoon(config = CONFIG): Promise<{ mine: MemoryWiki; files: Files }> {
  const mine = await memoryWiki({ ...MINE, ".notes/config.yml": config });
  const theirs = await theirWiki();
  const { changes } = await importPage(mine.view, theirs.source, theirs.page("moon"), {
    parentId: "astro",
  });
  const files = applyChanges(mine.source, changes);
  return { mine: await memoryWiki(files), files };
}

const open = (files: Files) => async () => (await theirWiki(files)).source;

const statuses = async (wiki: MemoryWiki, files: Files): Promise<Record<string, string>> =>
  Object.fromEntries(
    (await checkImports(wiki.view, open(files))).map((c) => [c.node.id, c.status]),
  );

describe("importing from another wiki", () => {
  it("copies a category, with its knowledge and the references it cites", async () => {
    const mine = await memoryWiki(MINE);
    const theirs = await theirWiki();
    const { changes, id, count, problems } = await importPage(
      mine.view,
      theirs.source,
      theirs.page("moon"),
      { parentId: "astro" },
    );
    expect([id, count, problems]).toEqual(["moon", 5, []]);
    expect(changes.map((c) => c.path).sort()).toEqual([
      "library/an-article/_index/index.md",
      "library/an-article/_index/origins/index.md",
      "library/an-article/index.md",
      "wiki/astronomy/the-moon/_summary.md",
      "wiki/astronomy/the-moon/apogee/card/index.md",
      "wiki/astronomy/the-moon/apogee/index.md",
      "wiki/astronomy/the-moon/index.md",
    ]);

    const wiki = await memoryWiki(applyChanges(MINE, changes));
    expect(wiki.tree.problems).toEqual([]);
    const { nodes } = wiki.tree;
    expect(nodes.get("moon")).toMatchObject({ parentId: "astro", title: "The Moon" });
    expect(nodes.get("apogee")!.refs).toEqual(["article"]);
    expect(nodes.get("card")!.parentId).toBe("apogee");
    // Its category came too.
    expect(nodes.get("article")!.filedIn).toBe("moon");
    expect(wiki.view.repository.get("moon")!.content).toBe("See the Sun.");
    expect(importedRepos(wiki.view)).toEqual([ALICE]);
  });

  it("is private, unless the new pages of the wiki are public", async () => {
    const { mine } = await withTheMoon();
    for (const id of ["moon", "apogee", "card", "article"])
      expect([id, mine.tree.nodes.get(id)!.isPublic]).toEqual([id, false]);
    const open = await withTheMoon(`${CONFIG}default_visibility: public\n`);
    for (const id of ["moon", "apogee", "card"])
      expect([id, open.mine.tree.nodes.get(id)!.isPublic]).toEqual([id, true]);
    const { files } = await buildPublication(open.mine.view);
    const moon = files.find((f) => f.path === "wiki/astronomy/the-moon/index.md")!;
    // Everyone can see where it comes from.
    expect(moon).toMatchObject({ content: expect.stringContaining(ALICE) });
  });

  it("files a reference in the category that is chosen", async () => {
    const mine = await memoryWiki(MINE);
    const theirs = await theirWiki();
    const add = async (id: string, parentId?: string) => {
      const { changes } = await importPage(mine.view, theirs.source, theirs.page(id), {
        ...(parentId ? { parentId } : {}),
      });
      return (await memoryWiki(applyChanges(MINE, changes))).tree.nodes.get(id)!;
    };
    expect(await add("article", "astro")).toMatchObject({ filedIn: "astro", space: "library" });
    expect((await add("article")).filedIn).toBe("root");
    // Only its record was public.
    expect(await add("book")).toMatchObject({ isPublic: false, title: "A private book" });
  });

  it("works in a library without a page of its own", async () => {
    const { "library/index.md": _, ...files } = MINE;
    const mine = await memoryWiki(files);
    const theirs = await theirWiki();
    const { changes } = await importPage(mine.view, theirs.source, theirs.page("article"));
    expect(changes.map((c) => c.path)).toContain("library/an-article/index.md");
  });

  it("only offers what can be imported, where it can be", async () => {
    const theirs = await theirWiki();
    const offered = [...theirs.wiki.tree.nodes.values()].filter(canBeImported).map((n) => n.id);
    expect(offered.sort()).toEqual(["A-root", "apogee", "article", "book", "moon", "sun"]);
    const { mine } = await withTheMoon();
    const { source, page } = theirs;
    expect(() => importPage(mine.view, source, page("card"))).toThrow(/cannot be imported/);
    expect(() => importPage(mine.view, source, page("sun"), { parentId: "apogee" })).toThrow(
      /only contains flashcards/,
    );
    const again = await importPage(mine.view, source, page("moon"));
    expect([again.count, again.changes]).toEqual([0, []]);
  });

  it("offers the changes of the source, and leaves the choice to the user", async () => {
    const { mine, files } = await withTheMoon();
    expect(await statuses(mine, THEIRS)).toEqual({
      apogee: "current",
      article: "current",
      card: "current",
      moon: "current",
    });
    const next = {
      ...THEIRS,
      "wiki/moon/apogee/index.md": THEIRS["wiki/moon/apogee/index.md"]!.replace(
        "farthest point",
        "point farthest from the Earth",
      ),
      "wiki/moon/phases/index.md": page({ id: "phases", title: "Phases" }),
    };
    const [moon] = (await checkImports(mine.view, open(next))).filter((c) => c.node.id === "moon");
    expect(moon!.added.map((n) => n.title)).toEqual(["Phases"]);
    expect(await statuses(mine, next)).toMatchObject({ apogee: "update", moon: "current" });

    const added = await importAdded(mine.view, moon!);
    expect(added.changes.map((c) => c.path)).toEqual(["wiki/astronomy/the-moon/phases/index.md"]);

    const check = async (wiki: MemoryWiki, id: string) =>
      (await checkImports(wiki.view, open(next))).find((c) => c.node.id === id)!;
    const update = await updateImports(mine.view, [await check(mine, "apogee")]);
    expect(update.changes.map((c) => c.path)).toEqual(["wiki/astronomy/the-moon/apogee/index.md"]);
    expect(versionText(update.file)).toBe(
      "---\ntitle: Apogee\nreferences: [article]\n---\n\nThe **apogee** is the point farthest from the Earth.\n",
    );
    const updated = await memoryWiki(applyChanges(files, update.changes));
    expect(await statuses(updated, next)).toMatchObject({ apogee: "current" });

    // Changed here too: both versions are shown, and the user may keep theirs.
    const path = "wiki/astronomy/the-moon/apogee/index.md";
    const own = { ...files, [path]: files[path]!.replace("farthest point", "far point") };
    const changed = await memoryWiki(own);
    expect(await statuses(changed, next)).toMatchObject({ apogee: "conflict" });
    const kept = applyChanges(own, await keepImport(changed.view, await check(changed, "apogee")));
    expect(kept[path]).toContain("far point");
    expect(await statuses(await memoryWiki(kept), next)).toMatchObject({ apogee: "current" });
  });

  it("does not take a reference filed elsewhere for a change", async () => {
    const { files } = await withTheMoon();
    const path = "library/an-article/index.md";
    const filed = { ...files, [path]: files[path]!.replace("category: moon", "category: astro") };
    const next = {
      ...THEIRS,
      "library/article/index.md": THEIRS["library/article/index.md"]!.replace("Long", "Longer"),
    };
    const mine = await memoryWiki(filed);
    expect(await statuses(mine, next)).toMatchObject({ article: "update" });
    const checks = await checkImports(mine.view, open(next));
    const { changes } = await updateImports(
      mine.view,
      checks.filter((c) => c.status === "update"),
    );
    const { tree } = await memoryWiki(applyChanges(filed, changes));
    expect(tree.nodes.get("article")!.filedIn).toBe("astro");
  });

  it("says that a source is gone, or that it cannot be read", async () => {
    const { mine } = await withTheMoon();
    const gone = await checkImports(mine.view, async () => undefined);
    expect(new Set(gone.map((c) => c.status))).toEqual(new Set(["gone"]));
    await expect(updateImports(mine.view, gone)).rejects.toThrow(/does not exist any more/);
    const unknown = await checkImports(mine.view, async () => {
      throw new Error("No network");
    });
    expect(new Set(unknown.map((c) => c.status))).toEqual(new Set(["unknown"]));
  });
});
