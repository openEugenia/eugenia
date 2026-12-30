import { describe, expect, it } from "vitest";
import {
  cosineSimilarity,
  elementVector,
  embeddingChanges,
  moveNode,
  rankBySimilarity,
  vectorItems,
  type WikiView,
} from "../src/index.ts";
import { applyChanges, CONFIG, memoryWiki, page, type Files } from "./helpers.ts";

/** Reproducible, normalized pseudo-random vector. */
function vector(seed: number, size = 1024): number[] {
  let x = seed;
  const out = Array.from({ length: size }, () => {
    x = (x * 1103515245 + 12345) % 2 ** 31;
    return x / 2 ** 31 - 0.5;
  });
  const norm = Math.hypot(...out);
  return out.map((v) => v / norm);
}

/** The files, with a vector for the nodes of these identifiers. */
async function embedded(files: Files, ids: string[], model = "mistral-embed"): Promise<Files> {
  const { view } = await memoryWiki(files);
  const items = await vectorItems(view, model);
  const vectors = new Map(ids.map((id, i) => [id, vector(i + 1)]));
  return applyChanges(files, await embeddingChanges(view, items, vectors, model));
}

const statuses = async (view: WikiView): Promise<Record<string, string>> =>
  Object.fromEntries((await vectorItems(view, "mistral-embed")).map((i) => [i.id, i.status]));

describe("embeddings of a wiki", async () => {
  const BASE: Files = {
    ".notes/config.yml": CONFIG,
    "wiki/index.md": page({ id: "R", title: "Root" }),
    "wiki/science/index.md": page({ id: "S", title: "Science" }, "The sciences."),
    "wiki/science/moon/index.md": page({ id: "L", title: "Moon" }, "Satellite of the Earth."),
    "wiki/history/index.md": page({ id: "H", title: "History" }, "The past."),
    "wiki/other/index.md": page({ id: "O", title: "Other" }, "Something else."),
  };
  let files = await embedded(BASE, ["L", "H"]);
  files = await embedded(files, ["O"], "other-model");
  files["wiki/history/index.md"] = page({ id: "H", title: "History" }, "The past, and its study.");
  const wiki = await memoryWiki(files);

  it("keeps each vector beside its page, without making it an attachment", () => {
    const node = wiki.tree.nodes.get("L")!;
    expect(node.embedding?.path).toBe("wiki/science/moon/_embedding.json");
    expect(node.attachments).toEqual([]);
    expect(JSON.parse(files[node.embedding!.path]!)).toMatchObject({ model: "mistral-embed" });
  });

  it("tells current, stale and missing embeddings apart", async () => {
    expect(await statuses(wiki.view)).toMatchObject({
      L: "current",
      H: "stale",
      S: "missing",
      O: "stale",
    });
  });

  it("keeps a stale vector of the same model for searching, never one of another model", async () => {
    const items = new Map((await vectorItems(wiki.view, "mistral-embed")).map((i) => [i.id, i]));
    expect(items.get("H")!.vector).toBeDefined();
    expect(items.get("O")!.vector).toBeUndefined();
  });

  it("stays current when the page is moved", async () => {
    const moved = applyChanges(files, await moveNode(wiki.view, "L", "H"));
    expect(moved["wiki/history/moon/_embedding.json"]).toBeDefined();
    const after = await memoryWiki(moved);
    expect((await statuses(after.view)).L).toBe("current");
  });

  it("gives the 1024 values of an element, and their state", async () => {
    const moon = await elementVector(wiki.view, "L");
    expect(moon).toMatchObject({ model: "mistral-embed", status: "current" });
    expect(moon!.values).toHaveLength(1024);
    expect(cosineSimilarity(moon!.values, vector(1))).toBeGreaterThan(0.999);
    expect((await elementVector(wiki.view, "H"))!.status).toBe("stale");
    expect(await elementVector(wiki.view, "S")).toBeNull();
    expect(await elementVector(wiki.view, "unknown")).toBeNull();
  });
});

describe("similarity", () => {
  it("ranks elements from closest to farthest, ignoring different dimensions", () => {
    const query = [1, 0, 0];
    const hits = rankBySimilarity(query, [
      { id: "far", vector: [0, 1, 0] },
      { id: "close", vector: [0.9, 0.1, 0] },
      { id: "other-model", vector: [1, 0] },
      { id: "middle", vector: [0.5, 0.5, 0] },
    ]);
    expect(hits.map((h) => h.id)).toEqual(["close", "middle", "far"]);
    expect(hits[0]!.score).toBeCloseTo(0.9939, 3);
  });

  it("ranks a discussion by the closest of its messages", () => {
    const hits = rankBySimilarity(
      [1, 0],
      [
        { id: "D", vector: [0, 1] },
        { id: "P", vector: [0.7, 0.7] },
        { id: "D", vector: [1, 0.1] },
      ],
    );
    expect(hits.map((h) => h.id)).toEqual(["D", "P"]);
  });
});
