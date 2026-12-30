/**
 * Indexing a reference (§8.6): a model (Mistral, from Ministral to Mistral Large) reads its whole
 * text once and describes it as a tree of sections, stored like the wiki in the `_index/` folder of
 * the reference. Eugenia then reads this tree at low cost, even with a smaller model, instead of
 * the reference.
 *
 * The tree is made by MooD. Eugenia then asks, in **a separate request**, for the knowledge worth
 * extracting from each section, with a first flashcard.
 */
import { z } from "zod";
import type { KnowledgeCandidate, KnowledgeNode } from "@openeugenia/core";
import { outlineByAi, type Outline, type OutlineOptions } from "@openeugenia/mood";
import { backedBy } from "@openeugenia/mood/text";
import { AIError, aiOf, isAbortError } from "../providers.ts";
import { systemPrompt, withSignal, type TaskContext } from "./context.ts";

export const IndexProposalsSchema = z.object({
  knowledge: z.array(
    z.object({
      section: z.number(),
      title: z.string(),
      statement: z.string(),
      question: z.string(),
      answer: z.string(),
    }),
  ),
});

export interface IndexSourceInput {
  title: string;
  /** Text of the reference: its record, then its content in Markdown. */
  text: string;
}

export interface IndexProgress {
  /** Parts read so far, out of the total (which grows if a part has to be split). */
  done: number;
  total: number;
  /** What follows the reading: gathering the topics of the parts, choosing the knowledge. */
  step?: "gathering" | "proposing";
}

export interface IndexSourceOptions extends Omit<OutlineOptions, "signal" | "onProgress"> {
  /** Longest descriptions sent in a request for the knowledge, in characters (default: 30,000). */
  batchSize?: number;
  onProgress?(progress: IndexProgress): void;
}

export interface IndexedSource {
  root: KnowledgeNode;
  /** Why the knowledge to extract is missing, or incomplete: the tree itself is complete. */
  failure?: Error;
}

/** Maximum length of an answer, in tokens. */
const MAX_TOKENS = 32_000;
/** Below this share of words found in the reference, a proposed knowledge item is dropped. */
const MIN_BACKED = 0.5;

/** The tree of a reference, with the knowledge to extract from each of its sections. */
export async function indexSource(
  context: TaskContext,
  input: IndexSourceInput,
  { batchSize = 30_000, onProgress, ...options }: IndexSourceOptions = {},
): Promise<IndexedSource> {
  const read = { done: 0, total: 0 };
  const provider = aiOf(context.provider, { effort: "high", maxTokens: MAX_TOKENS });
  const outline = await outlineByAi(
    provider,
    input,
    withSignal(context, {
      ...options,
      onProgress: ({ done, total, gathering }) => {
        Object.assign(read, { done, total });
        onProgress?.(gathering ? { ...read, step: "gathering" } : { ...read });
      },
    } satisfies OutlineOptions),
  );
  onProgress?.({ ...read, step: "proposing" });
  const root = knowledgeNode(outline);
  try {
    await proposeFromSections(context, input, root, batchSize);
    return { root };
  } catch (error) {
    if (isAbortError(error)) throw error;
    // The tree took minutes to make: it is not lost with the second request.
    return { root, failure: error instanceof Error ? error : new Error(String(error)) };
  }
}

const knowledgeNode = ({ title, description, children }: Outline): KnowledgeNode => ({
  name: title,
  description,
  knowledge: [],
  children: children.map(knowledgeNode),
});

interface NumberedSection {
  node: KnowledgeNode;
  /** What the model reads: number, title, place, description. */
  text: string;
}

/** Adds to each section the knowledge that the model proposes to extract from it. */
async function proposeFromSections(
  context: TaskContext,
  input: IndexSourceInput,
  root: KnowledgeNode,
  batchSize: number,
): Promise<void> {
  const sections: NumberedSection[] = [];
  const visit = (node: KnowledgeNode, path: readonly string[]): void => {
    const place = path.length > 0 ? `\nIn: ${path.join(" › ")}` : "";
    const text = `### ${sections.length + 1}. ${node.name}${place}\n${node.description}`;
    sections.push({ node, text });
    for (const child of node.children) visit(child, [...path, node.name]);
  };
  visit(root, []);

  const backed = backedBy(input.text);
  const proposed = new Map<string, string>();
  const ask = async (batch: readonly NumberedSection[], part?: string): Promise<void> => {
    let answer: z.infer<typeof IndexProposalsSchema>;
    try {
      answer = await context.provider.json(
        withSignal(context, {
          system: systemPrompt(context, "propose"),
          messages: [
            {
              role: "user" as const,
              content: [
                `<title>${input.title}</title>`,
                ...(part ? [`<part>${part}</part>`] : []),
                ...(proposed.size > 0
                  ? [`<proposed>\n${[...proposed.values()].join("\n")}\n</proposed>`]
                  : []),
                `<sections>\n${batch.map((s) => s.text).join("\n\n")}\n</sections>`,
              ].join("\n"),
            },
          ],
          schema: IndexProposalsSchema,
          name: "knowledge",
          maxTokens: MAX_TOKENS,
          // The model may think for minutes: the answer is streamed.
          stream: true,
          effort: "medium" as const,
        }),
      );
    } catch (error) {
      const isCut = error instanceof AIError && error.kind === "invalid_output";
      if (!isCut || batch.length === 1) throw error;
      // Too much to propose at once: two halves, one after the other.
      const middle = Math.ceil(batch.length / 2);
      const prefix = part ? `${part}, ` : "";
      await ask(batch.slice(0, middle), `${prefix}1 of 2`);
      await ask(batch.slice(middle), `${prefix}2 of 2`);
      return;
    }
    for (const { section, ...candidate } of answer.knowledge) {
      const target = sections[section - 1];
      // Only for the sections of this request, and what the reference says.
      if (!target || !batch.includes(target) || !isBacked(candidate)) continue;
      const key = candidate.statement
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim();
      if (key === "" || proposed.has(key)) continue;
      proposed.set(key, `- ${candidate.title}`);
      target.node.knowledge = [...(target.node.knowledge ?? []), candidate];
    }
  };
  const isBacked = ({ statement, answer }: KnowledgeCandidate): boolean =>
    backed(`${statement} ${answer}`) >= MIN_BACKED;

  // Nothing is said in a section without a description: it only groups others.
  const described = sections.filter(({ node }) => node.description !== "");
  const batches = batchesOf(described, batchSize);
  for (const [i, batch] of batches.entries())
    await ask(batch, batches.length > 1 ? `${i + 1} of ${batches.length}` : undefined);
}

function batchesOf(sections: readonly NumberedSection[], size: number): NumberedSection[][] {
  const batches: NumberedSection[][] = [];
  let length = 0;
  for (const section of sections) {
    const batch = batches.at(-1);
    if (!batch || length + section.text.length > size) {
      batches.push([section]);
      length = section.text.length;
    } else {
      batch.push(section);
      length += section.text.length;
    }
  }
  return batches;
}
