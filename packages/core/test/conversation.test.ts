import { describe, expect, it } from "vitest";
import {
  branchOf,
  convertDiscussion,
  discussionEmbeddingPath,
  latestOf,
  newConversationPath,
  newDiscussionDocument,
  newMessage,
  parseMessage,
  readDiscussion,
  serializeMessage,
  threadOf,
  writeConversation,
  writeMessages,
  type DiscussionDocument,
} from "../src/index.ts";
import { applyChanges, CONFIG, memoryWiki, page } from "./helpers.ts";

const BASE = {
  ".notes/config.yml": CONFIG,
  "wiki/index.md": page({ id: "R", title: "Root" }),
  "wiki/lilith/index.md": page({ id: "L", type: "knowledge", title: "Lilith" }),
};

const OLD = `---
id: 01OLD
type: discussion
title: Who is Lilith?
about: L
visibility: private
---

## user · 2026-11-17T10:30:00Z
Who is Lilith?

## eugenia · 2026-11-17T10:30:00Z
<!-- eugenia: {"based_on": ["L"]} -->
A demon of Jewish tradition.

## user · 2026-11-17T10:31:00Z
And Eve?
`;

/** A conversation about Lilith: a question, an answer, two replies to that answer. */
function conversation(): { path: string; doc: DiscussionDocument } {
  const doc = newDiscussionDocument({ title: "Who is Lilith?", about: "L" });
  const t = Date.parse("2026-11-20T09:00:00Z");
  const q = newMessage("user", "Who is Lilith?", { now: new Date(t) });
  const a = newMessage("eugenia", "A demon.", {
    parent: q.meta!.id as string,
    meta: { based_on: ["L"] },
    now: new Date(t + 1),
  });
  const b = newMessage("user", "Sources?", { parent: a.meta!.id as string, now: new Date(t + 2) });
  const c = newMessage("user", "And Eve?", { parent: a.meta!.id as string, now: new Date(t + 3) });
  doc.messages = [q, a, b, c];
  const path = newConversationPath({ discussions: "discussions" }, doc.fields.title, new Set());
  return { path, doc };
}

describe("conversations: one file per message", () => {
  it("writes a message as a file of its own, and reads it back", () => {
    const message = newMessage("eugenia", "A demon of **Jewish** tradition.", {
      parent: "01PARENT",
      meta: { based_on: ["L"] },
      now: new Date("2026-11-20T09:00:00Z"),
    });
    const text = serializeMessage(message);
    expect(text).toMatch(/^---\nid: \w{26}\ntype: message\nauthor: eugenia\nparent: 01PARENT\n/);
    expect(parseMessage(text)).toEqual(message);
  });

  it("keeps a conversation as a folder: its index, then one file per message", async () => {
    const { path, doc } = conversation();
    expect(path).toMatch(/^discussions\/\d{4}-\d{2}-\d{2}-\d{4}-who-is-lilith\/index\.md$/);
    const changes = writeConversation(path, doc);
    expect(changes.map((c) => c.path.slice(path.length - "index.md".length))).toEqual([
      "index.md",
      "2026-11-20-090000-user.md",
      "2026-11-20-090000-eugenia.md",
      "2026-11-20-090000-user-2.md",
      "2026-11-20-090000-user-3.md",
    ]);
    const wiki = await memoryWiki(applyChanges(BASE, changes));
    expect(wiki.tree.discussions.map((f) => f.path)).toEqual([path]);
    expect(wiki.tree.messages.get(path)).toHaveLength(4);
    // Read whole: the messages in the order they were written, as a tree.
    const read = await readDiscussion(wiki.view, path);
    expect(read.fields.title).toBe("Who is Lilith?");
    const thread = threadOf(read);
    expect(thread.map((m) => m.content)).toEqual([
      "Who is Lilith?",
      "A demon.",
      "Sources?",
      "And Eve?",
    ]);
    const [q, a, b, c] = thread;
    expect(thread.map((m) => m.parent)).toEqual([null, q!.id, a!.id, a!.id]);
    expect(branchOf(thread, c!.id).map((m) => m.content)).toEqual([
      "Who is Lilith?",
      "A demon.",
      "And Eve?",
    ]);
    expect(latestOf(thread)?.id).toBe(c!.id);
    expect(latestOf(thread, b!.id)?.id).toBe(b!.id);
    // Its metadata, like any discussion.
    expect(wiki.discussions.get(path)).toMatchObject({
      title: "Who is Lilith?",
      about: "L",
      messages: 4,
      preview: "Who is Lilith?",
    });
    // A reply: one more file, nothing else written.
    const reply = newMessage("eugenia", "In the Alphabet of Ben Sira.", { parent: b!.id });
    const more = writeMessages(path, [reply], new Set(["2026-11-20-090000-user"]));
    expect(more).toHaveLength(1);
    expect(more[0]!.path.startsWith(path.slice(0, -"index.md".length))).toBe(true);
  });

  it("reads a discussion of the earlier format as a chain, and converts it", async () => {
    const files = { ...BASE, "discussions/2026-11-17-1030-who-is-lilith.md": OLD };
    const wiki = await memoryWiki(files);
    const old = "discussions/2026-11-17-1030-who-is-lilith.md";
    const doc = await readDiscussion(wiki.view, old);
    const chain = threadOf(doc);
    expect(chain.map((m) => m.parent)).toEqual([null, chain[0]!.id, chain[1]!.id]);
    // Converted: a folder of the same name (its embedding keeps its name), a file per message.
    const converted = convertDiscussion(wiki.config, old, doc);
    expect(converted.path).toBe("discussions/2026-11-17-1030-who-is-lilith/index.md");
    expect(discussionEmbeddingPath(wiki.config, converted.path)).toBe(
      discussionEmbeddingPath(wiki.config, old),
    );
    expect(converted.changes[0]).toEqual({ op: "delete", path: old });
    const after = await memoryWiki(applyChanges(files, converted.changes));
    expect(after.tree.discussions.map((f) => f.path)).toEqual([converted.path]);
    const read = threadOf(await readDiscussion(after.view, converted.path));
    expect(read.map((m) => [m.role, m.content])).toEqual(chain.map((m) => [m.role, m.content]));
    expect(read.map((m) => m.parent)).toEqual([null, read[0]!.id, read[1]!.id]);
    // The metadata of the messages is kept; the answer of the same second stays second.
    expect(read[1]!.meta?.based_on).toEqual(["L"]);
  });
});
