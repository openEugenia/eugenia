/**
 * Reads a wiki written in format 2, the one of Eugenia before MooD, to convert it (see
 * `migration/index.ts`). The rest of Eugenia only knows the current format.
 */
import { MarkdownDocument } from "@openeugenia/mood";
import {
  basename,
  base64ToBytes,
  dirname,
  gitBlobSha,
  humanize,
  isReservedName,
  isUnder,
  joinPath,
  markdownToText,
  shortSha,
} from "@openeugenia/mood/text";
import { parseFlashcardBody } from "../bodies.ts";
import type { WikiConfig } from "../config.ts";
import type { RepoFile } from "../types.ts";

export type Attributes = Readonly<Record<string, unknown>>;

export const text = (value: unknown): string | undefined => {
  const string = typeof value === "number" ? String(value) : value;
  return typeof string === "string" && string.trim() !== "" ? string.trim() : undefined;
};
export const number = (value: unknown): number | undefined => {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
};
export const texts = (value: unknown): string[] =>
  (Array.isArray(value) ? value : [value]).flatMap((item) => text(item) ?? []);

export interface Page {
  /** Folder of the page. */
  dir: string;
  space: "wiki" | "library";
  type: "category" | "knowledge" | "flashcard" | "source" | "library";
  /** Empty if the file has none. */
  id: string;
  title: string;
  data: Attributes;
  body: string;
  /** Problem of its frontmatter. */
  error?: string;
  /** A folder that contains pages, but has no `index.md`. */
  virtual: boolean;
  /** SHA of its `index.md`. */
  sha: string;
  parent: Page | null;
  children: Page[];
  visibility: "public" | "private";
  isPublic: boolean;
}

/** The pages of the wiki and of the library, parents first. */
export async function readPages(
  config: WikiConfig,
  files: ReadonlyMap<string, RepoFile>,
  read: (path: string) => Promise<string>,
): Promise<Page[]> {
  const spaceOf = (dir: string): Page["space"] | null =>
    isUnder(config.library, dir)
      ? "library"
      : isUnder(config.discussions, dir) || !isUnder(config.root, dir)
        ? null
        : "wiki";
  const rootOf = (space: Page["space"]): string =>
    space === "library" ? config.library : config.root;

  const dirs = new Set<string>([config.root, config.library]);
  for (const path of files.keys()) {
    if (basename(path) !== "index.md") continue;
    const space = spaceOf(dirname(path));
    if (!space) continue;
    const root = rootOf(space);
    const below = root === "" ? dirname(path) : dirname(path).slice(root.length + 1);
    if (below.split("/").some(isReservedName)) continue;
    for (let dir = dirname(path); !dirs.has(dir); dir = dirname(dir)) dirs.add(dir);
  }

  const pages = new Map<string, Page>();
  const depth = (dir: string): number => (dir === "" ? 0 : dir.split("/").length);
  for (const dir of [...dirs].sort((a, b) => depth(a) - depth(b) || a.localeCompare(b))) {
    const file = files.get(joinPath(dir, "index.md"));
    const written = file && (await read(file.path)).replace(/^\uFEFF/, "");
    const document = written === undefined ? undefined : MarkdownDocument.parse(written);
    // (A page with no frontmatter at all is only a text.)
    const error = document?.body === written ? undefined : document?.error;
    const data = document?.data ?? {};
    const space = dir === config.library ? "library" : spaceOf(dir)!;
    const isRoot = dir === rootOf(space);
    const parent = isRoot ? null : pages.get(dirname(dir))!;
    const type = text(data.type);
    const visibility =
      data.visibility === "public" || data.visibility === "private"
        ? data.visibility
        : (parent?.visibility ?? config.default_visibility);
    const page: Page = {
      dir,
      space,
      type: isRoot
        ? space === "library"
          ? "library"
          : "category"
        : space === "library"
          ? "source"
          : type === "knowledge" || type === "flashcard"
            ? type
            : "category",
      id: text(data.id) ?? "",
      title:
        text(data.title) ??
        (isRoot ? (space === "library" ? "Library" : config.title) : humanize(basename(dir))),
      data,
      body: document?.content ?? "",
      ...(error ? { error } : {}),
      virtual: !file,
      sha: file?.sha ?? "",
      parent,
      children: [],
      visibility,
      // The library is only a place: each source has its own visibility.
      isPublic:
        (isRoot && space === "library") || (visibility === "public" && (parent?.isPublic ?? true)),
    };
    pages.set(dir, page);
    parent?.children.push(page);
  }
  return [...pages.values()];
}

// ---------------------------------------------------------------------------
// Discussions
// ---------------------------------------------------------------------------

export interface OldMessage {
  /** Its own file, in a conversation; otherwise, it is a part of the file of the discussion. */
  file?: string;
  id?: string;
  /** Identifier of the message it answers, for a message in its own file. */
  parent?: string;
  author: "user" | "ai";
  at: string | undefined;
  body: string;
  meta: Attributes;
}

export interface OldDiscussion {
  /** `<name>.md`, or `<name>/index.md`. */
  path: string;
  name: string;
  data: Attributes;
  error?: string;
  messages: OldMessage[];
}

const HEADER = /^##\s+(user|eugenia)\s+[·•|—–-]\s+(\S+)\s*$/i;
const ESCAPED_HEADER = /^\\(##\s+(?:user|eugenia)\s+[·•|—–-]\s+\S+\s*)$/i;
const META = /^\s*<!--\s*eugenia:\s*([\s\S]*?)\s*-->\s*$/;

const authorOf = (value: unknown): "user" | "ai" =>
  String(value).toLowerCase() === "eugenia" ? "ai" : "user";

function messagesIn(body: string): OldMessage[] {
  const parts: { author: "user" | "ai"; at: string; lines: string[] }[] = [];
  for (const line of body.split(/\r?\n/)) {
    const header = HEADER.exec(line);
    if (header) parts.push({ author: authorOf(header[1]), at: header[2]!, lines: [] });
    else parts.at(-1)?.lines.push(line);
  }
  return parts.map(({ author, at, lines }) => {
    while (lines.length > 0 && lines[0]!.trim() === "") lines.shift();
    let meta: Attributes = {};
    const comment = META.exec(lines[0] ?? "");
    if (comment) {
      try {
        const value: unknown = JSON.parse(comment[1]!);
        if (value && typeof value === "object" && !Array.isArray(value)) {
          meta = value as Attributes;
          lines.shift();
        }
      } catch {
        // Not a comment of Eugenia: it stays in the text.
      }
    }
    const text = lines.map((l) => l.replace(ESCAPED_HEADER, "$1")).join("\n");
    return { author, at, body: text.trim(), meta };
  });
}

/** The discussions, the oldest first: a file each, or a folder with a file for each message. */
export async function readDiscussions(
  folder: string,
  files: ReadonlyMap<string, RepoFile>,
  read: (path: string) => Promise<string>,
): Promise<OldDiscussion[]> {
  const found = new Map<string, { path: string; messages: string[] }>();
  for (const path of files.keys()) {
    if (!path.endsWith(".md") || path === folder || !isUnder(folder, path)) continue;
    const parts = path.slice(folder.length + 1).split("/");
    if (parts.length > 2 || parts.some(isReservedName)) continue;
    const name = parts.length === 1 ? parts[0]!.slice(0, -3) : parts[0]!;
    const key = parts.length === 1 ? parts[0]! : `${name}/`;
    const entry = found.get(key) ?? { path: "", messages: [] };
    if (parts.length === 1 || parts[1] === "index.md") entry.path = path;
    else entry.messages.push(path);
    found.set(key, entry);
  }
  const out: OldDiscussion[] = [];
  for (const [key, { path, messages }] of [...found].sort(([a], [b]) => a.localeCompare(b))) {
    if (path === "") continue; // messages without their discussion: attached files
    const { data, content, error } = MarkdownDocument.parse(await read(path));
    const own: OldMessage[] = [];
    for (const file of messages.sort()) {
      const { data, content } = MarkdownDocument.parse(await read(file));
      const { type: _type, id, author, parent, created, ...meta } = data;
      const [ownId, answered] = [text(id), text(parent)];
      own.push({
        file,
        ...(ownId ? { id: ownId } : {}),
        ...(answered ? { parent: answered } : {}),
        author: authorOf(author),
        at: text(created),
        body: content,
        meta,
      });
    }
    // An identifier tells when it was made, to the millisecond. (The files are in order already.)
    if (own.every((m) => m.id)) own.sort((a, b) => (a.id! < b.id! ? -1 : 1));
    out.push({
      path,
      name: key.replace(/\.md$|\/$/, ""),
      data,
      ...(error ? { error } : {}),
      messages: [...messagesIn(content), ...own],
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// What is derived from the pages
// ---------------------------------------------------------------------------

/** The body of a page of an index: what the source says there, then the knowledge to extract. */
export function splitIndexBody(body: string): {
  description: string;
  /** As written, without its heading. */
  proposals: string;
  statements: string[];
} {
  const lines = body.split(/\r?\n/);
  const at = lines.findIndex((line) => /^##\s+Knowledge to extract\s*$/i.test(line.trim()));
  if (at < 0) return { description: body.trim(), proposals: "", statements: [] };
  const proposals = lines.slice(at + 1).join("\n");
  return {
    description: lines.slice(0, at).join("\n").trim(),
    proposals: proposals.trim(),
    statements: proposals
      .split(/^###\s+.+$/m)
      .slice(1)
      .map((part) =>
        part.replace(/^\s*[-*]\s*(Question|Expected answer|Answer)\s*:.*$/gim, "").trim(),
      )
      .filter((statement) => statement !== ""),
  };
}

export interface OldVector {
  model: string;
  sha: string;
  generated: string | undefined;
  vector: number[];
}

/** The vectors of an embedding file, by key (`""` for the one of a page). Unreadable: none. */
export function readVectors(json: string): Map<string, OldVector> {
  const out = new Map<string, OldVector>();
  try {
    const data = JSON.parse(json) as Record<string, unknown>;
    const items = Array.isArray(data.items) ? (data.items as Attributes[]) : [data];
    for (const item of items) {
      const [model, sha, scale] = [text(data.model), text(item.text_sha), number(item.scale)];
      if (!model || !sha || scale === undefined || typeof item.vector !== "string") continue;
      const numbers = new Int8Array(base64ToBytes(item.vector).slice().buffer);
      out.set(text(item.key) ?? "", {
        model,
        sha,
        generated: text(data.generated),
        vector: Array.from(numbers, (n) => n * scale),
      });
    }
  } catch {
    // Computed again when it is needed.
  }
  return out;
}

const MAX_EMBEDDED = 16_000;
const joined = (parts: readonly string[], separator = "\n\n"): string =>
  parts.filter((part) => part.trim() !== "").join(separator);
const print = async (content: string): Promise<string> => shortSha(await gitBlobSha(content));

/** Fingerprint of the text whose meaning the embedding of a page holds. */
export function embeddedSha(page: Page): Promise<string> {
  const { data, body, type, title } = page;
  const [authors, tags] = [texts(data.authors), texts(data.tags)];
  const card = parseFlashcardBody(body);
  const content =
    type === "flashcard"
      ? joined(
          [card.preamble, card.knowledge, card.question, card.answer, card.others].map((part) =>
            markdownToText(part ?? "").trim(),
          ),
        )
      : markdownToText(body).trim();
  const head = [
    title,
    ...(authors.length > 0 ? [`Authors: ${authors.join(", ")}`] : []),
    ...(tags.length > 0 ? [`Tags: ${tags.join(", ")}`] : []),
  ].join("\n");
  return print(joined([head, content]).trim().slice(0, MAX_EMBEDDED));
}

/** The same, for a section: `path` holds the titles from the source to the section. */
export const embeddedSectionSha = (
  path: readonly string[],
  description: string,
  statements: readonly string[],
): Promise<string> =>
  print(joined([path.join(" › "), description, ...statements]).slice(0, MAX_EMBEDDED));

/** Fingerprint of the text that the index of a source was made from. */
export function indexedSha(source: Page): Promise<string> {
  const authors = texts(source.data.authors);
  const published = text(source.data.published);
  const head = [
    `# ${source.title}`,
    ...(authors.length > 0 ? [`Authors: ${authors.join(", ")}`] : []),
    ...(published ? [`Published: ${published}`] : []),
  ].join("\n");
  return print(`${head}\n\n${source.body.trim()}`.trim());
}

export type Audience = "private" | "public";
export const summaryFile = (dir: string, audience: Audience): string =>
  joinPath(dir, audience === "public" ? "_summary.public.md" : "_summary.md");

/** True if the description of a page was made from what it contains now. */
export function isSummaryCurrent(
  page: Page,
  audience: Audience,
  sources: unknown,
  files: ReadonlyMap<string, RepoFile>,
): boolean {
  const seen = (p: Page): boolean => audience === "private" || p.isPublic;
  const summed = (p: Page): boolean => p.type === "category" && seen(p) && p.children.some(seen);
  if (!summed(page) || !sources || typeof sources !== "object") return false;
  const now = new Map<string, string>([[page.id, page.sha]]);
  for (const child of page.children.filter(seen)) {
    const summary = files.get(summaryFile(child.dir, audience))?.sha;
    now.set(child.id, (summed(child) && summary) || child.sha || summary || "");
  }
  const stored = Object.entries(sources as Attributes);
  return (
    stored.length === [...now.values()].filter((sha) => sha !== "").length &&
    stored.every(([id, sha]) => {
      const short = String(sha).toLowerCase();
      return short.length >= 4 && (now.get(id) ?? "").startsWith(short);
    })
  );
}
