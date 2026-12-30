/**
 * Conversations with Eugenia (§8.4, §5.6), wherever they are held (their view, the discussion
 * mode of the graph): her answer to a message — from the wiki only: what it says about the
 * message, then her answer, streamed —, and the messages saved, each in the one it answers. The
 * files wait to be saved: the discussions are saved together, every minute (see
 * `useDiscussionAutosave`), and when the user finishes.
 */
import { useEffect } from "react";
import {
  dirname,
  isUnder,
  librarySources,
  newDiscussionDocument,
  newDiscussionPath,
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
import { hierarchyNavigator, semanticCandidates } from "./retrieval.ts";
import { uncommittedPaths } from "./pending.ts";
import type { Derived } from "./workspace.ts";
import { errorMessage, toast } from "../store/ui.ts";
import { useWiki } from "../store/wiki.ts";

/** The discussions are saved together, at most this often. */
export const DISCUSSION_SAVE_INTERVAL_MS = 60_000;

/** Eugenia's answer: its text, and the elements of the wiki it is based on. */
export interface Reply {
  text: string;
  basedOn: string[];
}

/**
 * Eugenia answers the last message of `history` (the branch of the conversation down to it):
 * from the wiki only — what it says about the message (the elements closest in meaning, then a
 * short descent into the tree) —, the page the conversation is about in front of her. Her answer
 * comes as it is written (`onText`).
 */
export async function answer(input: {
  derived: Derived;
  node: WikiNode | undefined;
  kind: DiscussionKind;
  history: readonly DiscussionMessage[];
  signal: AbortSignal;
  onSearching?(searching: boolean): void;
  onText?(text: string): void;
}): Promise<Reply> {
  const { derived, node, kind, history, signal } = input;
  const text = history.at(-1)?.content ?? "";
  // A discussion is personal and private: its content always counts as private.
  const context = await taskContext(true, signal);
  const workspace = useWiki.getState().workspace;
  const body =
    node && !node.virtual && workspace
      ? parsePage(await workspace.readText(node.indexPath)).body
      : "";
  const question = node ? `${text}\n\n(Discussion about "${node.title}")` : text;
  let knowledge: KnowledgeExcerpt[] = [];
  input.onSearching?.(true);
  try {
    const candidates = await semanticCandidates(derived, true, question, derived.tree.rootId, {
      limit: 8,
      signal,
    }).catch((error: unknown) => {
      if (isAbortError(error)) throw error;
      return [];
    });
    knowledge = await gatherKnowledge(context, {
      question,
      scopeId: derived.tree.rootId,
      navigator: hierarchyNavigator(derived, true),
      candidates: candidates.filter((c) => c.id !== node?.id),
      autoRead: 4,
      maxRounds: 2,
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    toast(`Searching the wiki failed: ${errorMessage(error)}`, "error");
  } finally {
    input.onSearching?.(false);
  }
  const sources = librarySources(derived.tree)
    .slice(0, 60)
    .map((n) =>
      n.description
        ? { id: n.id, title: n.title, description: n.description }
        : { id: n.id, title: n.title },
    );
  let reply = "";
  for await (const chunk of streamDiscussion(context, {
    kind,
    ...(node
      ? {
          page: {
            id: node.id,
            title: node.title,
            type: node.type,
            path: pathTitles(derived.tree, node),
            content: body,
          },
        }
      : {}),
    related: relatedPages(derived.tree, node, text),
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
