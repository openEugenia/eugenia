import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  Flashcard,
  gitBlobSha,
  Knowledge,
  loadWiki,
  Message,
  Quiz,
  readProposals,
} from "@openeugenia/core";
import { Library, Node, Section } from "@openeugenia/mood";
import type { Card } from "@openeugenia/mood/react";
import { drawnFrom, quizCards } from "../src/lib/drawn.ts";
import { nodeOfRoute, pageOf, proposalOf, routeOfNode, WikiGraph } from "../src/lib/graph.ts";
import type { Route } from "../src/lib/router.ts";

const DEMO = join(import.meta.dirname, "..", "..", "..", "examples", "demo-wiki");

/** The demo wiki, read again for each test: some of them change it. */
async function demo() {
  const texts = new Map<string, string>();
  const walk = (path: string): void => {
    for (const name of readdirSync(path)) {
      const full = join(path, name);
      if (statSync(full).isDirectory()) walk(full);
      else texts.set(relative(DEMO, full), readFileSync(full, "utf8"));
    }
  };
  walk(DEMO);
  const files = await Promise.all(
    [...texts].map(async ([path, text]) => ({ path, sha: await gitBlobSha(text) })),
  );
  return loadWiki({ files, readText: async (path) => texts.get(path)! });
}

describe("the graph of a wiki", () => {
  let wiki: Awaited<ReturnType<typeof demo>>;
  let graph: WikiGraph;
  beforeEach(async () => {
    wiki = await demo();
    graph = new WikiGraph(wiki.repository);
  });

  const named = (title: string): Node => wiki.repository.find(Node).find((n) => n.title === title)!;
  const at = (address: string): Card => graph.branch(address)!.at(-1)!;
  const under = (address: string): Card[] => graph.children(graph.branch(address)!);
  const titles = (cards: readonly Card[]): string[] =>
    cards.map((c) => c.group ?? c.extra?.title ?? c.node.title);

  it("starts with the wiki and its library", () => {
    const root = wiki.repository.at(wiki.config.root)!;
    expect(graph.roots().map((c) => c.node)).toEqual(
      expect.arrayContaining([root, wiki.repository.at(wiki.config.library)]),
    );
    expect(titles(under(root.id))).toEqual([
      "references",
      ...root.children.map((n) => n.title),
      "discussions",
    ]);
  });

  it("puts the references filed in a category, and those it cites, in its references", () => {
    const { id } = named("Religion and beliefs");
    expect(titles(under(id))[0]).toBe("references");
    const references = under(`${id}/references`);
    const filed = [...wiki.tree.nodes.values()].filter((n) => n.filedIn === id);
    expect(filed.length).toBeGreaterThan(0);
    expect(references.map((c) => c.node.id)).toEqual(
      expect.arrayContaining(filed.map((n) => n.id)),
    );
  });

  it("puts the discussions about nothing under the wiki", () => {
    const { repository } = wiki;
    const lost = repository.discussions.find((d) => !d.about);
    const all = under(`${repository.at(wiki.config.root)!.id}/discussions`);
    expect(
      graph.roots().every((c) => c.kind === "node" && c.node.class.type !== "discussion"),
    ).toBe(true);
    if (lost) expect(all.map((c) => c.node)).toContain(lost);
  });

  it("shows the answers given to a flashcard under it, the latest first", () => {
    const asked = [...wiki.quizEvents].find((e) => e.answer)!;
    const flashcard = wiki.repository.get(asked.card)!;
    expect(flashcard).toBeInstanceOf(Flashcard);
    const events = wiki.quizEvents.filter((e) => e.card === flashcard.id);
    const answers = under(flashcard.id).filter((c) => c.kind === "node");
    expect(answers).toHaveLength(events.length);
    expect(answers[0]!.key).toBe(`${flashcard.id}/shown/${answers[0]!.node.id}`);
    const dates = answers.map((c) => c.node.attributes.created_at!);
    expect(dates).toEqual(dates.toSorted().reverse());
    // The feedback on an answer is under it.
    expect(answers[0]!.node.parent).toBeInstanceOf(Message);
    const [feedback] = under(answers[0]!.key);
    expect((feedback!.node as Message).attributes.kind).toBe("feedback");
    // The same messages are in the quiz too.
    const quiz = [...answers[0]!.node.ancestors()].find((n) => n instanceof Quiz)!;
    expect(at(answers[0]!.node.id).depth).toBeGreaterThan(at(quiz.id).depth);
  });

  it("shows what the user graded without typing anything", () => {
    const flashcard = wiki.repository.find(Flashcard).find((f) => graph.answersTo(f).length === 0)!;
    const quiz = wiki.repository.find(Quiz)[0]!;
    const question = quiz.add(Message, { author: "ai", flashcard: flashcard.id, kind: "question" });
    const feedback = question.add(Message, {
      author: "ai",
      flashcard: flashcard.id,
      kind: "feedback",
      score: 0,
    });
    expect(new WikiGraph(wiki.repository).answersTo(flashcard)).toEqual([feedback]);
  });

  /** A part of an index that proposes knowledge, and what it proposes. */
  const proposing = () => {
    const section = wiki.repository
      .find(Section)
      .find((s) => readProposals(wiki.repository, s).some((k) => k.question))!;
    return { section, candidates: readProposals(wiki.repository, section) };
  };

  it("shows the knowledge that a part of an index proposes, with its flashcard", () => {
    const { section, candidates } = proposing();
    const cards = under(section.id).filter((c) => c.kind === "extra");
    expect(cards.map((c) => c.extra!.title)).toEqual(candidates.map((k) => k.title));
    const [first] = cards;
    expect(first!.key).toBe(`${section.id}/+1`);
    expect(proposalOf(first!)).toEqual({ candidate: candidates[0], flashcard: false });
    const [flashcard] = under(first!.key);
    expect(flashcard!.extra).toMatchObject({ title: candidates[0]!.question, kind: /to add/ });
    expect(proposalOf(flashcard!)!.flashcard).toBe(true);
    // Its page is the one of the part that proposes it.
    expect(routeOfNode(wiki.tree, first!.node)).toEqual(routeOfNode(wiki.tree, section));
  });

  it("shows proposed knowledge as the item it became, once it is in the wiki", () => {
    const { section, candidates } = proposing();
    const reference = [...section.ancestors()].find((n) => n.class.type === "reference")!;
    const known = wiki.repository.find(Knowledge)[0]!;
    known.update({ title: candidates[0]!.title.toUpperCase(), extracted_from: reference.id });
    graph = new WikiGraph(wiki.repository);
    const [added] = under(section.id).filter((c) => c.kind !== "group");
    expect(added!.node).toBe(known);
    expect(added!.key).toBe(`${section.id}/shown/${known.id}`);
    expect(under(added!.key).map((c) => c.node)).toEqual(
      expect.arrayContaining([...known.children]),
    );
    // It is found near the proposal that it replaces.
    expect(graph.addressNear(known, `${section.id}/+1`)).toBe(added!.key);
  });

  it("finds the references of the library from a few words, the active one kept", () => {
    const library = wiki.repository.find(Library)[0]!;
    const found = new WikiGraph(wiki.repository, "black MOON").contentsOf(library) as Node[];
    expect(found.map((n) => n.title)).toEqual(
      library.children.map((n) => n.title).filter((title) => /black moon/i.test(title)),
    );
    expect(found.length).toBeGreaterThan(0);
    expect(found.length).toBeLessThan(library.children.length);
    const other = library.children.find((n) => !found.includes(n))!;
    const nothing = new WikiGraph(wiki.repository, "zzz");
    expect(nothing.contentsOf(library)).toEqual([]);
    expect(nothing.view(other.id)!.active.node).toBe(other);
  });

  it("goes from a node to its page in the app, and back", () => {
    const { repository, tree } = wiki;
    const back = (route: Route): Node | undefined => nodeOfRoute({ repository, tree }, route);
    for (const node of repository.find(Node)) {
      const route = routeOfNode(tree, node)!;
      const shown = node instanceof Message ? node.discussion : node;
      expect(back(route), node.path).toBe(shown);
    }
    const { section } = proposing();
    expect(routeOfNode(tree, section)).toMatchObject({ name: "node", section: expect.any(String) });
    expect(pageOf(tree, section)?.type).toBe("reference");
    expect(routeOfNode(tree, repository.at(wiki.config.library)!)).toEqual({ name: "library" });
    // What an activity is about.
    const { id } = named("Religion and beliefs");
    expect(back({ name: "new", parentId: id, type: "knowledge" })?.id).toBe(id);
    expect(back({ name: "library", category: id })?.id).toBe(id);
    expect(back({ name: "discussion", about: id })?.id).toBe(id);
    expect(back({ name: "settings" })).toBeUndefined();
  });

  it("reviews the knowledge drawn from a reference, or from a part of its index", () => {
    const { tree } = wiki;
    const source = [...tree.nodes.values()].find((n) => n.title === "Wikipedia: Lilith")!;
    const lilith = [...tree.nodes.values()].find(
      (n) => n.title === "Lilith" && n.type === "knowledge",
    )!;
    const derived = { tree, knowledgeBySource: new Map([[source.id, [lilith.id]]]) };
    expect(drawnFrom(derived, source.id)).toEqual([lilith]);
    const cards = lilith.childIds.map((id) => tree.nodes.get(id));
    expect(quizCards(derived, source)).toEqual(cards);
    const part = (title: string) => ({
      key: "a",
      name: "",
      description: "",
      children: [],
      knowledge: [{ title, statement: "", question: "", answer: "" }],
    });
    expect(quizCards(derived, source, part("lilith") as never)).toEqual(cards);
    expect(quizCards(derived, source, part("Something else") as never)).toEqual([]);
  });
});
