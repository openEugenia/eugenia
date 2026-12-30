import { describe, expect, it } from "vitest";
import {
  branchOf,
  discussionMetaOf,
  discussionNodes,
  discussionText,
  latestOf,
  newDiscussionDocument,
  newDiscussionPath,
  newMessage,
  quizEvents,
  readDiscussion,
  saveDiscussion,
  threadOf,
  type DiscussionDocument,
} from "../src/index.ts";
import { applyChanges, CONFIG, discussion, memoryWiki, page, type Files } from "./helpers.ts";

const BASE: Files = {
  ".notes/config.yml": CONFIG,
  "wiki/index.md": page({ id: "R", title: "Root" }),
  "wiki/lilith/index.md": page({ id: "L", type: "knowledge", title: "Lilith" }, "A **demon**."),
  "wiki/lilith/card/index.md": page({ id: "C1", type: "flashcard", title: "Who?" }),
  "wiki/lilith/adam/index.md": page({ id: "C2", type: "flashcard", title: "Adam's wife?" }),
};

const QUIZ = "discussions/2026-11-17-1030-quiz/index.md";
const FILES: Files = {
  ...BASE,
  ...discussion(
    "2026-11-17-1030-quiz",
    { id: "Q", type: "quiz", title: "Quiz", about: "R", visibility: "private" },
    {
      "1": {
        fields: { author: "ai", kind: "question", flashcard: "C1" },
        content: "What is the name of the female demon of Jewish tradition?",
      },
      "1/1": { content: "I think it is Lilita the Pita" },
      "1/1/1": {
        fields: {
          author: "ai",
          kind: "feedback",
          flashcard: "C1",
          score: 0.3,
          created_at: "2026-11-17T10:30:24Z",
        },
        content: "The answer is incorrect: Lilith was expected.",
      },
    },
  ),
};

describe("quizzes", async () => {
  const wiki = await memoryWiki(FILES);

  it("reads a quiz: its questions, the answers and the evaluations", () => {
    const doc = readDiscussion(wiki, QUIZ);
    expect(doc.fields).toMatchObject({ id: "Q", kind: "quiz", about: "R", visibility: "private" });
    expect(doc.messages.map((m) => m.role)).toEqual(["eugenia", "user", "eugenia"]);
    expect(doc.messages[0]!.meta).toMatchObject({ card: "C1", role: "question" });
    expect(quizEvents(doc, "x.md")).toEqual([
      {
        card: "C1",
        score: 0.3,
        at: "2026-11-17T10:30:24Z",
        source: "x.md",
        answer: "I think it is Lilita the Pita",
        feedback: "The answer is incorrect: Lilith was expected.",
      },
    ]);
    expect(wiki.quizEvents).toEqual(quizEvents(doc, QUIZ));
  });

  it("keeps the answer judged by each evaluation, none for a self-assessment without one", () => {
    const doc = readDiscussion(wiki, QUIZ);
    const question = newMessage("eugenia", "Who is Adam's first wife?", {
      meta: { card: "C2", role: "question" },
    });
    const feedback = newMessage("eugenia", "Self-assessment: known.", {
      parent: question.meta!.id!,
      meta: { card: "C2", role: "feedback", score: 1, self: true },
    });
    doc.messages.push(question, feedback);
    const events = quizEvents(doc);
    expect(events.map((e) => e.answer)).toEqual(["I think it is Lilita the Pita", undefined]);
    expect(events[1]).toMatchObject({
      card: "C2",
      self: true,
      feedback: "Self-assessment: known.",
    });
  });

  it("only counts evaluations in quizzes", () => {
    const doc = readDiscussion(wiki, QUIZ);
    delete doc.fields.kind;
    expect(quizEvents(doc)).toEqual([]);
  });

  it("writes a quiz question by question, and reads the same evaluations back", async () => {
    const doc = newDiscussionDocument({
      title: "Quiz",
      kind: "quiz",
      about: "R",
      now: new Date("2026-11-18T09:00:00Z"),
    });
    const path = newDiscussionPath(wiki, doc.fields.title, new Date("2026-11-18T09:00:00Z"));
    expect(path).toBe("discussions/2026-11-18-0900-quiz/index.md");
    const ask = (card: string, at: string, score: number): void => {
      const now = new Date(at);
      const q = newMessage("eugenia", "Q?", { now, meta: { card, role: "question" } });
      const a = newMessage("user", `Answer ${card}`, { now, parent: q.meta!.id! });
      const f = newMessage("eugenia", "Feedback", {
        now,
        parent: a.meta!.id!,
        meta: { card, role: "feedback", score },
      });
      doc.messages.push(q, a, f);
    };
    ask("C1", "2026-11-18T09:00:10Z", 1);
    let files = applyChanges(FILES, await saveDiscussion(wiki, path, doc));
    const during = await memoryWiki(files);
    ask("C2", "2026-11-18T09:01:00Z", 0.5);
    const changes = await saveDiscussion(during, path, doc);
    // The new messages, and the flashcards the quiz asks.
    expect(changes.map((c) => c.path).sort()).toEqual([
      "discussions/2026-11-18-0900-quiz/2/1/1/index.md",
      "discussions/2026-11-18-0900-quiz/2/1/index.md",
      "discussions/2026-11-18-0900-quiz/2/index.md",
      path,
    ]);
    files = applyChanges(files, changes);
    expect(files[path]).toContain("type: quiz\n");
    const after = await memoryWiki(files);
    const events = after.quizEvents.filter((e) => e.source === path);
    expect(events).toEqual(quizEvents(doc, path));
    expect(events.map((e) => [e.card, e.score, e.at])).toEqual([
      ["C1", 1, "2026-11-18T09:00:10Z"],
      ["C2", 0.5, "2026-11-18T09:01:00Z"],
    ]);
  });
});

/** A discussion about Lilith: a question, an answer, two replies to that answer. */
function conversation(): DiscussionDocument {
  const doc = newDiscussionDocument({ title: "Who is Lilith?", about: "L" });
  const t = Date.parse("2026-11-20T09:00:00Z");
  const q = newMessage("user", "Who is Lilith?", { now: new Date(t) });
  const a = newMessage("eugenia", "A demon.", {
    parent: q.meta!.id!,
    meta: { based_on: ["L"] },
    now: new Date(t + 1),
  });
  const b = newMessage("user", "Sources?", { parent: a.meta!.id!, now: new Date(t + 2) });
  const c = newMessage("user", "And Eve?", { parent: a.meta!.id!, now: new Date(t + 3) });
  doc.messages = [q, a, b, c];
  return doc;
}

describe("discussions: a tree of messages", async () => {
  const base = await memoryWiki(BASE);

  it("names the folder of a discussion with its date and title", async () => {
    const date = new Date("2026-11-17T10:30:00Z");
    expect(newDiscussionPath(base, "Lilith and the Black Moon", date)).toBe(
      "discussions/2026-11-17-1030-lilith-and-the-black-moon/index.md",
    );
    const wiki = await memoryWiki(FILES);
    expect(newDiscussionPath(wiki, "Quiz", date)).toBe(
      "discussions/2026-11-17-1030-quiz-2/index.md",
    );
  });

  it("writes each message in the one it answers, and reads them back as a tree", async () => {
    const doc = conversation();
    const path = newDiscussionPath(base, doc.fields.title);
    const folder = path.slice(0, -"index.md".length);
    const changes = await saveDiscussion(base, path, doc);
    expect(changes.map((c) => c.path.slice(folder.length)).sort()).toEqual([
      "1/1/1/index.md",
      "1/1/2/index.md",
      "1/1/index.md",
      "1/index.md",
      "index.md",
    ]);
    const files = applyChanges(BASE, changes);
    expect(files[`${folder}1/1/index.md`]).toMatch(
      /^---\nid: \w{26}\ntype: message\n[^]*author: ai\n[^]*---\n\nA demon\.\n$/,
    );
    const wiki = await memoryWiki(files);
    expect(wiki.tree.discussions.map((f) => f.path)).toEqual([path]);
    expect(wiki.threads.get(path)).toHaveLength(4);
    const read = readDiscussion(wiki, path);
    expect(read.fields).toEqual(doc.fields);
    expect(read.messages).toEqual(doc.messages);
    const thread = threadOf(read);
    const [q, a, b, c] = thread;
    expect(thread.map((m) => m.parent)).toEqual([null, q!.id, a!.id, a!.id]);
    expect(branchOf(thread, c!.id).map((m) => m.content)).toEqual([
      "Who is Lilith?",
      "A demon.",
      "And Eve?",
    ]);
    expect(latestOf(thread)?.id).toBe(c!.id);
    expect(latestOf(thread, b!.id)?.id).toBe(b!.id);
    expect(wiki.discussions.get(path)).toMatchObject({
      title: "Who is Lilith?",
      about: "L",
      messages: 4,
      preview: "Who is Lilith?",
    });

    // A reply: one more file, nothing else written.
    const reply = newMessage("eugenia", "In the Alphabet of Ben Sira.", { parent: b!.id });
    read.messages.push(reply);
    const more = await saveDiscussion(wiki, path, read);
    expect(more.map((m) => m.path)).toEqual([`${folder}1/1/1/1/index.md`]);

    // A message is corrected in place.
    const corrected = readDiscussion(wiki, path);
    corrected.messages[0]!.content = "Who was Lilith?";
    const edit = await saveDiscussion(wiki, path, corrected);
    expect(edit.map((m) => m.path)).toEqual([`${folder}1/index.md`]);
  });

  it("gives links relative to the discussion, whatever the place of the message", async () => {
    const doc = conversation();
    const link = "See [Lilith](../../wiki/lilith/index.md)";
    doc.messages[2]!.content = link;
    const path = newDiscussionPath(base, doc.fields.title);
    const files = applyChanges(BASE, await saveDiscussion(base, path, doc));
    const written = Object.entries(files).find(([p]) => p.endsWith("/1/1/1/index.md"))![1];
    expect(written).toContain("(../../../../../wiki/lilith/index.md)");
    const wiki = await memoryWiki(files);
    expect(readDiscussion(wiki, path).messages[2]!.content).toBe(link);
  });

  it("reads the kind, the preview and the pages of a discussion", async () => {
    const wiki = await memoryWiki({
      ...FILES,
      ...discussion(
        "note",
        { id: "N", kind: "note", title: "Idea", about: "L", scope: "R" },
        { "1": { content: "An **idea**." } },
      ),
    });
    const quiz = wiki.discussions.get(QUIZ)!;
    expect(quiz).toMatchObject({
      kind: "quiz",
      messages: 3,
      preview: "I think it is Lilita the Pita",
    });
    const note = readDiscussion(wiki, "discussions/note/index.md");
    const meta = discussionMetaOf(note);
    expect(meta).toMatchObject({ id: "N", kind: "note", title: "Idea", preview: "An idea." });
    expect(discussionNodes(meta)).toEqual(["L", "R"]);
    expect(discussionText(note)).toBe("Idea\n\nUser: An idea.");
  });
});
