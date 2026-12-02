/**
 * Quizzes (§8.3) outside the quiz view: a flashcard answered from its card in the graph. Its
 * question, its expected answer and the knowledge it tests; the evaluation of an answer by
 * Eugenia; the answer recorded in the quiz of the day of its knowledge item (one quiz file per
 * day and per knowledge item), saved to the repository with the other discussions.
 */
import {
  discussionEntries,
  knowledgeOf,
  learningTargets,
  newDiscussionDocument,
  newDiscussionPath,
  parseDiscussion,
  parseFlashcardBody,
  parseKnowledgeBody,
  parsePage,
  writeDiscussion,
  type DiscussionDocument,
  type WikiNode,
} from "@openeugenia/core";
import { evaluateAnswer } from "@openeugenia/ai";
import { taskContext } from "./ai.ts";
import { useWiki } from "../store/wiki.ts";

export interface CardContent {
  knowledge: string;
  question: string;
  answer: string;
}

const now = (): string => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

/** Question and answer of the flashcard, statement of the knowledge it tests (its parent page). */
export async function loadCard(card: WikiNode): Promise<CardContent> {
  const workspace = useWiki.getState().workspace!;
  const parsed = parseFlashcardBody(parsePage(await workspace.readText(card.indexPath)).body);
  let knowledge = parsed.knowledge ?? "";
  const parent = knowledgeOf(workspace.tree, card);
  if (!knowledge && parent && parent.id !== card.id && !parent.virtual) {
    knowledge = parseKnowledgeBody(
      parsePage(await workspace.readText(parent.indexPath)).body,
    ).statement;
  }
  const targets = learningTargets(knowledge);
  const question = parsed.question || `Fill in: ${knowledge.replace(/\*\*[^*]+\*\*/g, "____")}`;
  const answer = parsed.answer || targets.join(", ") || knowledge;
  return { knowledge, question, answer };
}

/** An answer judged: its score (0 to 1) and the feedback on it. */
export interface Judged {
  score: number;
  feedback: string;
}

/** Eugenia compares the answer with the expected one (the content of a private card stays so). */
export async function judgeAnswer(
  card: WikiNode,
  content: CardContent,
  answer: string,
): Promise<Judged> {
  const context = await taskContext(!card.isPublic);
  const evaluation = await evaluateAnswer(context, {
    knowledge: content.knowledge,
    question: content.question,
    expected: content.answer,
    answer,
  });
  const parts = [evaluation.feedback];
  if (evaluation.missing.length) parts.push(`Missing: ${evaluation.missing.join("; ")}.`);
  if (evaluation.superfluous.length)
    parts.push(`Superfluous: ${evaluation.superfluous.join("; ")}.`);
  return { score: evaluation.score, feedback: parts.join("\n\n") };
}

export const SELF_SCORES: { score: number; label: string }[] = [
  { score: 0, label: "to review" },
  { score: 0.5, label: "partly" },
  { score: 1, label: "known" },
];

/** The feedback of a self-assessment, as in the quiz view. */
export function selfFeedback(score: number, content: CardContent): string {
  const label = SELF_SCORES.find((s) => s.score === score)?.label ?? String(score);
  return `Self-assessment: ${label} (expected answer: ${content.answer}).`;
}

/**
 * Records an answer to a flashcard in the quiz of the day of its knowledge item (created if
 * needed): its mastery follows at once.
 */
export async function recordAnswer(
  card: WikiNode,
  content: CardContent,
  entry: { answer: string; score: number; feedback: string; self: boolean },
): Promise<void> {
  const { workspace, derived, stage } = useWiki.getState();
  if (!workspace || !derived) return;
  const knowledge = knowledgeOf(workspace.tree, card) ?? card;
  const title = `Quiz — ${knowledge.title}`;
  const today = now().slice(0, 10);
  const existing = derived.discussions.find(
    (d) =>
      d.meta.kind === "quiz" &&
      d.meta.scope_node === knowledge.id &&
      d.meta.title === title &&
      d.meta.created?.slice(0, 10) === today,
  );
  let doc: DiscussionDocument;
  let path: string;
  if (existing) {
    path = existing.path;
    doc = parseDiscussion(await workspace.readText(path));
  } else {
    path = newDiscussionPath(workspace.config, title, discussionEntries(workspace));
    doc = newDiscussionDocument({ title, kind: "quiz", scopeNode: knowledge.id });
  }
  const next: DiscussionDocument = {
    ...doc,
    fields: { ...doc.fields, updated: now() },
    messages: [
      ...doc.messages,
      {
        role: "eugenia",
        timestamp: now(),
        content: content.question,
        meta: { card: card.id, role: "question" },
      },
      ...(entry.answer || !entry.self
        ? [{ role: "user" as const, timestamp: now(), content: entry.answer || "(no answer)" }]
        : []),
      {
        role: "eugenia",
        timestamp: now(),
        content: entry.feedback,
        meta: {
          card: card.id,
          role: "feedback",
          score: entry.score,
          ...(entry.self ? { self: true } : {}),
        },
      },
    ],
  };
  // Saved to the repository with the other discussions.
  await stage([writeDiscussion(path, next)], `${title} (1 answer)`);
}
