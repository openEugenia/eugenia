/**
 * Discussions: free discussions, questions about the tree, quizzes and quick notes. In the
 * repository, a discussion is a node, and each of its messages is a node in the message it
 * answers: a discussion can branch. The app reads one as a whole: its fields, then its messages.
 */
import {
  Discussion as MoodDiscussion,
  Message as MoodMessage,
  type Node,
  type Repository,
} from "@openeugenia/mood";
import { Discussion, Message, Quiz } from "./classes.ts";
import type { WikiConfig } from "./config.ts";
import { asString } from "./frontmatter.ts";
import type { WikiView } from "./operations.ts";
import { parseVisibility } from "./pages.ts";
import { changesOf } from "./repository.ts";
import {
  basename,
  dirname,
  isoTimestamp,
  isUlid,
  joinPath,
  markdownToText,
  rewriteLinksForMove,
  truncate,
  ulid,
  ulidTime,
} from "./text.ts";
import type { DiscussionKind, FileChange, Visibility } from "./types.ts";

export type DiscussionRole = "user" | "eugenia";

/** What a message holds besides its text. */
export interface MessageMeta {
  id?: string;
  /** The message it answers (none: it starts the discussion). */
  parent?: string;
  /** Elements of the wiki an answer of Eugenia relies on. */
  based_on?: string[];
  /** Quiz: what the message is, about which flashcard, and how good the answer was. */
  role?: "question" | "feedback" | "summary";
  card?: string;
  score?: number;
  /** The user gave the score. */
  self?: boolean;
}

export interface DiscussionMessage {
  role: DiscussionRole;
  /** ISO 8601 timestamp. */
  timestamp: string;
  content: string;
  meta?: MessageMeta;
}

export interface DiscussionFields {
  id: string;
  title: string;
  /** Discussion kind; absent for a free discussion. */
  kind?: Exclude<DiscussionKind, "discussion">;
  /** Page the discussion is about: the category being quizzed, the branch of a question. */
  about?: string;
  /** What Eugenia reads, if it is not the page it is about. */
  scope?: string;
  visibility?: Visibility;
  created?: string;
  updated?: string;
}

export interface DiscussionDocument {
  fields: DiscussionFields;
  messages: DiscussionMessage[];
  error?: string;
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

const indexOf = (node: Node): string => joinPath(node.path, "index.md");
const noMove = (): undefined => undefined;

/** Links are written from the folder of the message, and read from the one of the discussion. */
function withLinks(content: string, from: string, to: string): string {
  return content.includes("](") || content.includes("]:")
    ? rewriteLinksForMove(content, from, to, noMove)
    : content;
}

function readMessage(message: MoodMessage, discussion: MoodDiscussion): DiscussionMessage {
  const { created_at = "", based_on } = message.attributes;
  const meta: MessageMeta = { id: message.id };
  if (message.parent instanceof MoodMessage) meta.parent = message.parent.id;
  if (Array.isArray(based_on)) meta.based_on = based_on;
  if (message instanceof Message) {
    const { kind, flashcard, score, self_assessed } = message.attributes;
    if (kind) meta.role = kind;
    if (flashcard) meta.card = flashcard;
    if (score !== undefined) meta.score = score;
    if (self_assessed) meta.self = true;
  }
  return {
    role: message.author === "ai" ? "eugenia" : "user",
    timestamp: String(created_at),
    content: withLinks(message.content, indexOf(message), indexOf(discussion)),
    meta,
  };
}

/** When a message was written: its identifier tells it to the millisecond. */
function writtenAt(message: DiscussionMessage): number {
  const id = message.meta?.id;
  return isUlid(id) ? ulidTime(id) : Date.parse(message.timestamp) || 0;
}

/**
 * A discussion read whole. The messages of a quiz follow one another question by question; the
 * others are in the order they were written.
 */
export function discussionDocument(node: MoodDiscussion): DiscussionDocument {
  const data = node.frontmatter;
  const fields: DiscussionFields = { id: node.id, title: asString(data.title)?.trim() ?? "" };
  if (node instanceof Quiz) fields.kind = "quiz";
  else if (data.kind === "question" || data.kind === "note") fields.kind = data.kind;
  const optional = {
    about: asString(data.about),
    scope: asString(data.scope),
    visibility: parseVisibility(data.visibility),
    created: asString(data.created_at),
    updated: asString(data.modified_at),
  };
  Object.assign(fields, Object.fromEntries(Object.entries(optional).filter(([, v]) => v)));
  const messages = node
    .tree()
    .filter((n) => n instanceof MoodMessage)
    .map((message) => readMessage(message, node));
  if (fields.kind !== "quiz") messages.sort((a, b) => writtenAt(a) - writtenAt(b));
  return { fields, messages, ...(node.unreadable ? { error: node.unreadable } : {}) };
}

/** The discussion at a path (its `index.md`). */
export function readDiscussion(view: { repository: Repository }, path: string): DiscussionDocument {
  const node = view.repository.at(path);
  if (!(node instanceof MoodDiscussion)) throw new Error(`No discussion at "${path}".`);
  return discussionDocument(node);
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

export function newDiscussionDocument(input: {
  title: string;
  about?: string;
  kind?: DiscussionKind;
  scope?: string;
  now?: Date;
}): DiscussionDocument {
  const now = isoTimestamp(input.now);
  const fields: DiscussionFields = {
    id: ulid(input.now?.getTime()),
    title: input.title,
    // A discussion is personal: private by default.
    visibility: "private",
    created: now,
    updated: now,
  };
  if (input.kind && input.kind !== "discussion") fields.kind = input.kind;
  if (input.about) fields.about = input.about;
  if (input.scope) fields.scope = input.scope;
  return { fields, messages: [] };
}

/** Path of a new discussion: `<discussions>/<date>-<time>-<title>/index.md` (UTC). */
export function newDiscussionPath(
  view: { config: Pick<WikiConfig, "discussions">; files: ReadonlyMap<string, unknown> },
  title: string,
  date: Date = new Date(),
): string {
  const { discussions } = view.config;
  const taken = new Set<string>();
  for (const path of view.files.keys())
    if (path.startsWith(`${discussions}/`))
      taken.add(
        path
          .slice(discussions.length + 1)
          .split("/")[0]!
          .toLowerCase(),
      );
  return joinPath(discussions, Discussion.folder_name(title, taken, date), "index.md");
}

const attributesOfMessage = (
  message: DiscussionMessage,
): Partial<Omit<Message["attributes"], "id">> => ({
  based_on: message.meta?.based_on?.length ? message.meta.based_on : undefined,
  kind: message.meta?.role,
  flashcard: message.meta?.card,
  score: message.meta?.score,
  self_assessed: message.meta?.self ? true : undefined,
});

/**
 * Writes a discussion: a new one at `path`, or the new messages of the one that is there. Each
 * message goes in the one it answers. The links of the messages are relative to `path`.
 */
export function saveDiscussion(
  view: WikiView,
  path: string,
  doc: DiscussionDocument,
): Promise<FileChange[]> {
  const { repository, tree } = view;
  // Each message has the date it was written.
  const clock = { now: new Date(doc.fields.created ?? Date.now()) };
  return changesOf(
    repository,
    () => {
      const { id, title, kind, about = tree.rootId, scope, visibility } = doc.fields;
      const asks = [...new Set(doc.messages.flatMap((m) => m.meta?.card ?? []))];
      const own = kind === "quiz" ? { asks: asks.length > 0 ? asks : undefined } : { scope };
      let discussion = repository.at(path);
      if (!discussion) {
        const place = { id, folder: dirname(dirname(path)), name: basename(dirname(path)) };
        const known = { title, about, ...(visibility ? { visibility } : {}) };
        discussion =
          kind === "quiz"
            ? repository.add(Quiz, { ...known, ...own }, place)
            : repository.add(Discussion, { ...known, ...own, ...(kind ? { kind } : {}) }, place);
      } else if (!(discussion instanceof MoodDiscussion)) {
        throw new Error(`"${path}" is not a discussion.`);
      }
      const known = new Map(discussion.tree().map((n) => [n.id, n]));
      for (const message of threadOf(doc)) {
        clock.now = new Date(Date.parse(message.timestamp) || Date.now());
        const attributes = attributesOfMessage(message);
        const before = known.get(message.id);
        let node = before;
        if (!node) {
          const parent = (message.parent && known.get(message.parent)) || discussion;
          const author = message.role === "eugenia" ? "ai" : "user";
          const given = Object.entries(attributes).filter(([, value]) => value !== undefined);
          node = parent.add(Message, { author, ...Object.fromEntries(given) }, { id: message.id });
          known.set(message.id, node);
        }
        const content = withLinks(message.content, path, indexOf(node));
        if (!before || before.content.trim() !== content.trim()) node.write(content);
      }
      const before = discussion.attributes as Record<string, unknown>;
      const after = { title, about, visibility, ...own };
      const changed = Object.entries(after).filter(
        ([key, value]) => JSON.stringify(value) !== JSON.stringify(before[key]),
      );
      if (changed.length > 0) discussion.update(Object.fromEntries(changed));
    },
    () => clock.now,
  );
}

// ---------------------------------------------------------------------------
// The messages as a tree
// ---------------------------------------------------------------------------

/** A message in the tree of its discussion: its identifier, the one it answers (null: none). */
export interface ThreadMessage extends DiscussionMessage {
  id: string;
  parent: string | null;
}

/**
 * The messages of a discussion as a tree: each with its identifier and the message it answers
 * (null, or an unknown one: it starts the discussion, under its page).
 */
export function threadOf(doc: Pick<DiscussionDocument, "messages">): ThreadMessage[] {
  const out: ThreadMessage[] = [];
  const known = new Set<string>();
  for (const message of doc.messages) {
    const { id = ulid(), parent } = message.meta ?? {};
    out.push({ ...message, id, parent: parent && known.has(parent) ? parent : null });
    known.add(id);
  }
  return out;
}

/** From the first message down to this one: what Eugenia reads when she answers it. */
export function branchOf(thread: readonly ThreadMessage[], id: string): ThreadMessage[] {
  const byId = new Map(thread.map((m) => [m.id, m]));
  const branch: ThreadMessage[] = [];
  for (let at = byId.get(id); at; at = at.parent ? byId.get(at.parent) : undefined) {
    if (branch.includes(at)) break;
    branch.push(at);
  }
  return branch.reverse();
}

/** The last message of the newest branch below this one (none: from the start of the discussion). */
export function latestOf(
  thread: readonly ThreadMessage[],
  from: string | null = null,
): ThreadMessage | undefined {
  let at = from ? thread.find((m) => m.id === from) : undefined;
  for (let i = 0; i <= thread.length; i++) {
    const answers = thread.filter((m) => m.parent === (at?.id ?? null));
    const next = answers.at(-1);
    if (!next) break;
    at = next;
  }
  return at;
}

/** A new message: its identifier, the one it answers. */
export function newMessage(
  role: DiscussionRole,
  content: string,
  options: { parent?: string | null; meta?: MessageMeta; now?: Date } = {},
): DiscussionMessage {
  const now = options.now ?? new Date();
  return {
    role,
    timestamp: isoTimestamp(now),
    content,
    meta: {
      id: ulid(now.getTime()),
      ...(options.parent ? { parent: options.parent } : {}),
      ...options.meta,
    },
  };
}

// ---------------------------------------------------------------------------
// Quizzes
// ---------------------------------------------------------------------------

/** Evaluation recorded in a quiz: the review trace of a flashcard. */
export interface QuizEvent {
  card: string;
  score: number;
  /** ISO timestamp of the feedback message. */
  at: string;
  /** Quiz file it comes from. */
  source?: string;
  /** Self-assessment (offline mode). */
  self?: boolean;
  /** The answer the user gave, as typed (none for a self-assessment without one). */
  answer?: string;
  /** Eugenia's feedback on it. */
  feedback?: string;
}

/** Evaluations of a quiz (other discussion kinds carry none), each with the answer it judged. */
export function quizEvents(doc: DiscussionDocument, source?: string): QuizEvent[] {
  const events: QuizEvent[] = [];
  if (doc.fields.kind !== "quiz") return events;
  // The answer given since the last question.
  let answer: string | undefined;
  for (const message of doc.messages) {
    const meta = message.meta;
    if (message.role === "user") {
      answer = message.content;
      continue;
    }
    if (message.role !== "eugenia" || !meta) continue;
    if (meta.role === "question") answer = undefined;
    if (meta.role !== "feedback") continue;
    const card = typeof meta.card === "string" ? meta.card : undefined;
    const score = typeof meta.score === "number" ? meta.score : Number(meta.score);
    if (!card || !Number.isFinite(score)) continue;
    const event: QuizEvent = {
      card,
      score: Math.min(1, Math.max(0, score)),
      at: message.timestamp,
    };
    if (source) event.source = source;
    if (meta.self === true) event.self = true;
    if (answer?.trim()) event.answer = answer.trim();
    if (message.content.trim()) event.feedback = message.content.trim();
    events.push(event);
    answer = undefined;
  }
  return events;
}

// ---------------------------------------------------------------------------
// Metadata (list of discussions, attachment to pages)
// ---------------------------------------------------------------------------

export interface DiscussionMeta {
  id: string;
  kind: DiscussionKind;
  title: string;
  about?: string;
  scope?: string;
  visibility?: Visibility;
  created?: string;
  updated?: string;
  /** Number of messages. */
  messages: number;
  /** Start of the user's first message (or of the first message). */
  preview?: string;
  error?: string;
}

export const DISCUSSION_PREVIEW_LENGTH = 160;

export function discussionMetaOf(doc: DiscussionDocument): DiscussionMeta {
  const f = doc.fields;
  const meta: DiscussionMeta = {
    id: f.id,
    kind: f.kind ?? "discussion",
    title: f.title,
    messages: doc.messages.length,
  };
  if (f.about) meta.about = f.about;
  if (f.scope) meta.scope = f.scope;
  if (f.visibility) meta.visibility = f.visibility;
  if (f.created) meta.created = f.created;
  if (f.updated) meta.updated = f.updated;
  const first = doc.messages.find((m) => m.role === "user") ?? doc.messages[0];
  const preview = first ? truncate(markdownToText(first.content), DISCUSSION_PREVIEW_LENGTH) : "";
  if (preview) meta.preview = preview;
  if (doc.error) meta.error = doc.error;
  return meta;
}

/** Pages a discussion is attached to: the one it is about, and what Eugenia reads. */
export function discussionNodes(meta: Pick<DiscussionMeta, "about" | "scope">): string[] {
  return [...new Set([meta.about, meta.scope].filter((id): id is string => Boolean(id)))];
}

export const DISCUSSION_KIND_LABELS: Record<DiscussionKind, string> = {
  discussion: "Discussion",
  question: "Question",
  quiz: "Quiz",
  note: "Quick note",
};

/**
 * Text of a discussion for Eugenia: the title, then the messages in plain
 * text (summaries included), each with its author.
 */
export function discussionText(doc: DiscussionDocument): string {
  const lines = doc.messages
    .filter((m) => m.content.trim() !== "")
    .map((m) => `${m.role === "user" ? "User" : "Eugenia"}: ${markdownToText(m.content)}`);
  return [doc.fields.title, ...lines].filter(Boolean).join("\n\n").trim();
}
