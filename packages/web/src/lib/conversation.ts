/**
 * Conversations with Eugenia (§8.4, §5.6), wherever they are held (their view, the graph): her
 * answer to a message — from the wiki only: what it says about the message, then her answer,
 * streamed —, and the messages saved, each in the one it answers. The
 * files wait to be saved: the discussions are saved together, every minute (see
 * `useDiscussionAutosave`), and when the user finishes.
 */
import { useEffect } from "react";
import {
  dirname,
  isUnder,
  libraryReferences,
  newDiscussionDocument,
  newDiscussionPath,
  pageById,
  parsePage,
  saveDiscussion,
  type DiscussionDocument,
  type DiscussionKind,
  type DiscussionMessage,
  type WikiNode,
} from "@openeugenia/core";
import {
  gatherKnowledge,
  isAbortError,
  streamDiscussion,
  type KnowledgeExcerpt,
} from "@openeugenia/ai";
import { taskContext } from "./ai.ts";
import { pathTitles, portableLinks, relatedPages } from "./discussions.ts";
import { chosenSearch, hierarchyNavigator, inBranch } from "./retrieval.ts";
import { uncommittedPaths } from "./pending.ts";
import type { Derived } from "./workspace.ts";
import { useReading } from "../store/reading.ts";
import { errorMessage, toast } from "../store/ui.ts";
import { useWiki } from "../store/wiki.ts";

/** The discussions are saved together, at most this often. */
export const DISCUSSION_SAVE_INTERVAL_MS = 60_000;

/** Eugenia's answer: its text, and the elements of the wiki it is based on. */
export interface Reply {
  text: string;
  basedOn: string[];
}

/** What a conversation is about: a page, or a section of the index of a reference. */
interface Subject {
  id: string;
  /** The page, or the reference of the section. */
  page: WikiNode;
  title: string;
  type: string;
  /** Titles of what contains it. */
  path: string[];
  content: string;
}

async function subjectOf(derived: Derived, id: string | undefined): Promise<Subject | undefined> {
  const { tree } = derived;
  const { workspace } = useWiki.getState();
  if (!id || !workspace) return undefined;
  const page = tree.nodes.get(id);
  if (page)
    return {
      id,
      page,
      title: page.title,
      type: page.type,
      path: pathTitles(tree, page),
      content: page.virtual ? "" : parsePage(await workspace.readText(page.indexPath)).body,
    };
  const source = pageById(tree, id);
  const navigator = hierarchyNavigator(derived, true);
  const section = source && (await navigator.resolve(id));
  if (!section) return undefined;
  const { title, type, path = [] } = section;
  return { id, page: source, title, type, path, content: await navigator.content(id) };
}

/**
 * Where Eugenia searches by default: in what the conversation is about, and what it contains. (A
 * flashcard is read with its knowledge item.)
 */
function scopeOf({ tree }: Derived, subject: Subject | undefined): string {
  if (!subject || useReading.getState().everything) return tree.rootId;
  if (subject.page.type === "flashcard") return subject.page.parentId ?? tree.rootId;
  return subject.id;
}

/**
 * Eugenia answers the last message of `history` (the branch of the conversation down to it):
 * from the wiki only — what it says about the message, in the element the conversation is about
 * unless the user chose the whole wiki —, that element in front of her. Her answer comes as it is
 * written (`onText`).
 */
export async function answer(input: {
  derived: Derived;
  /** The conversation: she does not search in it, she reads it anyway. */
  discussion: Pick<DiscussionDocument["fields"], "id" | "about" | "kind">;
  history: readonly DiscussionMessage[];
  signal: AbortSignal;
  onSearching?(searching: boolean): void;
  onText?(text: string): void;
}): Promise<Reply> {
  const { derived, discussion, history, signal } = input;
  const { about, kind = "discussion" } = discussion;
  const text = history.at(-1)?.content ?? "";
  // A discussion is personal and private: its content always counts as private.
  const context = await taskContext(true, signal);
  const subject = await subjectOf(derived, about);
  const question = subject ? `${text}\n\n(Discussion about "${subject.title}")` : text;
  const scopeId = scopeOf(derived, subject);
  const mayRead = (page: WikiNode): boolean => inBranch(derived, scopeId, page.id);
  let knowledge: KnowledgeExcerpt[] = [];
  input.onSearching?.(true);
  try {
    const options = { limit: 8, maxRounds: 2, signal };
    const searched = subject ? `${text}\n\n${subject.title}` : text;
    const found = await chosenSearch(derived, true, searched, scopeId, options);
    knowledge = await gatherKnowledge(context, {
      question,
      scopeId,
      navigator: hierarchyNavigator(derived, true),
      candidates: found.candidates.filter((c) => c.id !== subject?.id && c.id !== discussion.id),
      autoRead: 4,
      maxRounds: found.maxRounds,
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    toast(`Searching the wiki failed: ${errorMessage(error)}`, "error");
  } finally {
    input.onSearching?.(false);
  }
  const sources = libraryReferences(derived.tree)
    .filter(mayRead)
    .slice(0, 60)
    .map((n) =>
      n.description
        ? { id: n.id, title: n.title, description: n.description }
        : { id: n.id, title: n.title },
    );
  let reply = "";
  for await (const chunk of streamDiscussion(context, {
    kind,
    ...(subject ? { page: subject } : {}),
    related: relatedPages(derived.tree, subject?.page, text, mayRead),
    sources,
    knowledge,
    history: history.map((m) => ({ role: m.role, content: m.content })),
  })) {
    reply += chunk;
    input.onText?.(reply);
  }
  return { text: reply.trim(), basedOn: knowledge.map((k) => k.id) };
}

/** The title of a discussion from its first message: its first line, at most 70 characters. */
export function titleOf(text: string): string {
  const first =
    text
      .split("\n")[0]!
      .replace(/[#*_>`]/g, "")
      .trim() || text.trim();
  return first.length > 70 ? `${first.slice(0, 67)}…` : first;
}

/** A new conversation, not saved yet: about a page, started by this text. */
export function newConversation(
  text: string,
  options: { about?: string; kind?: DiscussionKind } = {},
): DiscussionDocument {
  return newDiscussionDocument({
    title: titleOf(text),
    ...(options.about ? { about: options.about } : {}),
    ...(options.kind ? { kind: options.kind } : {}),
  });
}

/**
 * Saves new messages of a conversation (they wait to be saved to the repository with the other
 * discussions). `path`: none for a new conversation, which gets its folder.
 */
export async function saveMessages(
  conversation: { path: string | null; doc: DiscussionDocument },
  messages: readonly DiscussionMessage[],
): Promise<{ path: string; doc: DiscussionDocument }> {
  const { workspace, derived, stage } = useWiki.getState();
  if (!workspace) throw new Error("No wiki open.");
  const byId = derived?.discussionById ?? new Map();
  const path = conversation.path ?? newDiscussionPath(workspace, conversation.doc.fields.title);
  const doc = { ...conversation.doc, messages: [...conversation.doc.messages, ...messages] };
  const written = doc.messages.map((m) => ({
    ...m,
    content: portableLinks(m.content, path, workspace.tree, byId),
  }));
  const changes = await saveDiscussion(workspace, path, { ...doc, messages: written });
  await stage(changes, `Discussion — ${doc.fields.title}`);
  return { path, doc };
}

/** The discussion files not saved to the repository yet. */
function unsavedDiscussions(): string[] {
  const { workspace } = useWiki.getState();
  if (!workspace) return [];
  const folder = workspace.config.discussions;
  return uncommittedPaths(workspace.pending).filter((p) => isUnder(folder, p));
}

/** Saves one discussion to the repository: its messages, each in its file. */
export async function commitDiscussion(path: string, message: string): Promise<void> {
  const paths = unsavedDiscussions().filter((p) => isUnder(dirname(path), p));
  if (paths.length > 0) await useWiki.getState().commit(message, paths);
}

/** Saves the discussions written and not saved yet (their messages, notes, quiz answers). */
export async function saveDiscussions(message = "Discussions"): Promise<void> {
  const paths = unsavedDiscussions();
  if (paths.length === 0) return;
  await useWiki.getState().commit(message, paths);
}

/**
 * While a wiki is open for writing: the discussions are saved to the repository every minute,
 * not at each message; and when the page is hidden (another tab, closed), if possible.
 */
export function useDiscussionAutosave(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    const save = (): void => {
      saveDiscussions().catch((error: unknown) => toast(errorMessage(error), "error"));
    };
    const timer = window.setInterval(save, DISCUSSION_SAVE_INTERVAL_MS);
    const onHide = (): void => {
      if (document.visibilityState === "hidden") save();
    };
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, [enabled]);
}
