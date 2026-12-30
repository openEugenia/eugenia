import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  readSourceIndex,
  replayMastery,
  parseSummary,
  summaryStates,
  sourceIndexState,
  type SummaryScope,
} from "@openeugenia/core";
import { AIError, type AIProvider, type GenerateRequest, type JsonRequest } from "@openeugenia/ai";
import { embedCommand, type EmbedOptions } from "../src/commands/embed.ts";
import { indexCommand, type IndexOptions } from "../src/commands/index-sources.ts";
import { summarizeCommand } from "../src/commands/summarize.ts";
import { loadDiskWiki, listFiles } from "../src/fs-source.ts";
import { main } from "../src/main.ts";
import { CliError, type Logger } from "../src/output.ts";

const DEMO = join(import.meta.dirname, "..", "..", "..", "examples", "demo-wiki");

function logger(): { log: Logger; lines: string[] } {
  const lines: string[] = [];
  const push = (m: string): void => {
    lines.push(m);
  };
  return { lines, log: { info: push, warn: push, error: push } };
}

const temp = (prefix: string): Promise<string> => mkdtemp(join(tmpdir(), prefix));

async function demoCopy(): Promise<string> {
  const dir = await temp("eugenia-demo-");
  await cp(DEMO, dir, { recursive: true });
  return dir;
}

class ScriptedProvider implements AIProvider {
  readonly info = { kind: "ollama" as const, label: "Test", model: "test-model", local: true };
  readonly requests: GenerateRequest[] = [];
  async complete(request: GenerateRequest): Promise<string> {
    this.requests.push(request);
    return `Generated description #${this.requests.length}.`;
  }
  async *stream(): AsyncGenerator<string> {
    yield "";
  }
  async json<T>(_request: JsonRequest<T>): Promise<T> {
    throw new Error("not used");
  }
  async countTokens(): Promise<number> {
    return 0;
  }
}

describe("eugenia init", () => {
  it("creates a valid wiki with the default categories and the workflow", async () => {
    const dir = await temp("eugenia-init-");
    const { log } = logger();
    expect(
      await main(["init", dir, "--title", "Test", "--public-repo", "alice/wiki-public"], log),
    ).toBe(0);
    const files = await listFiles(dir);
    expect(files).toContain(".notes/config.yml");
    expect(files).toContain(".github/workflows/eugenia-publish.yml");
    expect(files).toContain("wiki/religion-and-beliefs/index.md");
    expect(files.filter((f) => f.endsWith("index.md")).length).toBe(17);
    expect(await main(["validate", dir], log)).toBe(0);
    await expect(main(["init", dir], log)).rejects.toBeInstanceOf(CliError);
  });

  it("can create a wiki without categories", async () => {
    const dir = await temp("eugenia-init-");
    expect(await main(["init", dir, "--no-categories"], logger().log)).toBe(0);
    expect((await listFiles(dir)).filter((f) => f.endsWith("index.md"))).toEqual([
      "library/index.md",
      "wiki/index.md",
    ]);
  });
});

/** The reviewed flashcards: how many times, and their mastery on 2026-12-01. */
const REVIEWED = [
  ["01M6BC89W0J04TZ0V9ZXT186H6", 1, "0.315855"],
  ["01M6BFP5G0AG007JPRV097SDAH", 1, "0.665855"],
];

describe("eugenia migrate", () => {
  /** The demo wiki as the version before MooD wrote it. */
  const OLD = join(import.meta.dirname, "fixtures", "format-2");
  const git = (dir: string, ...args: string[]): string =>
    execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.org", ...args], {
      cwd: dir,
      encoding: "utf8",
    });
  const oldCopy = async (): Promise<string> => {
    const dir = await temp("eugenia-old-");
    await cp(OLD, dir, { recursive: true });
    return dir;
  };

  it("converts a wiki that git can give back, without losing anything", async () => {
    const dir = await oldCopy();
    await expect(main(["validate", dir], logger().log)).rejects.toThrow(/eugenia migrate/);
    await expect(main(["migrate", dir], logger().log)).rejects.toThrow(/not in a git repository/);
    git(dir, "init", "-q");
    await expect(main(["migrate", dir], logger().log)).rejects.toThrow(/not committed/);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "--no-gpg-sign", "-m", "Before");
    const dry = logger();
    expect(await main(["migrate", dir, "--dry-run"], dry.log)).toBe(0);
    expect(git(dir, "status", "--porcelain")).toBe("");
    expect(dry.lines.join("\n")).toContain("write  wiki/religion-and-beliefs/lilith/index.md");

    expect(await main(["migrate", dir], logger().log)).toBe(0);
    const { log, lines } = logger();
    expect(await main(["validate", dir], log)).toBe(0);
    expect(lines).toEqual([
      "6 knowledge item(s), 1 of which need a reference, 7 flashcard(s), 6 category(ies), 4 reference(s), 4 discussion(s); 16 public page(s).",
      "No problem found.",
    ]);
    // It is the demo wiki, which was converted the same way.
    const files = await listFiles(dir);
    expect(files.filter((f) => f !== "README.md")).toEqual(
      (await listFiles(DEMO)).filter((f) => f !== "README.md"),
    );

    const again = logger();
    expect(await main(["migrate", dir], again.log)).toBe(0);
    expect(again.lines.join()).toContain("Nothing to convert");
  });

  it("keeps what was computed: reviews, descriptions and indexes", async () => {
    const dir = await oldCopy();
    expect(await main(["migrate", dir, "--force"], logger().log)).toBe(0);
    const wiki = await loadDiskWiki(dir);
    const day = Math.floor(Date.parse("2026-12-01T00:00:00Z") / 86_400_000);
    const cards = [...wiki.tree.nodes.values()]
      .filter((n) => n.type === "flashcard")
      .map(({ id, created }) => ({ id, ...(created ? { created } : {}) }));
    const mastery = replayMastery(cards, wiki.quizEvents, wiki.config.mastery, day);
    const reviewed = [...mastery].filter(([, state]) => state.evaluations > 0);
    // Computed by the version before the conversion, from the same wiki.
    expect(
      reviewed.map(([id, state]) => [id, state.evaluations, state.mastery.toFixed(6)]).sort(),
    ).toEqual(REVIEWED);
    for (const scope of ["private", "public"] as SummaryScope[]) {
      const states = [...(await summaryStates(wiki, scope)).values()];
      expect(states.filter((s) => s === "stale" || s === "missing")).toEqual([]);
    }
    const sources = [...wiki.tree.nodes.values()].filter((n) => n.type === "reference");
    for (const source of sources)
      expect((await sourceIndexState(wiki, source)).status).toBe("current");
  });
});

describe("eugenia validate", () => {
  it("validates the demo wiki", async () => {
    const { log, lines } = logger();
    expect(await main(["validate", DEMO], log)).toBe(0);
    expect(lines.join("\n")).toContain(
      "6 knowledge item(s), 1 of which need a reference, 7 flashcard(s), 6 category(ies), 4 reference(s), 4 discussion(s); 16 public page(s).",
    );
    expect(lines.join("\n")).toContain("No problem found.");
  });

  it("fails on a rule 3 violation, in JSON", async () => {
    const dir = await demoCopy();
    const cogito = join(dir, "wiki/philosophy-and-thought/cogito/index.md");
    await writeFile(
      cogito,
      (await readFile(cogito, "utf8")).replace("visibility: private", "visibility: public"),
    );
    const { log, lines } = logger();
    expect(await main(["validate", dir, "--json"], log)).toBe(1);
    const result = JSON.parse(lines.join("\n")) as { ok: boolean; problems: { code: string }[] };
    expect(result.ok).toBe(false);
    expect(result.problems.map((p) => p.code)).toContain("public-under-private");
  });

  it("refuses an unknown command", async () => {
    await expect(main(["oops"], logger().log)).rejects.toThrow(/Unknown command/);
  });
});

describe("eugenia publish", () => {
  it("builds the public part without private content", async () => {
    const out = join(await temp("eugenia-out-"), "public");
    const { log, lines } = logger();
    expect(await main(["publish", DEMO, "--out", out], log)).toBe(0);
    expect(lines.join("\n")).toContain("1 private reference(s) as bibliographic records only");
    const files = await listFiles(out);
    expect(files).toContain("wiki/religion-and-beliefs/lilith/index.md");
    expect(files).toContain(".notes/index.json");
    expect(files.some((f) => f.includes("philosophy"))).toBe(false);
    expect(files.some((f) => f.includes("exoplanet"))).toBe(false);
    expect(files).toContain("library/discourse-on-the-method/index.md");
    expect(files.some((f) => f.startsWith("discussions/"))).toBe(false);
    expect(files.some((f) => f.endsWith("_summary.public.md"))).toBe(false);
    const root = await readFile(join(out, "wiki/_summary.md"), "utf8");
    expect(root).toBe(await readFile(join(DEMO, "wiki/_summary.public.md"), "utf8"));
    const all = (await Promise.all(files.map((f) => readFile(join(out, f), "utf8")))).join("\n");
    expect(all).not.toContain("51 Pegasi");
    expect(all).not.toContain("I think, therefore I am");
    // The private article: its bibliographic record only, without content or personal file.
    expect(files).toContain("library/article-on-lilith/index.md");
    expect(files).not.toContain("library/article-on-lilith/article.pdf");
    const record = await readFile(join(out, "library/article-on-lilith/index.md"), "utf8");
    expect(record).toContain("title: Article on Lilith");
    expect(record).toContain("Jane Doe");
    expect(record).toContain("url: https://example.org/lilith");
    expect(record).not.toContain("stands for a deity");
    expect(record).not.toContain("article.pdf");
    // The public knowledge still cites it.
    const lilith = await readFile(join(out, "wiki/religion-and-beliefs/lilith/index.md"), "utf8");
    expect(lilith).toContain("references: [01M6BK4140P9T3R69AH4Y8K1PA, ");
  });

  it("pushes a single commit and rewrites the history of the public repository", async () => {
    const bare = await temp("eugenia-bare-");
    execFileSync("git", ["init", "--bare", "-q", bare]);
    for (let i = 0; i < 2; i++) {
      expect(await main(["publish", DEMO, "--remote", bare], logger().log)).toBe(0);
    }
    const log = execFileSync("git", ["--git-dir", bare, "log", "--format=%s", "main"], {
      encoding: "utf8",
    })
      .trim()
      .split("\n");
    expect(log).toHaveLength(1);
    expect(log[0]).toMatch(/^Wiki publication — \d{4}-\d{2}-\d{2}$/);
    const tree = execFileSync("git", ["--git-dir", bare, "ls-tree", "-r", "--name-only", "main"], {
      encoding: "utf8",
    });
    expect(tree).toContain("wiki/science/astronomy/black-moon/index.md");
    expect(tree).not.toContain("cogito");
  });

  it("refuses to publish a public description generated from a private node", async () => {
    const dir = await demoCopy();
    const path = join(dir, "wiki/religion-and-beliefs/_summary.public.md");
    const text = await readFile(path, "utf8");
    await writeFile(
      path,
      text.replace("made_from:\n", "made_from:\n  01M6BK4140P9T3R69AH4Y8K1PA: 1234abc\n"),
    );
    const out = join(await temp("eugenia-out-"), "public");
    const { log, lines } = logger();
    expect(await main(["publish", dir, "--out", out], log)).toBe(1);
    expect(lines.join("\n")).toContain("made from “Article on Lilith”, which is private");
    expect(await readdir(out).catch(() => [])).toEqual([]);
  });

  it("requires a target", async () => {
    await expect(main(["publish", DEMO], logger().log)).rejects.toThrow(/--target/);
  });
});

describe("eugenia summarize", () => {
  it("regenerates stale descriptions, from the deepest to the root", async () => {
    const dir = await demoCopy();
    const apogee = join(dir, "wiki/science/astronomy/apogee/index.md");
    await writeFile(
      apogee,
      (await readFile(apogee, "utf8")).replace("farthest from it", "most distant from it"),
    );
    const provider = new ScriptedProvider();
    const { log } = logger();
    expect(
      await summarizeCommand(
        {
          dir,
          scope: "both",
          force: false,
          dryRun: false,
          localOnlyPrivate: false,
          providerInstance: provider,
        },
        log,
      ),
    ).toBe(0);

    const written = await Promise.all(
      [
        "wiki/science/astronomy/_summary.md",
        "wiki/science/_summary.md",
        "wiki/_summary.md",
        "wiki/science/astronomy/_summary.public.md",
      ].map(async (p) => parseSummary(await readFile(join(dir, p), "utf8"))),
    );
    expect(
      written.every((d) => d.body.startsWith("Generated description") && d.model === "test-model"),
    ).toBe(true);
    expect(
      parseSummary(await readFile(join(dir, "wiki/religion-and-beliefs/_summary.md"), "utf8")).body,
    ).toContain("Lilith");
    expect(provider.requests).toHaveLength(6);
    expect(provider.requests[0]!.messages[0]!.content).toContain("Title: Astronomy");

    const wiki = await loadDiskWiki(dir);
    for (const scope of ["private", "public"] as SummaryScope[]) {
      const states = await summaryStates(wiki, scope);
      expect([...states.values()].filter((s) => s === "stale" || s === "missing")).toEqual([]);
    }
  });

  it("does not send private content to a remote provider with --local-only-private", async () => {
    const dir = await demoCopy();
    const provider = new ScriptedProvider();
    (provider.info as { local: boolean }).local = false;
    const { log, lines } = logger();
    await summarizeCommand(
      {
        dir,
        scope: "private",
        force: true,
        dryRun: true,
        localOnlyPrivate: true,
        providerInstance: provider,
      },
      log,
    );
    expect(lines.join("\n")).toContain("private content and remote provider");
    // Only fully public branches (Religion and beliefs) are sent.
    const sent = provider.requests.map((r) => r.messages[0]!.content).join("\n");
    expect(provider.requests.length).toBe(1);
    expect(sent).toContain("Title: Religion and beliefs");
    expect(sent).not.toContain("Pegasi");
  });
});

describe("eugenia embed", () => {
  class EmbeddingProvider extends ScriptedProvider {
    readonly batches: string[][] = [];
    async embed(texts: string[]): Promise<number[][]> {
      this.batches.push(texts);
      return texts.map((t) => [t.length, 1, 0]);
    }
  }
  const run = (dir: string, provider: AIProvider, extra: Partial<EmbedOptions> = {}) =>
    embedCommand(
      {
        dir,
        force: false,
        dryRun: false,
        localOnlyPrivate: false,
        providerInstance: provider,
        ...extra,
      },
      logger().log,
    );

  it("writes one _embedding.json per page, then only recomputes changed pages", async () => {
    const dir = await demoCopy();
    const provider = new EmbeddingProvider();
    expect(await run(dir, provider)).toBe(0);
    // Categories, knowledge and references; not flashcards (they repeat their knowledge item).
    const { tree } = await loadDiskWiki(dir);
    const pages = [...tree.nodes.values()].filter((n) => !n.virtual && n.type !== "flashcard");
    expect(pages.filter((n) => !n.embedding)).toEqual([]);
    const lilith = await readFile(
      join(dir, "wiki/religion-and-beliefs/lilith/_embedding.json"),
      "utf8",
    );
    expect(JSON.parse(lilith)).toMatchObject({ model: "test-model" });
    expect(provider.batches.flat().find((t) => t.startsWith("Lilith\n"))).toContain("female demon");

    expect(await run(dir, provider)).toBe(0);
    expect(provider.batches).toHaveLength(1);

    const apogee = join(dir, "wiki/science/astronomy/apogee/index.md");
    await writeFile(
      apogee,
      (await readFile(apogee, "utf8")).replace("farthest from it", "most distant from it"),
    );
    await run(dir, provider);
    expect(provider.batches).toHaveLength(2);
    expect(provider.batches[1]).toHaveLength(1);
    expect(provider.batches[1]![0]).toContain("most distant from it");

    // Embeddings are never published.
    const out = await temp("eugenia-public-");
    expect(await main(["publish", dir, "--out", out], logger().log)).toBe(0);
    const published = await listFiles(out);
    expect(published).toContain("wiki/religion-and-beliefs/lilith/index.md");
    expect(published.filter((p) => p.includes("_embedding"))).toEqual([]);
  });

  it("only sends public pages to a remote provider with --local-only-private", async () => {
    const dir = await demoCopy();
    const provider = new EmbeddingProvider();
    (provider.info as { local: boolean }).local = false;
    await run(dir, provider, { localOnlyPrivate: true });
    const wiki = await loadDiskWiki(dir);
    const nodes = [...wiki.tree.nodes.values()].filter((n) => !n.virtual && n.type !== "flashcard");
    expect(nodes.filter((n) => n.embedding).every((n) => n.isPublic)).toBe(true);
    expect(nodes.filter((n) => n.isPublic).every((n) => n.embedding)).toBe(true);
  });
});

describe("eugenia index", () => {
  /** Describes each reference as a two-section tree, named after the title of the request. */
  class IndexingProvider extends ScriptedProvider {
    readonly titles: string[] = [];
    override async json<T>(request: JsonRequest<T>): Promise<T> {
      this.requests.push(request);
      if (request.name === "categorization") {
        // Every proposed knowledge item goes to "Religion and beliefs".
        const items = [...request.messages[0]!.content.matchAll(/^(\d+)\. /gm)];
        return {
          new_categories: [],
          assignments: items.map((m) => ({
            item: Number(m[1]),
            category: "01M6B8TE80FWZWZ9A13320JP2Z",
          })),
        } as T;
      }
      const { content } = request.messages[0]!;
      const title = /<title>(.*)<\/title>/.exec(content)?.[1] ?? "?";
      if (request.name === "knowledge") {
        // Drawn from the second section shown: "First idea".
        const sentence = /^### 2\. First idea\n[^\n]*\n(.*)$/m.exec(content)![1]!;
        return {
          knowledge: [
            {
              section: 2,
              title: "First fact",
              statement: `**${title}**: ${sentence}`,
              question: "Which reference states the first fact?",
              answer: title,
            },
          ],
        } as T;
      }
      this.titles.push(title);
      // Drawn from the text of the reference: the index only keeps what the reference says.
      const body = /<source>\n[^\n]*\n(?:[A-Z][a-z]+: [^\n]*\n)*\n([\s\S]*?)\n<\/source>/.exec(
        content,
      )?.[1];
      const description = (body ?? title)
        .replace(/[>*]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .split(/(?<=\.)\s/)[0]!;
      const children = ["First idea", "Second idea"].map((idea) => ({
        title: idea,
        description,
        children: [],
      }));
      return { value: { title, description, children } } as T;
    }
    async embed(texts: string[]): Promise<number[][]> {
      return texts.map((t) => [t.length, 1, 0]);
    }
  }
  /** Copy of the demo wiki without its indexes. */
  const unindexed = async (): Promise<string> => {
    const dir = await demoCopy();
    for (const file of await listFiles(dir)) {
      if (file.includes("/_index/")) await rm(join(dir, file));
    }
    return dir;
  };
  const run = (dir: string, provider: AIProvider, extra: Partial<IndexOptions> = {}) =>
    indexCommand(
      {
        dir,
        force: false,
        dryRun: false,
        localOnlyPrivate: false,
        providerInstance: provider,
        ...extra,
      },
      logger().log,
    );

  it("indexes each reference once, then only the changed ones", async () => {
    // The indexes of the demo wiki are current.
    const demo = new IndexingProvider();
    expect(await run(await demoCopy(), demo)).toBe(0);
    expect(demo.titles).toEqual([]);

    const dir = await unindexed();
    const provider = new IndexingProvider();
    expect(await run(dir, provider)).toBe(0);
    expect(provider.titles.sort()).toEqual([
      "Article on Lilith",
      "Discourse on the Method",
      "Wikipedia: Black Moon Lilith",
      "Wikipedia: Lilith",
    ]);
    // One node per section, and the knowledge it proposes.
    expect(
      (await listFiles(dir)).filter((f) => f.startsWith("library/wikipedia-lilith/_index/")),
    ).toEqual([
      "library/wikipedia-lilith/_index/first-idea/_knowledge.md",
      "library/wikipedia-lilith/_index/first-idea/index.md",
      "library/wikipedia-lilith/_index/index.md",
      "library/wikipedia-lilith/_index/second-idea/index.md",
    ]);
    const wiki = await loadDiskWiki(dir);
    const tree = readSourceIndex(wiki, wiki.tree.nodes.get("01M6DKS4209DK53G50GBPV3WD6")!);
    expect(tree).toMatchObject({ model: "test-model", root: { name: "Wikipedia: Lilith" } });
    expect(tree!.root.children).toHaveLength(2);
    expect(tree!.root.children[0]!.knowledge[0]!.statement).toBe(
      "**Wikipedia: Lilith**: Article of the collaborative encyclopedia on the figure of Lilith, from Mesopotamian mythology to medieval Jewish traditions.",
    );
    // The model receives the record and the content of the reference.
    const request = provider.requests.find((r) =>
      r.messages[0]!.content.includes("Wikipedia: Lilith"),
    )!;
    expect(request.messages[0]!.content).not.toContain("https://en.wikipedia.org");
    expect(request.messages[0]!.content).toContain("from Mesopotamian mythology");

    expect(await run(dir, provider)).toBe(0);
    expect(provider.titles).toHaveLength(4);
    const source = join(dir, "library/wikipedia-lilith/index.md");
    await writeFile(source, `${await readFile(source, "utf8")}\nA new paragraph.\n`);
    await run(dir, provider);
    expect(provider.titles.slice(4)).toEqual(["Wikipedia: Lilith"]);
    expect(await main(["validate", dir], logger().log)).toBe(0);
  });

  it("keeps an index without the knowledge to extract, if only that request fails", async () => {
    class Failing extends IndexingProvider {
      override async json<T>(request: JsonRequest<T>): Promise<T> {
        if (request.name === "knowledge") throw new AIError("rate_limit", "Too many requests.");
        return super.json(request);
      }
    }
    const dir = await unindexed();
    const { log, lines } = logger();
    const options = { dir, force: false, dryRun: false, localOnlyPrivate: false };
    const node = "library/wikipedia-lilith";
    const providerInstance = new Failing();
    expect(await indexCommand({ ...options, node, providerInstance }, log)).toBe(0);
    expect(lines.join("\n")).toContain("missing or incomplete: Too many requests.");
    expect(lines.join("\n")).toContain("(3 nodes, 0 knowledge item(s) to extract)");
    expect(await main(["validate", dir], logger().log)).toBe(0);
  });

  it("indexes the references filed in a category, and keeps private ones local", async () => {
    const dir = await unindexed();
    const provider = new IndexingProvider();
    await run(dir, provider, { node: "wiki/religion-and-beliefs" });
    expect(provider.titles.sort()).toEqual(["Article on Lilith", "Wikipedia: Lilith"]);

    const remote = new IndexingProvider();
    (remote.info as { local: boolean }).local = false;
    await run(dir, remote, { localOnlyPrivate: true, force: true });
    // "Article on Lilith" is private: it is not sent to a remote provider.
    expect(remote.titles).not.toContain("Article on Lilith");
    expect(remote.titles).toContain("Wikipedia: Lilith");
  });

  it("adds the proposed knowledge to the wiki with --extract, without duplicates", async () => {
    const dir = await unindexed();
    const provider = new IndexingProvider();
    const { log, lines } = logger();
    const options = {
      dir,
      dryRun: false,
      localOnlyPrivate: false,
      providerInstance: provider,
      node: "wiki/religion-and-beliefs",
      extract: true,
    };
    expect(await indexCommand({ ...options, force: false }, log)).toBe(0);
    expect(lines.join("\n")).toContain("2 index(es) written, 2 knowledge item(s) added.");
    const wiki = await loadDiskWiki(dir);
    const added = [...wiki.tree.nodes.values()].filter(
      (n) => n.type === "knowledge" && n.title === "First fact",
    );
    expect(added.map((n) => n.extractedFrom).sort()).toEqual([
      "01M6BK4140P9T3R69AH4Y8K1PA",
      "01M6DKS4209DK53G50GBPV3WD6",
    ]);
    expect(added.every((n) => n.path.startsWith("wiki/religion-and-beliefs/"))).toBe(true);
    expect(added.every((n) => n.childIds.length === 1 && n.refs.length === 1)).toBe(true);
    expect(await main(["validate", dir], logger().log)).toBe(0);

    // Indexed again: the knowledge already in the wiki is not added twice.
    const again = logger();
    expect(await indexCommand({ ...options, force: true }, again.log)).toBe(0);
    expect(again.lines.join("\n")).toContain("2 index(es) written, 0 knowledge item(s) added.");
  });

  it("embeds the sections of the indexes and publishes the indexes of public references only", async () => {
    const dir = await unindexed();
    const provider = new IndexingProvider();
    await run(dir, provider);
    expect(
      await embedCommand(
        { dir, force: false, dryRun: false, localOnlyPrivate: false, providerInstance: provider },
        logger().log,
      ),
    ).toBe(0);
    const embedded = (await listFiles(dir)).filter((f) => f.endsWith("/_embedding.json"));
    expect(embedded.filter((f) => f.startsWith("library/wikipedia-lilith/_index/"))).toEqual([
      "library/wikipedia-lilith/_index/first-idea/_embedding.json",
      "library/wikipedia-lilith/_index/second-idea/_embedding.json",
    ]);
    // The discussions and their messages are embedded too, except the quiz.
    const discussed = embedded.filter((f) => f.startsWith("discussions/"));
    expect(new Set(discussed.map((f) => f.split("/")[1])).size).toBe(3);
    expect(discussed.some((f) => f.includes("quiz"))).toBe(false);

    const out = await temp("eugenia-public-");
    expect(await main(["publish", dir, "--out", out], logger().log)).toBe(0);
    const published = await listFiles(out);
    expect(published).toContain("library/wikipedia-lilith/_index/index.md");
    expect(published).toContain("library/wikipedia-lilith/_index/first-idea/index.md");
    expect(published).not.toContain("library/article-on-lilith/_index/index.md");
    expect(published.filter((p) => /_embedding|_knowledge/.test(p))).toEqual([]);
    // A public reference is published with its category only if the category is public.
    const descartes = await readFile(join(out, "library/discourse-on-the-method/index.md"), "utf8");
    expect(descartes).not.toContain("category:");
    const lilith = await readFile(join(out, "library/wikipedia-lilith/index.md"), "utf8");
    expect(lilith).toContain("category: 01M6B8TE80FWZWZ9A13320JP2Z");
  });
});
