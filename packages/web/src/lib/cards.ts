/**
 * What a card of the graph is for Eugenia: the page it stands for, the flashcards it reviews, the
 * category its questions are asked in; and what is written on it: a message, a note, an answer to
 * a flashcard.
 */
import {
  findIndexNode,
  Flashcard,
  isCategory,
  knowledgeOf,
  latestOf,
  Message,
  newMessage,
  Quiz,
  readDiscussion,
  readSourceIndex,
  threadOf,
  type SourceIndexNode,
  type WikiNode,
} from "@openeugenia/core";
import { Library, Message as AnyMessage, type Node, type Repository } from "@openeugenia/mood";
import type { Card, Graph } from "@openeugenia/mood/react";
import { useWiki } from "../store/wiki.ts";
import { newConversation, saveMessages } from "./conversation.ts";
import { quizCards } from "./drawn.ts";
import { discussionOf, pageOf, proposalOf } from "./graph.ts";
import type { Handoff } from "./handoff.ts";
import type { ImportStep } from "./importing.ts";
import type { BranchMastery } from "./mastery.ts";
import { judgeAnswer, loadCard, recordAnswer, type CardContent } from "./quiz.ts";
import type { Route } from "./router.ts";
import type { Derived } from "./workspace.ts";

/** A file being added to the library. */
export interface Importing {
  name: string;
  step: ImportStep;
  /** The part being transcribed (`2/7`), for a long recording. */
  detail?: string;
}

/** An answer that the user grades, the expected answer in front of them. */
export interface Grading {
  /** The flashcard. */
  card: string;
  /** What was typed; empty if the user did not know. */
  answer: string;
  content: CardContent;
}

/** What the graph gives to its cards: what they show, and what they do in the app. */
export interface GraphApp {
  derived: Derived;
  repository: Repository;
  owner: boolean;
  editable: boolean;
  /** Eugenia can answer. */
  ai: boolean;
  mastery: ReadonlyMap<string, BranchMastery>;
  threshold: number;
  /** The quick search of the library: the references shown under it. */
  libraryQuery: string;
  searchLibrary(query: string): void;
  importing: Importing | null;
  /** Adds a file to the library, chosen by the user. */
  importFile(category?: string): void;
  grading: Grading | null;
  setGrading(grading: Grading | null): void;
  /** Opens a page of the app in a window over the graph, with what was typed (`handoff`). */
  open(route: Route, handoff?: Handoff): void;
  /** Makes a node the active card, near the one that is active. */
  show(node: Node): void;
  /** Deletes a page, after confirmation. */
  remove(page: WikiNode): void;
}

/** The page of the app that a card stands for: none for a discussion. */
export const pageOfCard = (app: GraphApp, card: Card): WikiNode | undefined =>
  pageOf(app.derived.tree, card.node);

/** Someone else's private reference: only its bibliographic record is published. */
export const isRecord = (app: GraphApp, page: WikiNode | undefined): boolean =>
  page?.type === "reference" && !app.owner && !page.isPublic && !page.virtual;

/** The part of the index of a reference that a section is. */
export function indexPartOf(app: GraphApp, section: Node): SourceIndexNode | undefined {
  const { tree } = app.derived;
  const { sourceId = "", key } = tree.sections.get(section.id) ?? {};
  const source = tree.nodes.get(sourceId);
  const { workspace } = useWiki.getState();
  if (!source || key === undefined || !workspace) return undefined;
  const index = readSourceIndex(workspace, source);
  return index ? findIndexNode(index.root, key) : undefined;
}

/** The feedback on an answer of a quiz. */
export const feedbackOn = (answer: Node): Message | undefined =>
  answer.children.find(
    (n): n is Message => n instanceof Message && n.attributes.kind === "feedback",
  );

/** The flashcard that a node is, or that a message of a quiz is about. */
export function flashcardOf(app: GraphApp, node: Node): WikiNode | undefined {
  const id = node instanceof Flashcard ? node.id : askedBy(node);
  const page = id === undefined ? undefined : app.derived.tree.nodes.get(id);
  return page?.type === "flashcard" ? page : undefined;
}

/** (The answer of the user comes under the question.) */
const askedBy = (node: Node | null): string | undefined =>
  node instanceof Message ? (node.attributes.flashcard ?? askedBy(node.parent)) : undefined;

/** What a quiz started from a card reviews, or `undefined` if there is nothing to review. */
export function reviewOf(
  app: GraphApp,
  card: Card,
): { route: Route; title: string; count: number; mastery: number | undefined } | undefined {
  const { derived } = app;
  const { tree } = derived;
  const { node } = card;
  if (card.kind !== "node" || node instanceof Library) return undefined;
  const flashcard = flashcardOf(app, node);
  const page = flashcard
    ? knowledgeOf(tree, flashcard)
    : node instanceof Quiz
      ? tree.nodes.get(node.attributes.about ?? "")
      : pageOfCard(app, card);
  if (!page) return undefined;
  const section = tree.sections.has(node.id) ? indexPartOf(app, node) : undefined;
  const count = quizCards(derived, page, section).length;
  if (count === 0) return undefined;
  return {
    route: { name: "quiz", id: page.id, ...(section ? { section: section.key } : {}) },
    title: section ? node.title : page.title,
    count,
    mastery: section ? undefined : app.mastery.get(page.id)?.value,
  };
}

/** The category that a question about a card is asked in: itself, or the nearest one above it. */
export function categoryOf(app: GraphApp, graph: Graph, card: Card): WikiNode {
  const { tree } = app.derived;
  const discussion = discussionOf(card.node);
  const place = discussion ? graph.placeOf(discussion) : card.node;
  let page = place && pageOf(tree, place);
  if (page?.type === "reference") page = page.filedIn ? tree.nodes.get(page.filedIn) : undefined;
  while (page && !(isCategory(page) && page.space === "wiki"))
    page = page.parentId ? tree.nodes.get(page.parentId) : undefined;
  return page ?? tree.nodes.get(tree.rootId)!;
}

/** What is written from a card is about: a page or a section, and how to name the card there. */
export interface Topic {
  id: string;
  title: string;
  /** Before what was typed, when the card is not what the discussion is about. */
  intro: string;
}

export function topicOf(app: GraphApp, card: Card): Topic | undefined {
  const { node } = card;
  const proposal = proposalOf(card);
  if (proposal) {
    const { title } = proposal.candidate;
    return { id: node.id, title, intro: `About the knowledge to add “${title}”: ` };
  }
  const discussion = discussionOf(node);
  if (!discussion) return { id: node.id, title: node.title, intro: "" };
  // Nothing is added to a quiz: what is said about it starts a discussion.
  const flashcard = flashcardOf(app, node);
  const id = flashcard?.id ?? discussion.attributes.about;
  if (id === undefined) return undefined;
  const mine = node instanceof AnyMessage && node.author === "user";
  const what = !(node instanceof AnyMessage) ? "my quiz" : mine ? "my answer" : "the remark";
  return { id, title: node.title, intro: `About ${what} “${node.title}”: ` };
}

/** A message in a discussion (`on`: one of its messages, or itself), or a new one about a node. */
export async function writeMessage(
  text: string,
  where: { on: Node } | { about: string },
): Promise<Node | undefined> {
  const { workspace } = useWiki.getState();
  if (!workspace) throw new Error("No wiki open.");
  const discussion = "on" in where ? discussionOf(where.on) : undefined;
  const path = discussion ? `${discussion.path}/index.md` : null;
  const doc = path
    ? readDiscussion(workspace, path)
    : newConversation(text, "about" in where ? { about: where.about } : {});
  const answered = "on" in where && where.on instanceof AnyMessage ? where.on.id : undefined;
  const parent = answered ?? latestOf(threadOf(doc))?.id ?? null;
  const message = newMessage("user", text, { parent });
  await saveMessages({ path, doc }, [message]);
  return workspace.repository.get(message.meta!.id!);
}

/**
 * Answers a flashcard: Eugenia judges the answer. Without her, or when she cannot, the user grades
 * it. Returns what was recorded: the answer, or what is left to say.
 */
export async function answerFlashcard(
  app: GraphApp,
  flashcard: WikiNode,
  answer: string,
  { signal, show }: { signal: AbortSignal; show(text: string): void },
): Promise<Node | string | undefined> {
  const content = await loadCard(flashcard);
  const byUser = (): void => app.setGrading({ card: flashcard.id, answer, content });
  if (!app.ai || answer === "") {
    byUser();
    return undefined;
  }
  show("Eugenia reads your answer…");
  try {
    const judged = await judgeAnswer(flashcard, content, answer, signal);
    signal.throwIfAborted();
    const id = await recordAnswer(flashcard, content, { answer, ...judged, self: false });
    return app.repository.get(id);
  } catch (error) {
    signal.throwIfAborted();
    byUser();
    return `${error instanceof Error ? error.message : String(error)} Grade your answer yourself.`;
  }
}
