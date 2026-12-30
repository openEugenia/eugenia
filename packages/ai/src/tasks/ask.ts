/**
 * Questions about the wiki (§8.5): Eugenia answers from what a search found, and only from that,
 * citing it. The search is the one of MooD, over the common hierarchy (see `wikiReader`).
 */
import { excerpt, systemPrompt, withSignal, type TaskContext } from "./context.ts";

/** Element read by Eugenia: the knowledge that her answer is based on. */
export interface KnowledgeExcerpt {
  id: string;
  title: string;
  /** category, knowledge, reference, section (of a reference index), discussion… */
  type: string;
  /** Titles of the enclosing elements, from the root. */
  path: string[];
  content: string;
}

/** One element read, for Eugenia: title, type, place in the hierarchy, content. */
export function knowledgeBlock(k: KnowledgeExcerpt): string {
  const where = k.path.length > 0 ? `\nIn: ${k.path.join(" › ")}` : "";
  return `### ${k.title} (${k.type}, ${k.id})${where}\n${excerpt(k.content, 6000)}`;
}

/** Eugenia's answer to a question, piece by piece, from the knowledge that a search found. */
export function streamAnswer(
  context: TaskContext,
  input: { question: string; knowledge: readonly KnowledgeExcerpt[] },
): AsyncIterable<string> {
  const read = input.knowledge.map(knowledgeBlock).join("\n\n");
  return context.provider.stream(
    withSignal(context, {
      system: systemPrompt(context, "ask"),
      messages: [
        {
          role: "user" as const,
          content: [
            `<question>\n${input.question}\n</question>`,
            `<read>\n${read || "(nothing found in the wiki)"}\n</read>`,
          ].join("\n"),
        },
      ],
      effort: "medium" as const,
    }),
  );
}
