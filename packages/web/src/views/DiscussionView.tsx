/**
 * Personal discussion with Eugenia (§8.4): free discussion (from a page or not), quick note
 * (Eugenia immediately answers with candidate knowledge and source leads), saved question or
 * quiz (read-only). Streamed answer, summary of the exchange, knowledge extraction. A
 * conversation is a tree of messages, one file each (§5.6): the window shows one branch — the
 * latest, or the one chosen — and goes on from its last message; the graph shows them all, in
 * the extension of the page the discussion is about. The messages are saved with the other discussions, every minute, and when the
 * user finishes.
 */
import { useEffect, useRef, useState } from "react";
import { CheckCircle2, FileText, GraduationCap, Highlighter, Send, Square } from "lucide-react";
import {
  branchOf,
  latestOf,
  newMessage,
  readDiscussion,
  threadOf,
  type DiscussionDocument,
  type DiscussionKind,
} from "@openeugenia/core";
import { isAbortError, summarizeDiscussion } from "@openeugenia/ai";
import {
  Breadcrumb,
  DiscussionKindIcon,
  DISCUSSION_KIND_LABELS,
  ErrorBox,
  InfoBox,
  Loading,
  Spinner,
} from "../components/common.tsx";
import { Markdown } from "../components/Markdown.tsx";
import { taskContext } from "../lib/ai.ts";
import {
  answer,
  newConversation,
  saveDiscussions,
  saveMessages,
  type Reply,
} from "../lib/conversation.ts";
import { adoptDiscussionPath, elementLink } from "../lib/discussions.ts";
import { formatDateTime } from "../lib/format.ts";
import { peekHandoff, takeHandoff } from "../lib/handoff.ts";
import { useCanEdit, useDerived, useReveal, useText } from "../lib/hooks.ts";
import { href, navigate } from "../lib/router.ts";
import { errorMessage, toast } from "../store/ui.ts";
import { useWiki } from "../store/wiki.ts";

const now = (): string => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

/** Elements of the wiki an answer of Eugenia is based on. */
function BasedOn({ ids }: { ids: string[] }) {
  const derived = useDerived();
  const links = ids.flatMap((id) => {
    const link = elementLink(derived.tree, derived.discussionById, id);
    return link ? [{ id, ...link }] : [];
  });
  if (links.length === 0) return null;
  return (
    <p className="muted small message__sources">
      Based on{" "}
      {links.map((l, i) => (
        <span key={l.id}>
          {i > 0 && ", "}
          <a href={l.href}>{l.title}</a>
        </span>
      ))}
    </p>
  );
}

export function DiscussionView({
  path,
  about,
  kind: newKind,
}: {
  path?: string;
  about?: string;
  kind?: "note";
}) {
  const derived = useDerived();
  const editable = useCanEdit();
  const [doc, setDoc] = useState<DiscussionDocument | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const kind: DiscussionKind =
    doc?.fields.kind ?? (path ? "discussion" : (newKind ?? "discussion"));
  const aboutId = doc ? (doc.fields.about ?? doc.fields.scope_node) : about;
  const node = aboutId ? derived.tree.nodes.get(aboutId) : undefined;
  const page = useText(node && !node.virtual ? node.indexPath : undefined);
  const [filePath, setFilePath] = useState<string | undefined>(path);
  // The message the discussion goes on from (its branch is shown): the latest, unless chosen.
  const [leaf, setLeaf] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [busy, setBusy] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const latest = useReveal<HTMLDivElement>();

  // An existing discussion, read whole (a conversation: its index and its message files).
  useEffect(() => {
    const workspace = useWiki.getState().workspace;
    if (!path || doc || !workspace) return;
    let cancelled = false;
    readDiscussion(workspace, path).then(
      (read) => {
        if (!cancelled) setDoc(read);
      },
      (error: unknown) => {
        if (!cancelled) setLoadError(errorMessage(error));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [path, doc]);

  // Opened from the input of a card of the graph: its message is sent at once, once the
  // discussion (or the page it is about) is read.
  const [handoff] = useState(() =>
    peekHandoff({
      name: "discussion",
      ...(path ? { path } : {}),
      ...(about ? { about } : {}),
      ...(newKind ? { kind: newKind } : {}),
    }),
  );
  const sendNow = useRef<((text: string) => void) | null>(null);
  const ready = (!path || doc !== null) && !page.loading;
  useEffect(() => {
    const message = handoff?.message;
    if (!message || !ready) return;
    const timer = setTimeout(() => {
      if (takeHandoff(handoff)) sendNow.current?.(message);
    }, 0);
    return () => clearTimeout(timer);
  }, [handoff, ready]);

  // Leaving the discussion stops Eugenia; its messages are saved with the other discussions.
  useEffect(() => () => abort.current?.abort(), []);

  if (about && !node && !path)
    return (
      <div className="page">
        <ErrorBox title="Page not found">This page does not exist.</ErrorBox>
      </div>
    );
  if (path && loadError)
    return (
      <div className="page">
        <ErrorBox title="Discussion not found">{loadError}</ErrorBox>
      </div>
    );
  if (path && !doc) return <Loading message="Loading the discussion…" />;
  if (!editable && !path)
    return (
      <div className="page">
        <InfoBox>
          Discussions are saved in your private repository: open your wiki with a token.
        </InfoBox>
      </div>
    );
  // A quiz is a review trace: it can be read again, not continued.
  const readOnly = !editable || kind === "quiz";

  // The messages as a tree; the branch shown, down to the message the discussion goes on from.
  const thread = doc ? threadOf(doc) : [];
  const last = (leaf ? thread.find((m) => m.id === leaf) : undefined) ?? latestOf(thread);
  const shown = last ? branchOf(thread, last.id) : [];
  const ends = thread.filter((m) => !thread.some((c) => c.parent === m.id));
  // Eugenia's last answer: the one being streamed, otherwise the last one shown.
  const lastReply = streaming === null ? shown.findLastIndex((m) => m.role === "eugenia") : -1;

  /** The discussion under its path, once saved (a new one, or one converted to a folder). */
  const adopt = (target: string): void => {
    if (target === filePath) return;
    adoptDiscussionPath(
      target,
      filePath
        ? { path: filePath }
        : { ...(about ? { about } : {}), ...(newKind ? { kind: newKind } : {}) },
    );
    setFilePath(target);
    navigate({ name: "discussion", path: target }, { replace: true });
  };

  const send = async (typed?: string): Promise<void> => {
    const text = (typed ?? input).trim();
    if (!text || busy) return;
    const current = doc ?? newConversation(text, { ...(node ? { about: node.id } : {}), kind });
    const question = newMessage("user", text, { parent: last?.id ?? null });
    setInput("");
    setBusy(true);
    let saved: { path: string; doc: DiscussionDocument };
    try {
      saved = await saveMessages({ path: filePath ?? null, doc: current }, [question]);
    } catch (error) {
      toast(errorMessage(error), "error");
      setBusy(false);
      return;
    }
    const asked = threadOf(saved.doc).at(-1)!;
    setDoc(saved.doc);
    setLeaf(asked.id);
    adopt(saved.path);
    const controller = new AbortController();
    abort.current = controller;
    let reply: Reply | null = null;
    try {
      reply = await answer({
        derived,
        node,
        kind,
        history: branchOf(threadOf(saved.doc), asked.id),
        signal: controller.signal,
        onSearching: (on) => {
          setSearching(on);
          if (on) latest.reveal();
        },
        onText: (t) => {
          if (t.length === 0) latest.reveal();
          setStreaming(t);
        },
      });
    } catch (error) {
      if (!isAbortError(error)) toast(errorMessage(error), "error");
    } finally {
      setStreaming(null);
      setBusy(false);
      abort.current = null;
    }
    if (reply?.text) {
      const message = newMessage("eugenia", reply.text, {
        parent: asked.id,
        // The elements of the wiki the answer is based on.
        ...(reply.basedOn.length > 0 ? { meta: { based_on: reply.basedOn } } : {}),
      });
      const after = await saveMessages(saved, [message]);
      setDoc(after.doc);
      setLeaf(threadOf(after.doc).at(-1)!.id);
    }
  };
  sendNow.current = (text) => void send(text);

  const summarize = async (): Promise<void> => {
    if (!doc || !filePath || !last) return;
    setBusy(true);
    try {
      const context = await taskContext(true);
      const summary = await summarizeDiscussion(context, {
        title: doc.fields.title,
        messages: shown,
      });
      const message = newMessage("eugenia", summary, {
        parent: last.id,
        meta: { role: "summary" },
      });
      const after = await saveMessages({ path: filePath, doc }, [message]);
      setDoc(after.doc);
      setLeaf(threadOf(after.doc).at(-1)!.id);
      adopt(after.path);
      latest.reveal();
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setBusy(false);
    }
  };

  const finish = async (): Promise<void> => {
    await saveDiscussions(`Discussion — ${doc?.fields.title ?? node?.title ?? "note"}`);
    navigate(node ? { name: "node", id: node.id } : { name: "discussions" });
  };

  const heading =
    doc?.fields.title ??
    (kind === "note"
      ? "New quick note"
      : node
        ? `Discussion about "${node.title}"`
        : "New discussion");
  const reference = filePath ?? node?.indexPath ?? `${derived.config.discussions}/index.md`;

  return (
    <div className="page">
      <Breadcrumb
        tree={derived.tree}
        trail={[
          { label: "Discussions", href: href({ name: "discussions" }) },
          ...(node ? [{ label: node.title, href: href({ name: "node", id: node.id }) }] : []),
        ]}
      />
      <h1>{heading}</h1>
      <p className="muted small discussion-meta">
        <span className="oe-badge">
          <DiscussionKindIcon kind={kind} /> {DISCUSSION_KIND_LABELS[kind]}
        </span>{" "}
        {kind === "quiz" ? "Review trace" : "Personal (private) exchange with Eugenia"}
        {node ? (
          <>
            {kind === "quiz" || kind === "question" ? ", about " : ", started from "}
            <a href={href({ name: "node", id: node.id })}>{node.title}</a>
          </>
        ) : null}
        {doc?.fields.created ? ` · started on ${formatDateTime(doc.fields.created)}` : ""}.
      </p>
      <div className="conversation section">
        {shown.length === 0 && !streaming && (
          <InfoBox>
            {kind === "note"
              ? "Write down an idea, a fact you heard, something you are reading: Eugenia right away spots the atomic knowledge worth keeping, compares it with what your wiki already says and suggests sources of your library to back it."
              : node
                ? "Ask a question about this page: Eugenia answers from your wiki only (knowledge, sources and their index, discussions), citing it. She can clarify a notion, link it to your other pages, summarize the exchange and offer to extract knowledge from it."
                : "Talk with Eugenia about your knowledge: she answers from your wiki only (knowledge, sources and their index, discussions), citing it, and tells you when your wiki does not hold the answer."}
          </InfoBox>
        )}
        {ends.length > 1 && (
          <p className="muted small">
            This conversation branches ({ends.length} branches): the one shown goes on from{" "}
            <label>
              <span className="sr-only">The branch shown</span>
              <select
                className="oe-select oe-select--sm"
                value={last?.id ?? ""}
                onChange={(e) => setLeaf(e.target.value)}
              >
                {ends.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.role === "eugenia" ? "Eugenia" : "You"}: {m.content.slice(0, 60)}
                  </option>
                ))}
              </select>
            </label>
            . The graph shows them all, under the page of the discussion.
          </p>
        )}
        {shown.map((m, i) => (
          <div
            key={m.id}
            ref={i === lastReply ? latest.ref : undefined}
            className={`message message--${m.role}`}
          >
            <span className="message__who">
              {m.role === "eugenia"
                ? m.meta?.role === "summary"
                  ? "Eugenia · summary"
                  : "Eugenia"
                : "You"}{" "}
              · {formatDateTime(m.timestamp)}
            </span>
            <div className="message__bubble">
              <Markdown text={m.content} path={reference} />
            </div>
            {Array.isArray(m.meta?.based_on) && m.meta.based_on.length > 0 && (
              <BasedOn ids={m.meta.based_on as string[]} />
            )}
          </div>
        ))}
        {searching && (
          <div className="message message--eugenia">
            <span className="message__who">
              Eugenia <Spinner small label="Eugenia is searching your wiki" /> searching your wiki…
            </span>
          </div>
        )}
        {streaming !== null && (
          <div ref={latest.ref} className="message message--eugenia">
            <span className="message__who">
              Eugenia <Spinner small label="Eugenia is answering" />
            </span>
            <div className="message__bubble">
              <Markdown text={streaming || "…"} path={reference} />
            </div>
          </div>
        )}
      </div>
      {readOnly ? (
        <div className="actions actions--start">
          {kind === "quiz" && node && (
            <a className="oe-button" href={href({ name: "quiz", id: node.id })}>
              <GraduationCap aria-hidden="true" /> Start another quiz on "{node.title}"
            </a>
          )}
          <a className="oe-button oe-button--ghost" href={href({ name: "discussions" })}>
            All discussions
          </a>
        </div>
      ) : (
        <div className="composer">
          <textarea
            className="oe-textarea"
            placeholder={
              kind === "note" && !doc
                ? "Your note… (Ctrl+Enter to send it to Eugenia)"
                : "Your message… (Ctrl+Enter to send)"
            }
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void send();
            }}
            aria-label="Your message"
          />
          <div className="actions" style={{ justifyContent: "space-between" }}>
            <div className="actions actions--start">
              <button
                type="button"
                className="oe-button oe-button--ghost oe-button--sm"
                disabled={busy || !doc || doc.messages.length < 2}
                onClick={() => void summarize()}
              >
                <FileText aria-hidden="true" /> Summarize the exchange
              </button>
              <button
                type="button"
                className="oe-button oe-button--ghost oe-button--sm"
                disabled={
                  busy || !filePath || !doc || doc.messages.length < (kind === "note" ? 1 : 2)
                }
                onClick={() =>
                  filePath &&
                  navigate({
                    name: "extract",
                    ...(node && node.type === "source" ? { id: node.id } : {}),
                    discussion: filePath,
                  })
                }
              >
                <Highlighter aria-hidden="true" /> Extract knowledge
              </button>
              <button
                type="button"
                className="oe-button oe-button--ghost oe-button--sm"
                disabled={busy}
                onClick={() => void finish()}
              >
                <CheckCircle2 aria-hidden="true" /> Finish
              </button>
            </div>
            {busy && streaming !== null ? (
              <button
                type="button"
                className="oe-button oe-button--secondary"
                onClick={() => abort.current?.abort()}
              >
                <Square aria-hidden="true" /> Stop
              </button>
            ) : (
              <button
                type="button"
                className="oe-button"
                disabled={busy || !input.trim()}
                onClick={() => void send()}
              >
                <Send aria-hidden="true" /> Send
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
