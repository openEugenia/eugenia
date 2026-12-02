/**
 * Conversations (§5.6): a discussion kept as a folder of the discussions folder — its index
 * (`index.md`: its fields, no message) and **one file per message** beside it
 * (`<date>-<time>-<author>.md`). Each message names the message it answers (`parent`): the
 * messages form a tree under the page the conversation is about, a reply in the hierarchy of the
 * message it answers, so that a conversation can branch. A discussion of the earlier format (one
 * file, its messages in it) reads the same way, each message answering the previous one; it is
 * converted to a conversation when it is continued.
 */
import {
  parseDiscussion,
  serializeDiscussion,
  type DiscussionDocument,
  type DiscussionMessage,
  type DiscussionRole,
} from "./discussion.ts";
import type { WikiConfig } from "./config.ts";
import { asString, parseDocument, serializeDocument } from "./frontmatter.ts";
import { basename, dirname, joinPath } from "./paths.ts";
import { slugify, uniqueName } from "./slug.ts";
import { fileStamp, isoTimestamp } from "./time.ts";
import { discussionName, isConversationPath, type WikiTree } from "./tree.ts";
import type { FileChange } from "./types.ts";
import { ulid, ulidTime } from "./ulid.ts";

/** Write order of the fields of a message file. */
const MESSAGE_KEYS: readonly string[] = ["id", "type", "author", "parent", "created"];

/** A message of a file: its author, its date, its text; its other fields as metadata. */
export function parseMessage(text: string): DiscussionMessage {
  const parsed = parseDocument(text);
  const meta: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parsed.data)) {
    if (key !== "type" && key !== "author" && key !== "created") meta[key] = value;
  }
  return {
    role: asString(parsed.data.author) === "eugenia" ? "eugenia" : "user",
    timestamp: asString(parsed.data.created) ?? "",
    content: parsed.body.trim(),
    meta,
  };
}

export function serializeMessage(message: DiscussionMessage): string {
  const { id, parent, ...rest } = message.meta ?? {};
  return serializeDocument(
    { id, type: "message", author: message.role, parent, created: message.timestamp, ...rest },
    message.content,
    MESSAGE_KEYS,
  );
}

/** When a message was written: its identifier tells it to the millisecond. */
function writtenAt(message: DiscussionMessage): number {
  const id = message.meta?.id;
  if (typeof id === "string" && /^[0-9A-HJKMNP-TV-Z]{26}$/.test(id)) return ulidTime(id);
  const t = Date.parse(message.timestamp);
  return Number.isNaN(t) ? 0 : t;
}

/**
 * A discussion read whole: the fields of its file (or index), the messages in it, then those of
 * its folder in the order they were written.
 */
export function assembleDiscussion(
  text: string,
  messages: readonly string[] = [],
): DiscussionDocument {
  const doc = parseDiscussion(text);
  if (messages.length === 0) return doc;
  const files = messages
    .map((m, i) => ({ message: parseMessage(m), i }))
    .sort((a, b) => writtenAt(a.message) - writtenAt(b.message) || a.i - b.i)
    .map((m) => m.message);
  return { ...doc, messages: [...doc.messages, ...files] };
}

/** A discussion read from a wiki: its file, or its index and its message files. */
export async function readDiscussionIn(
  view: { tree: Pick<WikiTree, "messages">; readText(path: string): Promise<string> },
  path: string,
): Promise<DiscussionDocument> {
  const files = view.tree.messages.get(path) ?? [];
  const [text, ...messages] = await Promise.all([
    view.readText(path),
    ...files.map((f) => view.readText(f.path)),
  ]);
  return assembleDiscussion(text!, messages);
}

/** A message in the tree of its discussion: its identifier, the one it answers (null: none). */
export interface ThreadMessage extends DiscussionMessage {
  id: string;
  parent: string | null;
}

/**
 * The messages of a discussion as a tree: each with its identifier and the message it answers
 * (null: it starts the discussion, under its page). A message without them (earlier format)
 * answers the previous one; a message answering an unknown one starts the discussion.
 */
export function threadOf(doc: Pick<DiscussionDocument, "messages">): ThreadMessage[] {
  const out: ThreadMessage[] = [];
  const known = new Set<string>();
  doc.messages.forEach((message, i) => {
    const declared = typeof message.meta?.id === "string" && message.meta.id !== "";
    const id = declared ? (message.meta!.id as string) : `m${i + 1}`;
    const parent = typeof message.meta?.parent === "string" ? message.meta.parent : undefined;
    out.push({
      ...message,
      id,
      parent: declared ? (parent && known.has(parent) ? parent : null) : (out.at(-1)?.id ?? null),
    });
    known.add(id);
  });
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
  options: { parent?: string | null; meta?: Record<string, unknown>; now?: Date } = {},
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

/** Path of a new conversation: `<discussions>/<date>-<time>-<title>/index.md`. */
export function newConversationPath(
  config: Pick<WikiConfig, "discussions">,
  title: string,
  existing: ReadonlySet<string>,
  date: Date = new Date(),
): string {
  const slug = slugify(title, 40);
  const base = slug ? `${fileStamp(date)}-${slug}` : fileStamp(date);
  const taken = new Set([...existing].map((p) => p.replace(/\.md$/, "")));
  return joinPath(config.discussions, uniqueName(base, taken), "index.md");
}

/** Path of a new message of a conversation: `<folder>/<date>-<time>-<author>.md`. */
export function newMessagePath(
  conversation: string,
  message: Pick<DiscussionMessage, "role" | "timestamp">,
  taken: Set<string>,
): string {
  const t = Date.parse(message.timestamp);
  const iso = (Number.isNaN(t) ? new Date() : new Date(t)).toISOString();
  const base = `${iso.slice(0, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}-${message.role}`;
  const name = uniqueName(base, taken);
  taken.add(name);
  return joinPath(dirname(conversation), `${name}.md`);
}

/** Names of the messages of a conversation already written (to name the next ones). */
export function messageNames(tree: Pick<WikiTree, "messages">, conversation: string): Set<string> {
  return new Set(
    (tree.messages.get(conversation) ?? []).map((f) => basename(f.path).replace(/\.md$/, "")),
  );
}

/** Messages written to a conversation: one file each. */
export function writeMessages(
  conversation: string,
  messages: readonly DiscussionMessage[],
  taken: Set<string> = new Set(),
): FileChange[] {
  return messages.map((message) => ({
    op: "write" as const,
    path: newMessagePath(conversation, message, taken),
    content: serializeMessage(message),
  }));
}

/** A new conversation: its index (its fields), then one file per message. */
export function writeConversation(path: string, doc: DiscussionDocument): FileChange[] {
  return [
    { op: "write", path, content: serializeDiscussion({ ...doc, messages: [] }) },
    ...writeMessages(path, doc.messages),
  ];
}

/**
 * A discussion of the earlier format (one file) as a conversation: a folder of the same name,
 * its index, one file per message, each answering the previous one; the file removed. Returns
 * the conversation (its messages with their identifiers) and the changes.
 */
export function convertDiscussion(
  config: Pick<WikiConfig, "discussions">,
  path: string,
  doc: DiscussionDocument,
): { path: string; doc: DiscussionDocument; changes: FileChange[] } {
  if (isConversationPath(path)) return { path, doc, changes: [] };
  const target = joinPath(config.discussions, discussionName(path), "index.md");
  const thread = threadOf(doc);
  // Identifiers in the order of the messages, even within one second.
  const ids = new Map<string, string>();
  let last = 0;
  for (const message of thread) {
    const t = Date.parse(message.timestamp);
    last = Math.max(Number.isNaN(t) ? Date.now() : t, last + 1);
    ids.set(message.id, ulid(last));
  }
  const messages: DiscussionMessage[] = thread.map(({ id, parent, ...message }) => {
    const meta: Record<string, unknown> = { ...message.meta, id: ids.get(id) };
    if (parent) meta.parent = ids.get(parent);
    else delete meta.parent;
    return { ...message, meta };
  });
  const converted: DiscussionDocument = { ...doc, messages };
  return {
    path: target,
    doc: converted,
    changes: [{ op: "delete", path }, ...writeConversation(target, converted)],
  };
}
