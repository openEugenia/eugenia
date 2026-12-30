import { describe, expect, it } from "vitest";
import {
  buildHierarchy,
  gitBlobSha,
  loadWiki,
  sourceIndexChanges,
  type KnowledgeNode,
} from "@openeugenia/core";
import {
  AIError,
  discussionRequest,
  categoryOptions,
  indexExtractionPlan,
  indexSource,
  citedIds,
  streamAnswer,
  wikiReader,
  type GenerateRequest,
  type IndexProgress,
  type JsonRequest,
} from "../src/index.ts";
import { FakeProvider } from "./fake.ts";

const leaf = (name: string, description = `About ${name}.`): KnowledgeNode => ({
  name,
  description,
  knowledge: [],
  children: [],
});

describe("indexing a reference", () => {
  const outline = (title: string, description: string, children: unknown[] = []): unknown => ({
    title,
    description,
    children,
  });
  const item = (section: number, title: string, statement: string): unknown => ({
    section,
    title,
    statement,
    question: "Question?",
    answer: "",
  });
  const text =
    "# Lilith\n\nLilith is a demon. She comes from Mesopotamia.\n\nThe Black Moon is an apogee.";
  const tree = outline("Lilith", "Lilith is a demon.", [
    outline("Origins", "She comes from Mesopotamia."),
    outline("Black Moon", "The Black Moon is an apogee."),
  ]);

  it("makes the tree, then asks for the knowledge to extract in another request", async () => {
    const provider = new FakeProvider({
      json: [
        { value: tree },
        {
          knowledge: [
            item(2, "Origin", "**Lilith** comes from Mesopotamia."),
            // Said twice, not in the reference, or for a section that does not exist.
            item(3, "Same origin", "Lilith comes from **Mesopotamia**."),
            item(1, "Kabbalah", "In Kabbalah, she represents the feminine principle."),
            item(9, "Demon", "**Lilith** is a demon."),
          ],
        },
      ],
    });
    const progress: IndexProgress[] = [];
    const { root, failure } = await indexSource(
      { provider, variables: { wiki_title: "My wiki" } },
      { title: "Lilith", text },
      { onProgress: (p) => progress.push(p) },
    );
    expect(failure).toBeUndefined();
    expect(root).toMatchObject({ name: "Lilith", description: "Lilith is a demon." });
    expect(root.knowledge).toEqual([]);
    expect(root.children.map((c) => [c.name, c.knowledge!.map((k) => k.title)])).toEqual([
      ["Origins", ["Origin"]],
      ["Black Moon", []],
    ]);
    expect(root.children[0]!.knowledge![0]).not.toHaveProperty("section");

    const [first, second] = provider.calls as JsonRequest<unknown>[];
    expect(provider.calls).toHaveLength(2);
    expect(first!.messages[0]!.content).toContain(`<source>\n${text}\n</source>`);
    expect(first).toMatchObject({ effort: "high", stream: true });
    // The second one reads what the first one wrote, not the whole reference.
    expect(second!.system).toContain('("My wiki")');
    expect(second!.messages[0]!.content).toBe(
      "<title>Lilith</title>\n<sections>\n### 1. Lilith\nLilith is a demon.\n\n### 2. Origins\nIn: Lilith\nShe comes from Mesopotamia.\n\n### 3. Black Moon\nIn: Lilith\nThe Black Moon is an apogee.\n</sections>",
    );
    expect(progress.at(-1)).toEqual({ done: 1, total: 1, step: "proposing" });
  });

  it("studies the sections of a long reference in several requests", async () => {
    const provider = new FakeProvider({
      json: [
        { value: tree },
        { knowledge: [item(1, "Demon", "**Lilith** is a demon."), item(3, "Early", "An apogee.")] },
        { knowledge: [item(2, "Origin", "**Lilith** comes from Mesopotamia.")] },
        { knowledge: [] },
      ],
    });
    const { root } = await indexSource({ provider }, { title: "Lilith", text }, { batchSize: 40 });
    const requests = provider.calls.slice(1).map((c) => c.messages[0]!.content);
    expect(requests).toHaveLength(3);
    expect(requests[0]).toContain("<part>1 of 3</part>");
    expect(requests[0]).not.toContain("<proposed>");
    expect(requests[2]).toContain("<proposed>\n- Demon\n- Origin\n</proposed>");
    // Each request only proposes for its own sections.
    expect(root.knowledge!.map((k) => k.title)).toEqual(["Demon"]);
    expect(root.children.map((c) => c.knowledge!.length)).toEqual([1, 0]);
  });

  it("splits a request whose answer is cut off", async () => {
    const provider = new FakeProvider({ json: [{ value: tree }] });
    const answer = provider.json.bind(provider);
    const sizes: number[] = [];
    provider.json = async <T>(request: JsonRequest<T>): Promise<T> => {
      if (request.name !== "knowledge") return answer(request);
      const size = request.messages[0]!.content.match(/^### /gm)!.length;
      sizes.push(size);
      if (size > 1) throw new AIError("invalid_output", "cut off");
      return { knowledge: [] } as T;
    };
    const { failure } = await indexSource({ provider }, { title: "Lilith", text });
    expect(failure).toBeUndefined();
    expect(sizes).toEqual([3, 2, 1, 1, 1]);
  });

  it("keeps the tree when the second request fails, but not when it is stopped", async () => {
    const failing = (error: Error): FakeProvider => {
      const provider = new FakeProvider({ json: [{ value: tree }] });
      const answer = provider.json.bind(provider);
      provider.json = async <T>(request: JsonRequest<T>): Promise<T> => {
        if (request.name === "knowledge") throw error;
        return answer(request);
      };
      return provider;
    };
    const input = { title: "Lilith", text };
    const provider = failing(new AIError("rate_limit", "Too many requests."));
    const { root, failure } = await indexSource({ provider }, input);
    expect(root.children).toHaveLength(2);
    expect(failure).toMatchObject({ message: "Too many requests." });
    const stopped = failing(new DOMException("Stopped", "AbortError"));
    await expect(indexSource({ provider: stopped }, input)).rejects.toThrow("Stopped");
  });
});

describe("search in the common hierarchy", async () => {
  const source: Record<string, string> = {
    ".notes/config.yml": "format: 3\ntitle: Test\nroot: wiki/\n",
    "wiki/index.md": "---\nid: R\ntype: category\ntitle: Root\nvisibility: public\n---\n",
    "wiki/religion/index.md":
      "---\nid: REL\ntype: category\ntitle: Religion\nvisibility: public\n---\n",
    "wiki/religion/lilith/index.md":
      "---\nid: K\ntype: knowledge\ntitle: Lilith\nvisibility: public\n---\n\n**Lilith** is a demon.\n",
    "library/article/index.md":
      "---\nid: SRC\ntype: reference\ntitle: Article on Lilith\ncategory: REL\nvisibility: public\n---\n\nFull text.\n",
    "library/secret/index.md":
      "---\nid: SEC\ntype: reference\ntitle: Secret\ncategory: REL\n---\n\nHidden.\n",
    "discussions/2026-01-01-1000-chat/index.md":
      "---\nid: D\ntype: discussion\ntitle: Chat\nabout: K\n---\n",
    "discussions/2026-01-01-1000-chat/1/index.md":
      "---\nid: D1\ntype: message\nauthor: user\n---\n\nIs Lilith a demon?\n",
    "discussions/2026-01-01-1100-quiz/index.md":
      "---\nid: Q\ntype: quiz\ntitle: Quiz\nabout: REL\n---\n",
  };
  // The index of the article, written like the app does: one node per section.
  const before = await Promise.all(
    Object.entries(source).map(async ([path, text]) => ({ path, sha: await gitBlobSha(text) })),
  );
  const unindexed = await loadWiki({ files: before, readText: async (p) => source[p]! });
  const index = await sourceIndexChanges(unindexed, unindexed.tree.nodes.get("SRC")!, {
    model: "m",
    text: "Full text.",
    root: {
      name: "Article on Lilith",
      description: "From Mesopotamia to astrology.",
      knowledge: [],
      children: [
        {
          name: "Origins",
          description: "Lilith comes from Mesopotamia.",
          knowledge: [
            {
              title: "Mesopotamian origin",
              statement: "**Lilith** comes from Mesopotamia.",
              question: "Where does Lilith come from?",
              answer: "Mesopotamia",
            },
          ],
          children: [leaf("Lilitu", "Wind demons.")],
        },
        leaf("Black Moon", "The apogee of the Moon."),
      ],
    },
  });
  for (const change of index) if (change.op === "write") source[change.path] = change.content;
  const files = await Promise.all(
    Object.entries(source).map(async ([path, text]) => ({ path, sha: await gitBlobSha(text) })),
  );
  const readText = async (path: string): Promise<string> => source[path]!;
  const wiki = await loadWiki({ files, readText });
  const view = wiki;
  /** Identifiers of the sections, by their place in the index. */
  const S = Object.fromEntries([...wiki.tree.sections].map(([id, { key }]) => [key, id]));
  const hierarchy = buildHierarchy(
    wiki.tree,
    [...wiki.discussions].map(([path, meta]) => ({ path, meta })),
  );

  /** Answers like a model that reads the lists of MooD: titles to keep, titles to open. */
  const readingTree = (keep: string[], open: string[], text: string[] = []): FakeProvider => {
    const provider = new FakeProvider({ text });
    provider.json = async <T>(request: JsonRequest<T>): Promise<T> => {
      provider.calls.push(request);
      const lines = [...request.messages[0]!.content.matchAll(/^(\d+)\. (.+?) \((.*?)\):?/gm)];
      const numbers = (titles: string[], mark = ""): number[] =>
        lines
          .filter((l) => titles.includes(l[2]!) && l[3]!.includes(mark))
          .map((l) => Number(l[1]));
      const kept = numbers(keep).map((number) => ({ number, relevance: "answers" }));
      return { value: { keep: kept, open: numbers(open, "can be opened") } } as T;
    };
    return provider;
  };
  const shown = (provider: FakeProvider): string[] =>
    provider.calls.map((c) => /<nodes>\n([\s\S]*)\n<\/nodes>/.exec(c.messages[0]!.content)![1]!);

  it("goes from categories to references, the sections of their index and discussions", async () => {
    const reader = wikiReader(wiki, "private", hierarchy);
    const provider = readingTree(["Lilitu", "Chat"], ["Religion", "Article on Lilith", "Origins"]);
    const steps: string[] = [];
    const found = await reader.search({ provider }, "Lilith?", "R", {
      kinds: ["tree"],
      onStep: ({ kind, elements }) => steps.push(`${kind}: ${elements.map((e) => e.title)}`),
    });
    expect(steps).toEqual([
      "opened: Religion",
      "opened: Article on Lilith",
      "opened: Origins",
      "kept: Lilitu",
    ]);
    const [first, second, third, fourth] = shown(provider);
    expect(first).toContain("1. Root (category)");
    expect(first).toContain("2. Religion (category, can be opened)");
    // The references filed in a category; the description of one is the summary of its index.
    expect(second).toContain("In Root › Religion:");
    expect(second).toContain("Lilith (knowledge, can be opened): Lilith is a demon.");
    expect(second).toContain(
      "Article on Lilith (reference, can be opened): From Mesopotamia to astrology.",
    );
    expect(second).toContain("Secret (reference): Hidden.");
    expect(third).toContain("In Root › Religion › Article on Lilith:\n1. Origins (section, can be");
    expect(fourth).toContain("1. Lilitu (section): Wind demons.");
    // Quizzes are not searched.
    expect(shown(provider).join()).not.toContain("Quiz");
    expect(found).toEqual([
      {
        id: S["origins/lilitu"]!,
        title: "Lilitu",
        type: "section",
        path: ["Root", "Religion", "Article on Lilith", "Origins"],
        content: "Wind demons.",
      },
    ]);
  });

  it("reads each kind of element, with what it contains", async () => {
    const reader = wikiReader(wiki, "private", hierarchy);
    // The content of a section includes the knowledge it proposes.
    expect((await reader.read(S.origins!))!.content).toBe(
      "Lilith comes from Mesopotamia.\n\nKey facts:\n- Lilith comes from Mesopotamia.\n\nSubsections: Lilitu.",
    );
    const article = (await reader.read("SRC"))!;
    expect(article.path).toEqual(["Root", "Religion"]);
    expect(article.content).toContain("Summary of the reference (from its index)");
    expect(article.content).not.toContain("Full text.");
    const chat = {
      id: "D",
      title: "Chat",
      type: "discussion",
      path: ["Root", "Religion", "Lilith"],
      content: "Chat\n\nUser: Is Lilith a demon?",
    };
    expect(await reader.read("D")).toEqual(chat);
    // A message is read with its discussion, unless it is the one being held.
    const provider = new FakeProvider();
    const search = (without: string[] = []) =>
      reader.search({ provider }, "a demon", "K", { kinds: ["keywords"], without });
    expect((await search()).map((k) => k.id).sort()).toEqual(["D", "K"]);
    expect((await search(["D"])).map((k) => k.id)).toEqual(["K"]);
    expect(provider.calls).toEqual([]);
    expect(await reader.search({ provider }, "a demon", "unknown")).toEqual([]);
  });

  it("only reads public elements in the public scope", async () => {
    const reader = wikiReader(wiki, "public", hierarchy);
    const provider = readingTree([], ["Religion", "Lilith"]);
    await reader.search({ provider }, "Lilith?", "R", { kinds: ["tree"] });
    const all = shown(provider).join("\n");
    expect(all).toContain("Article on Lilith");
    expect(all).not.toMatch(/Secret|Chat/);
    expect(await reader.read("D")).toBeUndefined();
    expect(await reader.read("SEC")).toBeUndefined();
  });

  it("searches in the scope, and answers from what was read only", async () => {
    const reader = wikiReader(wiki, "private", hierarchy);
    const provider = new FakeProvider({ text: ["From [Origins](eugenia:X)."] });
    const knowledge = await reader.search({ provider }, "Black Moon apogee", "REL", {
      kinds: ["keywords"],
      limit: 1,
    });
    expect(knowledge.map((k) => k.id)).toEqual([S["black-moon"]!]);
    const context = { provider };
    let answer = "";
    for await (const text of streamAnswer(context, { question: "Where?", knowledge }))
      answer += text;
    expect(citedIds(answer)).toEqual(["X"]);
    const [request] = provider.calls;
    expect(request!.system).toContain("using only what you have read");
    expect(request!.messages[0]!.content).toBe(
      `<question>\nWhere?\n</question>\n<read>\n### Black Moon (section, ${S["black-moon"]})\nIn: Root › Religion › Article on Lilith\nThe apogee of the Moon.\n</read>`,
    );
  });

  it("files the knowledge proposed by the index, or puts it in the category of the reference", async () => {
    const candidates = [
      { title: "Lilitu", statement: "**Lilitu** are wind demons.", question: "Q?", answer: "A" },
      { title: "Origin", statement: "**Lilith** is Mesopotamian.", question: "Q?", answer: "A" },
    ];
    const source = wiki.tree.nodes.get("SRC")!;
    const provider = new FakeProvider({
      json: [
        {
          new_categories: [{ key: "n1", title: "Demons", parent: "REL", reason: "Groups demons." }],
          assignments: [
            { item: 1, category: "n1" },
            // Outside the branch of the reference ("Religion"): back to its category.
            { item: 2, category: "R" },
          ],
        },
      ],
    });
    const plan = await indexExtractionPlan({ provider }, view, source, candidates, "Summary.");
    expect(plan.categorized).toBe(true);
    expect(plan.sourceId).toBe("SRC");
    expect(plan.categories).toEqual([{ key: "new:1", title: "Demons", parent: "REL" }]);
    expect(plan.knowledge.map((k) => k.category)).toEqual(["new:1", "REL"]);
    expect(provider.calls[0]!.messages[0]!.content).toContain("Excerpt:\nSummary.");
    // Only the branch of the reference is offered.
    expect(provider.calls[0]!.messages[0]!.content).not.toContain("- R |");
    expect(categoryOptions(view, 400, "REL").map((c) => c.path)).toEqual(["Root > Religion"]);

    // Without an answer of Eugenia: the category of the reference.
    const failing = new FakeProvider({ json: [{ nothing: true }] });
    const fallback = await indexExtractionPlan({ provider: failing }, view, source, candidates);
    expect(fallback.categorized).toBe(false);
    expect(fallback.knowledge.map((k) => k.category)).toEqual(["REL", "REL"]);
  });

  it("grounds a discussion in the knowledge found", async () => {
    const reader = wikiReader(wiki, "private", hierarchy);
    const provider = new FakeProvider();
    const knowledge = [(await reader.read(S["black-moon"]!))!];
    const request: GenerateRequest = discussionRequest(
      { provider },
      { related: [], knowledge, history: [{ role: "user", content: "Black Moon?" }] },
    );
    expect(request.system).toContain("based only on the user's wiki");
    expect(request.system).toContain(`<knowledge>\n### Black Moon (section, ${S["black-moon"]})`);
    const empty = discussionRequest({ provider }, { related: [], history: [] });
    expect(empty.system).toContain("(nothing found in the wiki for this message)");
  });
});
