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
  askTree,
  assembleTree,
  createProvider,
  discussionRequest,
  categoryOptions,
  gatherKnowledge,
  groundedness,
  groundedTree,
  indexExtractionPlan,
  indexSource,
  KnowledgeNodeSchema,
  messageText,
  mergeDuplicates,
  treeNavigator,
  type AskEvent,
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
  it("validates a recursive knowledge tree", () => {
    const tree = {
      name: "A",
      description: "a",
      knowledge: [{ title: "Fact", statement: "**A** is a fact.", question: "What?", answer: "A" }],
      children: [{ ...leaf("B"), children: [leaf("C")] }],
    };
    expect(KnowledgeNodeSchema.parse(tree)).toEqual(tree);
    expect(KnowledgeNodeSchema.safeParse({ name: "A", children: [] }).success).toBe(false);
  });

  it("describes a short reference in a single request", async () => {
    const tree = {
      name: "Photosynthesis",
      description: "Light into sugar.",
      knowledge: [],
      children: [leaf("Calvin cycle")],
    };
    const provider = new FakeProvider({ json: [tree] });
    const progress: IndexProgress[] = [];
    const result = await indexSource(
      { provider, variables: { wiki_title: "My wiki" } },
      { title: "Photosynthesis", text: "# Photosynthesis\n\nLight into sugar: the Calvin cycle." },
      { onProgress: (p) => progress.push(p) },
    );
    expect(result).toEqual(tree);
    expect(provider.calls).toHaveLength(1);
    const request = provider.calls[0] as JsonRequest<unknown>;
    expect(request.name).toBe("knowledge_tree");
    expect(request.system).toContain("hierarchical knowledge tree");
    expect(request.messages[0]!.content).toContain("<step>tree</step>");
    expect(request.messages[0]!.content).not.toContain("<part>");
    expect(progress.at(-1)).toEqual({ done: 1, total: 1 });
  });

  it("reads a long reference in parts, then gathers their topics", async () => {
    // The words of the tree are in the reference: nothing is left out as unfounded.
    const paragraph = (n: number): string =>
      `Paragraph ${n}: first, second, origins, more, myths, astrology, whole. ${"word ".repeat(30)}`;
    // The words of the tree are in the reference: nothing is left out as unfounded.
    const text = Array.from({ length: 6 }, (_, i) => paragraph(i)).join("\n\n");
    const provider = new FakeProvider({
      json: [
        {
          name: "Part 1",
          description: "First.",
          knowledge: [],
          children: [leaf("Origins"), leaf("Myths")],
        },
        {
          name: "Part 2",
          description: "Second.",
          knowledge: [],
          children: [leaf("Origins", "More origins."), leaf("Astrology")],
        },
        {
          name: "Lilith",
          description: "The whole reference.",
          groups: [
            { name: "Origins", description: "Where it comes from.", members: ["P1.1", "p2.1"] },
            { name: "Astrology", description: "", members: ["P2.2", "P9.9"] },
          ],
        },
      ],
    });
    const progress: IndexProgress[] = [];
    const result = await indexSource(
      { provider },
      { title: "Lilith", text },
      { partSize: Math.ceil(text.length / 2) + 10, onProgress: (p) => progress.push(p) },
    );
    expect(provider.calls[0]!.messages[0]!.content).toContain("<part>1 of 2</part>");
    expect(provider.calls[2]!.messages[0]!.content).toContain("<step>assemble</step>");
    expect(provider.calls[2]!.messages[0]!.content).toContain(
      "- P2.2 | Astrology | About Astrology.",
    );
    expect(result.name).toBe("Lilith");
    expect(result.description).toBe("The whole reference.");
    // Duplicates merged within a group; a single-topic group keeps its topic; leftovers kept.
    expect(result.children.map((c) => c.name)).toEqual(["Origins", "Astrology", "Myths"]);
    expect(result.children[0]).toEqual({
      name: "Origins",
      description: "About Origins.\n\nMore origins.",
      knowledge: [],
      children: [],
    });
    expect(progress.some((p) => p.assembling)).toBe(true);
  });

  it("splits a part whose tree is cut off", async () => {
    const text = Array.from(
      { length: 8 },
      (_, i) => `Paragraph ${i}, topic ${i}. ${"word ".repeat(40)}`,
    ).join("\n\n");
    let calls = 0;
    const provider = new FakeProvider({});
    provider.json = async <T>(request: JsonRequest<T>): Promise<T> => {
      provider.calls.push(request);
      calls++;
      if (calls === 1) throw new AIError("invalid_output", "cut off");
      if (request.name === "assembly")
        return { name: "Whole", description: "All.", groups: [] } as T;
      return {
        name: `Half ${calls}`,
        description: "",
        knowledge: [],
        children: [leaf(`Topic ${calls}`)],
      } as T;
    };
    const result = await indexSource({ provider }, { title: "Long", text }, { minPartSize: 100 });
    expect(result.name).toBe("Whole");
    expect(result.children.map((c) => c.name)).toEqual(["Topic 2", "Topic 3"]);
    expect(provider.calls[1]!.messages[0]!.content).toContain("<part>1 of 2</part>");
  });

  it("keeps only what the reference says", () => {
    // A two-line note on a Wikipedia article, completed by a small model with what it knows.
    const source =
      "# Wikipedia: Lilith\n\nArticle of the collaborative encyclopedia on the figure of Lilith, from Mesopotamian mythology to medieval Jewish traditions.";
    const tree = groundedTree(
      {
        name: "Lilith",
        description:
          "Lilith is a figure originating from Mesopotamian mythology and later integrated into medieval Jewish traditions. Her identity spans roles as a child-killing demon, Adam's first wife, and a symbol of female empowerment.",
        knowledge: [
          {
            title: "Lilith in Kabbalah",
            statement:
              "**In Kabbalah, Lilith represents the feminine principle of the left side**.",
            question: "How is Lilith depicted in Kabbalah?",
            answer: "As the feminine principle of the left side",
          },
          {
            title: "Origins of Lilith",
            statement: "**Lilith** goes from Mesopotamian mythology to medieval Jewish traditions.",
            question: "Where does the figure of Lilith come from?",
            answer: "Mesopotamian mythology",
          },
        ],
        children: [leaf("Kabbalah and Jewish mysticism", "She is linked to the sitra achra.")],
      },
      source,
    );
    expect(tree.description).toBe(
      "Lilith is a figure originating from Mesopotamian mythology and later integrated into medieval Jewish traditions.",
    );
    expect(tree.knowledge!.map((k) => k.title)).toEqual(["Origins of Lilith"]);
    expect(tree.children).toEqual([]);
    expect(groundedness("**Lilith** comes from Mesopotamian mythology.", source)).toBeGreaterThan(
      0.6,
    );
  });

  it("keeps the topics in order without a plan", () => {
    const tree = assembleTree(
      "Title",
      [{ ...leaf("P1"), children: [leaf("A")] }, leaf("Alone")],
      null,
    );
    expect(tree).toMatchObject({ name: "Title", description: "About P1.\n\nAbout Alone." });
    expect(tree.children.map((c) => c.name)).toEqual(["A", "Alone"]);
    expect(mergeDuplicates([leaf("Été"), leaf("ete", "Other.")])).toHaveLength(1);
  });
});

describe("reasoning models (content in chunks)", () => {
  it("keeps the text of the answer, without the reasoning", async () => {
    expect(messageText("plain")).toBe("plain");
    expect(
      messageText([
        { type: "thinking", thinking: [{ type: "text", text: "hmm" }] },
        { type: "text", text: '{"a":' },
        { type: "text", text: "1}" },
      ]),
    ).toBe('{"a":1}');
    expect(messageText(null)).toBe("");

    const calls: Record<string, unknown>[] = [];
    const respond = (content: unknown, finish = "stop"): Response =>
      Response.json({ choices: [{ message: { content }, finish_reason: finish }] });
    const queue = [
      respond([
        { type: "thinking", thinking: [] },
        { type: "text", text: '{"name":"Paris"}' },
      ]),
      respond([{ type: "text", text: '{"name":' }], "length"),
    ];
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return queue.shift()!;
    }) as typeof fetch;
    const provider = createProvider(
      {
        kind: "openai",
        baseUrl: "https://api.mistral.ai/v1",
        model: "mistral-large-latest",
        apiKey: "k",
      },
      { fetch: fetchImpl },
    );
    const { z } = await import("zod");
    const schema = z.object({ name: z.string() });
    expect(await provider.json({ system: "S", messages: [], schema, name: "city" })).toEqual({
      name: "Paris",
    });
    // A truncated answer is not requested again in another format.
    await expect(
      provider.json({ system: "S", messages: [], schema, name: "city" }),
    ).rejects.toMatchObject({
      kind: "invalid_output",
    });
    expect(calls).toHaveLength(2);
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

  it("goes from categories to references, the sections of their index and discussions", async () => {
    const navigator = treeNavigator(view, "private", { hierarchy });
    const children = await navigator.children("REL");
    expect(children.map((c) => `${c.id}:${c.type}:${c.hasChildren}`)).toEqual([
      "K:knowledge:true",
      "SRC:reference:true",
      "SEC:reference:false",
    ]);
    // The description of an indexed reference is the summary of its index.
    expect(children[1]!.description).toBe("From Mesopotamia to astrology.");
    expect((await navigator.children("K")).map((c) => c.id)).toEqual(["D"]);
    expect((await navigator.children("SRC")).map((c) => `${c.id} ${c.title}`)).toEqual([
      `${S["origins"]} Origins`,
      `${S["black-moon"]} Black Moon`,
    ]);
    expect((await navigator.children(S.origins!)).map((c) => c.id)).toEqual([S["origins/lilitu"]!]);
    // The content of a section includes the knowledge it proposes.
    expect(await navigator.content(S.origins!)).toBe(
      "Lilith comes from Mesopotamia.\n\nKey facts:\n- Lilith comes from Mesopotamia.\n\nSubsections: Lilitu.",
    );
    expect(await navigator.content("SRC")).toContain("Summary of the reference (from its index)");
    expect(await navigator.content("SRC")).not.toContain("Full text.");
    expect(await navigator.content("D")).toBe("Chat\n\nUser: Is Lilith a demon?");
    expect(await navigator.resolve(S["origins/lilitu"]!)).toMatchObject({
      title: "Lilitu",
      type: "section",
      path: ["Root", "Religion", "Article on Lilith", "Origins"],
    });
    expect(await navigator.resolve("D")).toMatchObject({ path: ["Root", "Religion", "Lilith"] });
    // Quizzes are not searched.
    expect(await navigator.resolve("Q")).toBeUndefined();
  });

  it("only shows public elements in the public scope", async () => {
    const navigator = treeNavigator(view, "public", { hierarchy });
    expect((await navigator.children("REL")).map((c) => c.id)).toEqual(["K", "SRC"]);
    expect(await navigator.resolve("D")).toBeUndefined();
    expect(await navigator.resolve("SEC")).toBeUndefined();
  });

  it("starts from the elements found by meaning, and only cites what was read", async () => {
    const navigator = treeNavigator(view, "private", { hierarchy });
    const provider = new FakeProvider({
      json: [{ explore: [], read: [], enough: true }],
      text: [`Lilith comes from [Origins](eugenia:${S["origins"]}). [Unread](eugenia:K)`],
    });
    const events: AskEvent[] = [];
    for await (const event of askTree(
      { provider },
      {
        question: "Where does Lilith come from?",
        scopeId: "R",
        navigator,
        candidates: [
          { id: S.origins!, score: 0.82 },
          { id: "Q", score: 0.8 },
        ],
        autoRead: 1,
      },
    ))
      events.push(event);
    expect(events.slice(0, 2)).toEqual([
      { type: "found", ids: [S.origins!] },
      { type: "read", ids: [S.origins!] },
    ]);
    const exploration = provider.calls[0]!.messages[0]!.content;
    expect(exploration).toContain(
      `- ${S["origins"]} | Origins | section | has children | in: Root › Religion › Article on Lilith | found by meaning (82%)`,
    );
    expect(exploration).toContain(
      `### Origins (section, ${S["origins"]})\nIn: Root › Religion › Article on Lilith`,
    );
    expect(provider.calls[1]!.system).toContain("using only what you have read");
    expect(events.at(-1)).toMatchObject({
      type: "done",
      cited: [S.origins!],
      consulted: [S.origins!],
    });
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
    const navigator = treeNavigator(view, "private", { hierarchy });
    const provider = new FakeProvider({
      json: [
        // A section can only be read once its reference has been explored.
        { explore: ["SRC"], read: [S["black-moon"]!], enough: false },
        { explore: [], read: [S["black-moon"]!], enough: true },
      ],
    });
    const knowledge = await gatherKnowledge(
      { provider },
      { question: "Black Moon?", scopeId: "REL", navigator, maxRounds: 2 },
    );
    expect(knowledge.map((k) => k.id)).toEqual([S["black-moon"]!]);
    expect(knowledge[0]!.path).toEqual(["Root", "Religion", "Article on Lilith"]);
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

describe("reasoning of the model", () => {
  it("sends the reasoning effort of the preset, only to chat requests", async () => {
    const bodies: Record<string, unknown>[] = [];
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Response.json({
        choices: [{ message: { content: "Paris" }, finish_reason: "stop" }],
        data: [{ index: 0, embedding: [1, 0] }],
      });
    }) as typeof fetch;
    const small = createProvider(
      {
        kind: "openai",
        baseUrl: "https://api.mistral.ai/v1",
        model: "mistral-small-latest",
        apiKey: "k",
        reasoningEffort: "none",
      },
      { fetch: fetchImpl },
    );
    await small.complete({ system: "S", messages: [] });
    await small.embed!(["text"]);
    const ministral = createProvider(
      { kind: "openai", baseUrl: "https://api.mistral.ai/v1", model: "ministral-8b-latest" },
      { fetch: fetchImpl },
    );
    await ministral.complete({ system: "S", messages: [] });
    expect(bodies.map((b) => b.reasoning_effort)).toEqual(["none", undefined, undefined]);
  });
});

describe("long answers, streamed", () => {
  it("reads a JSON answer streamed in chunks, and reports one cut off", async () => {
    const { z } = await import("zod");
    const events = (chunks: unknown[], finish: string): string =>
      [
        ...chunks.map((content, i) =>
          JSON.stringify({
            choices: [
              { delta: { content }, finish_reason: i === chunks.length - 1 ? finish : null },
            ],
          }),
        ),
        "[DONE]",
      ]
        .map((d) => `data: ${d}\n\n`)
        .join("");
    const bodies: Record<string, unknown>[] = [];
    const queue = [
      events([[{ type: "thinking", thinking: [] }], '{"name":', '"Paris"}'], "stop"),
      events(['{"name":'], "length"),
    ];
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(queue.shift()!, { headers: { "content-type": "text/event-stream" } });
    }) as typeof fetch;
    const provider = createProvider(
      {
        kind: "openai",
        baseUrl: "https://api.mistral.ai/v1",
        model: "mistral-large-latest",
        apiKey: "k",
      },
      { fetch: fetchImpl },
    );
    const schema = z.object({ name: z.string() });
    const request = { system: "S", messages: [], schema, name: "city", stream: true };
    expect(await provider.json(request)).toEqual({ name: "Paris" });
    expect(bodies[0]!.stream).toBe(true);
    await expect(provider.json(request)).rejects.toMatchObject({ kind: "invalid_output" });
    expect(bodies).toHaveLength(2);
  });
});
