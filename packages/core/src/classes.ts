/**
 * The classes of Eugenia, on top of those of MooD (https://github.com/openEugenia/MooD): a wiki is
 * a MooD repository whose nodes have these classes.
 *
 * Their attributes are the keys of the frontmatter; `docs/format.md` describes the files.
 */
import { z } from "zod";
import * as mood from "@openeugenia/mood";
import { idOf, Library, Node, type NodeClass, type Style } from "@openeugenia/mood";
import { parseFlashcardBody, parseKnowledgeBody } from "./bodies.ts";
import { fileStamp, slugify, uniqueName } from "./text.ts";

/** A question on the knowledge item that contains it, and the expected answer. */
export class Flashcard extends Node {
  static override type = "flashcard";
  /** It repeats its knowledge item. */
  static override searched = false;
  static override children: NodeClass[] = [];
  static override style: Style = {
    color: "light-dark(#1baf7a, #199e70)",
    shape: "slip",
    field: "Your answer",
  };
  static override template = "## Question\n\n\n\n## Expected answer\n";
  static override order_by = "order";
  static override schema = Node.schema.extend({
    order: z.number().optional(),
  });
  declare attributes: z.infer<typeof Flashcard.schema>;

  get question(): string {
    return parseFlashcardBody(this.content).question;
  }

  get expected_answer(): string {
    return parseFlashcardBody(this.content).answer;
  }

  override rules(): string[] {
    return [
      ...super.rules(),
      ...(this.question ? [] : ["A flashcard has a “Question” section."]),
      ...(this.expected_answer ? [] : ["A flashcard has an “Expected answer” section."]),
    ];
  }
}

/** A document of the library, filed in a category of the wiki. */
export class Reference extends mood.Reference {
  static override type = "reference";
  static override record: readonly string[] = [...mood.Reference.record, "category"];
  static override local: readonly string[] = [...mood.Reference.local, "category"];
  static override schema = mood.Reference.schema.extend({
    /** Without it, the reference is at the root of the wiki. */
    category: idOf("category").optional(),
  });
  declare attributes: z.infer<typeof Reference.schema>;
}

/**
 * What a knowledge item relies on: a reference of the library, with the place where it says it
 * (page, chapter, time), or something that is not in the library.
 */
export const Citation = z.union([
  idOf(mood.Reference),
  z.object({
    reference: idOf(mood.Reference).optional(),
    locator: z.string().optional(),
    description: z.string().optional(),
    url: z.string().optional(),
  }),
]);
export type Citation = z.infer<typeof Citation>;

/** A simple and precise statement, understandable alone. Its bold part is what to remember. */
export class Knowledge extends Node {
  static override type = "knowledge";
  static override children: NodeClass[] = [Flashcard];
  static override style: Style = {
    color: "light-dark(#eb6834, #d95926)",
    label: "Knowledge item",
  };
  static override order_by = "order";
  static override schema = Node.schema.extend({
    order: z.number().optional(),
    references: z.array(Citation).optional(),
    /** The reference or the discussion it was extracted from. */
    extracted_from: idOf(Node).optional(),
  });
  declare attributes: z.infer<typeof Knowledge.schema>;

  /** The text before the first heading; what follows are notes. */
  get statement(): string {
    return parseKnowledgeBody(this.content).statement;
  }

  override rules(): string[] {
    return this.statement ? super.rules() : [...super.rules(), "A knowledge item has a statement."];
  }
}

/** A subject. Its description sums up what it contains. */
export class Category extends Node {
  static override type = "category";
  static override children: NodeClass[] = [Category, Knowledge];
  static override style: Style = {
    color: "light-dark(#2a78d6, #3987e5)",
    shape: "folder",
    plural: "Categories",
  };
  static override described_from = "children" as const;
  static override order_by = "order";
  static override schema = Node.schema.extend({
    order: z.number().optional(),
  });
  declare attributes: z.infer<typeof Category.schema>;
}

/** A message. Those of a quiz say which flashcard they are about, and how good the answer was. */
export class Message extends mood.Message {
  static override type = "message";
  static override schema = mood.Message.schema.extend({
    kind: z.enum(["question", "feedback", "summary"]).optional(),
    /** The flashcard of a question and of the feedback on its answer. (It may be deleted since.) */
    flashcard: z.string().optional(),
    /** How good the answer was, from 0 to 1: mastery is computed from it. */
    score: z.number().min(0).max(1).optional(),
    /** The user gave the score. */
    self_assessed: z.boolean().optional(),
  });
  declare attributes: z.infer<typeof Message.schema>;
}

/** The folder of a discussion starts with its date: `2026-11-17-1030-the-black-moon`. */
function datedName(title: string, taken: ReadonlySet<string>, date = new Date()): string {
  return uniqueName(`${fileStamp(date)}-${slugify(title, 40)}`, taken);
}

/** A discussion with Eugenia, a question on a part of the wiki, or a quick note. */
export class Discussion extends mood.Discussion {
  static override type = "discussion";
  static override folder_name = datedName;
  static override schema = mood.Discussion.schema.extend({
    kind: z.enum(["question", "note"]).optional(),
    /** What Eugenia reads to answer, if it is not the tree of the node being discussed. */
    scope: idOf(Node).optional(),
  });
  declare attributes: z.infer<typeof Discussion.schema>;

  /** Its folder keeps the date it started. */
  override rename(title: string): this {
    return this.update({ title } as Partial<this["attributes"]>);
  }
}

/** A review of flashcards: the trace that mastery is computed from. */
export class Quiz extends mood.Discussion {
  static override type = "quiz";
  static override folder_name = datedName;
  static override style: Style = { plural: "Quizzes" };
  /** The answers of the user may be wrong. */
  static override searched = false;
  static override schema = mood.Discussion.schema.extend({
    asks: z.array(idOf(Flashcard)).optional(),
  });
  declare attributes: z.infer<typeof Quiz.schema>;

  /** For the user only, whatever its file says: it is never published. */
  override get visibility(): "private" {
    return "private";
  }

  override rename(title: string): this {
    return this.update({ title } as Partial<this["attributes"]>);
  }
}

/** Every class of a wiki, for `Repository.open()`. */
export const classes: readonly NodeClass[] = [
  Category,
  Knowledge,
  Flashcard,
  Library,
  Reference,
  Discussion,
  Quiz,
  Message,
];
