/** Text of the pages: the sections of a flashcard, the statement of a knowledge item. */
import { boldParts, markdownToText, truncate } from "./text.ts";

// ---------------------------------------------------------------------------
// Flashcards: "Question" and "Expected answer" sections
// ---------------------------------------------------------------------------

/**
 * Body of a flashcard. The tested knowledge is the parent page; format-v1 flashcards also
 * carried the statement ("Knowledge" section), read into `knowledge`.
 */
export interface FlashcardContent {
  question: string;
  answer: string;
  /** Statement (format v1, or standalone flashcard). */
  knowledge?: string;
  /** Text before the first recognized section. */
  preamble?: string;
  /** Unrecognized sections, with their heading. */
  others?: string;
}

export const FLASHCARD_HEADINGS = {
  knowledge: "Knowledge",
  question: "Question",
  answer: "Expected answer",
} as const;

function normalizeHeading(heading: string): string {
  return heading
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Recognized headings, normalized. The French ones are read for wikis written in French. */
const HEADING_ALIASES: Record<string, keyof typeof FLASHCARD_HEADINGS> = {
  knowledge: "knowledge",
  "atomic knowledge": "knowledge",
  statement: "knowledge",
  question: "question",
  "expected answer": "answer",
  answer: "answer",
  connaissance: "knowledge",
  "connaissance atomique": "knowledge",
  enonce: "knowledge",
  "reponse attendue": "answer",
  reponse: "answer",
};

export function parseFlashcardBody(body: string): FlashcardContent {
  const lines = body.split(/\r?\n/);
  const sections: Record<"knowledge" | "question" | "answer", string[]> = {
    knowledge: [],
    question: [],
    answer: [],
  };
  const preamble: string[] = [];
  const others: string[] = [];
  let current: "knowledge" | "question" | "answer" | "other" | "preamble" = "preamble";
  let inFence = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    const heading = inFence ? null : /^##\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      const key = HEADING_ALIASES[normalizeHeading(heading[1]!)];
      if (key && sections[key].length === 0) {
        current = key;
        continue;
      }
      current = "other";
      others.push(line);
      continue;
    }
    if (current === "preamble") preamble.push(line);
    else if (current === "other") others.push(line);
    else sections[current].push(line);
  }
  const join = (l: string[]): string => l.join("\n").trim();
  const content: FlashcardContent = {
    question: join(sections.question),
    answer: join(sections.answer),
  };
  const knowledge = join(sections.knowledge);
  if (knowledge) content.knowledge = knowledge;
  const pre = join(preamble);
  if (pre) content.preamble = pre;
  const other = join(others);
  if (other) content.others = other;
  return content;
}

export function serializeFlashcardBody(content: FlashcardContent): string {
  const parts: string[] = [];
  if (content.preamble?.trim()) parts.push(content.preamble.trim());
  if (content.knowledge?.trim()) {
    parts.push(`## ${FLASHCARD_HEADINGS.knowledge}\n${content.knowledge.trim()}`);
  }
  parts.push(`## ${FLASHCARD_HEADINGS.question}\n${content.question.trim()}`);
  parts.push(`## ${FLASHCARD_HEADINGS.answer}\n${content.answer.trim()}`);
  if (content.others?.trim()) parts.push(content.others.trim());
  return parts.join("\n\n") + "\n";
}

/** Title of a flashcard, taken from its question. */
export function flashcardTitle(question: string, max = 80): string {
  const text = markdownToText(question).replace(/\s+/g, " ").trim();
  return truncate(text, max) || "Flashcard";
}

// ---------------------------------------------------------------------------
// Atomic knowledge: the statement is the page body
// ---------------------------------------------------------------------------

export interface KnowledgeContent {
  /** Self-contained statement; the bold part is the learning target. */
  statement: string;
  /** Free sections following the statement (`## Notes`…), with their heading. */
  notes?: string;
}

/** Body of a knowledge item: the statement, then optional free sections. */
export function parseKnowledgeBody(body: string): KnowledgeContent {
  const lines = body.split(/\r?\n/);
  let inFence = false;
  let at = lines.length;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i]!)) inFence = !inFence;
    if (!inFence && /^##\s+\S/.test(lines[i]!)) {
      at = i;
      break;
    }
  }
  const statement = lines.slice(0, at).join("\n").trim();
  const notes = lines.slice(at).join("\n").trim();
  return notes ? { statement, notes } : { statement };
}

export function serializeKnowledgeBody(content: KnowledgeContent): string {
  const parts = [content.statement.trim()];
  if (content.notes?.trim()) parts.push(content.notes.trim());
  return parts.join("\n\n") + "\n";
}

/** Statement of a knowledge item (without its notes). */
export function knowledgeStatement(body: string): string {
  return parseKnowledgeBody(body).statement;
}

/** Learning targets: bold parts of the statement. */
export function learningTargets(knowledge: string): string[] {
  return boldParts(knowledge);
}
