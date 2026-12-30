/**
 * Fields of the pages (`index.md`): categories, knowledge items, flashcards and references. The files
 * follow the classes of `classes.ts`; the app reads them with the names of this module.
 */
import { Category, Flashcard, Knowledge, Reference, type Citation } from "./classes.ts";
import { asNumber, asString, asStringArray, parseDocument } from "./frontmatter.ts";
import { knowledgeStatement, parseFlashcardBody } from "./bodies.ts";
import { firstParagraph, markdownToText, truncate } from "./text.ts";
import {
  type PageType,
  type ReferenceKind,
  type CitedReference,
  type Visibility,
} from "./types.ts";

export interface PageFields {
  id: string;
  /** Any type, as written. */
  type: string;
  title: string;
  visibility?: Visibility;
  created?: string;
  updated?: string;
  tags?: string[];
  order?: number;
  /** Knowledge: cited references. */
  sources?: CitedReference[];
  /** Knowledge: reference or discussion it was extracted from. */
  extracted_from?: string;
  /** Reference: kind (book, article, website…). */
  kind?: ReferenceKind;
  /** Reference: authors. */
  authors?: string[];
  /** Reference: URL. */
  url?: string;
  /** Reference: publication date or year (free text). */
  published?: string;
  /** Reference: attached personal file (PDF…), in the page folder, never published. */
  file?: string;
  /** Reference: wiki category it is filed in (identifier), in the common hierarchy. */
  category?: string;
}

export interface PageDocument {
  fields: PageFields;
  body: string;
  error?: string;
}

/** Class of the pages of each type. */
export const PAGE_CLASSES = {
  category: Category,
  knowledge: Knowledge,
  flashcard: Flashcard,
  reference: Reference,
} as const satisfies Record<PageType, unknown>;

export function parseVisibility(value: unknown): Visibility | undefined {
  return value === "public" || value === "private" ? value : undefined;
}

const KINDS = Reference.schema.shape.kind.unwrap();

function readCitations(value: unknown): CitedReference[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): CitedReference[] => {
    if (typeof item === "string") return [{ ref: item }];
    if (!item || typeof item !== "object") return [];
    const o = item as Record<string, unknown>;
    const source: CitedReference = {};
    const ref = asString(o.reference)?.trim();
    const locator = asString(o.locator)?.trim();
    const description = asString(o.description);
    const url = asString(o.url);
    if (ref) source.ref = ref;
    if (locator) source.locator = locator;
    if (description) source.description = description;
    if (url) source.url = url;
    return ref || description || url ? [source] : [];
  });
}

/** Fields of a page from its frontmatter; what cannot be read is left out. */
export function readFields(data: Readonly<Record<string, unknown>>): PageFields {
  const type = asString(data.type)?.trim() ?? "";
  const kind = KINDS.safeParse(data.kind);
  const tags = asStringArray(data.tags);
  const authors = asStringArray(data.authors);
  const sources = readCitations(data.references);
  const fields: Partial<PageFields> & Pick<PageFields, "id" | "type" | "title"> = {
    id: asString(data.id)?.trim() ?? "",
    type,
    title: asString(data.title)?.trim() ?? "",
  };
  const optional: { [K in keyof PageFields]?: PageFields[K] | undefined } = {
    visibility: parseVisibility(data.visibility),
    created: asString(data.created_at),
    updated: asString(data.modified_at),
    tags: tags.length > 0 ? tags : undefined,
    order: asNumber(data.order),
    sources: sources.length > 0 ? sources : undefined,
    extracted_from: asString(data.extracted_from),
    kind: kind.success ? kind.data : undefined,
    authors: authors.length > 0 ? authors : undefined,
    url: asString(data.url),
    published: asString(data.published_at),
    file: asString(data.file),
    category: asString(data.category)?.trim(),
  };
  const known = Object.entries(optional).filter(([, value]) => value !== undefined && value !== "");
  return Object.assign(fields, Object.fromEntries(known));
}

/** Attributes of the frontmatter for fields of a page; `undefined` and empty ones are removed. */
export function attributesOf(fields: {
  [K in keyof PageFields]?: PageFields[K] | undefined | null;
}): {
  [key: string]: unknown;
} {
  const names: Partial<Record<keyof PageFields, string>> = {
    published: "published_at",
    sources: "references",
  };
  return Object.fromEntries(
    Object.entries(fields).map(([key, value]) => {
      const isEmpty = value === null || value === "" || (Array.isArray(value) && !value.length);
      const written =
        key === "sources" && value ? (value as CitedReference[]).map(citationOf) : value;
      return [names[key as keyof PageFields] ?? key, isEmpty ? undefined : written];
    }),
  );
}

function citationOf({ ref, locator, description, url }: CitedReference): Citation {
  if (ref && !locator && !description && !url) return ref;
  return {
    ...(ref ? { reference: ref } : {}),
    ...(locator ? { locator } : {}),
    ...(description ? { description } : {}),
    ...(url ? { url } : {}),
  };
}

export function parsePage(text: string): PageDocument {
  const { data, body, error } = parseDocument(text);
  return { fields: readFields(data), body, ...(error ? { error } : {}) };
}

/** Label of what a knowledge item cites outside the library. */
export function citedReferenceLabel(s: CitedReference): string {
  return s.description || s.url || s.ref || "";
}

export const DESCRIPTION_LENGTH = 220;

/**
 * Short description of a page: statement of a knowledge item, question of a flashcard,
 * first paragraph otherwise.
 */
export function shortDescription(type: string, body: string): string | undefined {
  let text: string;
  if (type === "flashcard") {
    const { question, knowledge = "" } = parseFlashcardBody(body);
    text = markdownToText(question || knowledge);
  } else if (type === "knowledge") text = markdownToText(knowledgeStatement(body));
  else text = firstParagraph(body);
  return truncate(text, DESCRIPTION_LENGTH) || undefined;
}
