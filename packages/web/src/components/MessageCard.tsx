/**
 * A message in the discussion mode of the graph (§9.2, view 0): who wrote it, when, its text.
 * Active, its whole text and an input to answer it — the reply goes under it, in its hierarchy,
 * and Eugenia answers the reply —, and the actions on its conversation: ask Eugenia again (another
 * answer beside hers), open the conversation in a window, extract its knowledge. Eugenia's answer
 * being written shows as it comes, and can be stopped.
 */
import { memo, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import {
  ChevronDown,
  Highlighter,
  MessagesSquare,
  RefreshCw,
  SendHorizontal,
  Sparkles,
  Square,
  User,
} from "lucide-react";
import type { GraphItem } from "../lib/graph.ts";
import { formatDateTime, plural } from "../lib/format.ts";
import { hasAI } from "../lib/settings.ts";
import { useSettings } from "../store/settings.ts";
import { useWiki } from "../store/wiki.ts";
import { Spinner } from "./common.tsx";
import type { GraphCardNode } from "./GraphCard.tsx";
import { useGraph, type CardInputHandle } from "./GraphContext.ts";
import { Markdown } from "./Markdown.tsx";

/** Replies typed and not sent yet, by message (they stay while the graph moves). */
const drafts = new Map<string, string>();

export const MessageCard = memo(function MessageCard({ data, selected }: NodeProps<GraphCardNode>) {
  return <Message item={data.item} branch={data.branch} selected={!!selected} />;
});

const Message = memo(function Message({
  item,
  branch,
  selected,
}: {
  item: GraphItem;
  branch: boolean;
  selected: boolean;
}) {
  const { stopAnswer } = useGraph();
  const message = item.message!;
  const { data, pending } = message;
  const eugenia = data.role === "eugenia";
  const summary = data.meta?.role === "summary";
  const basedOn = Array.isArray(data.meta?.based_on) ? (data.meta.based_on as string[]) : [];
  return (
    <div
      className={`graph-card message-card message-card--${data.role}${selected ? " is-selected" : ""}${
        branch ? " is-branch" : ""
      }${pending ? " is-pending" : ""}`}
    >
      <Handle type="target" position={Position.Top} isConnectable={false} />
      <div className="graph-card__head">
        <span className="graph-card__kind">
          {eugenia ? <Sparkles aria-hidden="true" /> : <User aria-hidden="true" />}{" "}
          <span>{eugenia ? (summary ? "Eugenia · summary" : "Eugenia") : "You"}</span>
        </span>
        {pending ? (
          <Spinner small label="Eugenia is answering" />
        ) : (
          <time className="message-card__time" dateTime={data.timestamp}>
            {formatDateTime(data.timestamp)}
          </time>
        )}
      </div>
      <div className={`message-card__text${selected ? " nodrag nowheel nopan" : ""}`}>
        <Markdown text={data.content || "…"} path={message.conversation} />
      </div>
      {selected && !pending && basedOn.length > 0 && (
        <p className="muted small">Based on {plural(basedOn.length, "element")} of your wiki.</p>
      )}
      {pending && (
        <button
          type="button"
          className="oe-button oe-button--secondary oe-button--sm nodrag"
          onClick={(e) => {
            e.stopPropagation();
            stopAnswer();
          }}
        >
          <Square aria-hidden="true" /> Stop
        </button>
      )}
      {selected && !pending && <MessageActions item={item} />}
      {/* Answers not shown (only those of the active message and of its branch are): how many. */}
      {!branch && !selected && item.childCount > 0 && (
        <span className="graph-card__more message-card__more" title="Answers">
          <span>{item.childCount}</span>
          <ChevronDown aria-hidden="true" />
        </span>
      )}
      <Handle type="source" position={Position.Bottom} isConnectable={false} />
    </div>
  );
});

/** The input of the active message (its reply), and the actions on its conversation. */
function MessageActions({ item }: { item: GraphItem }) {
  const { editable, talking, say, answerAgain, answering, openActivity, input } = useGraph();
  const ai = useSettings((s) => hasAI(s.settings));
  const workspace = useWiki((s) => s.workspace?.key ?? "");
  const message = item.message!;
  const key = `${workspace}:${item.id}`;
  const [text, setText] = useState(() => drafts.get(key) ?? "");
  const field = useRef<HTMLTextAreaElement>(null);
  const change = (next: string): void => {
    setText(next);
    if (next) drafts.set(key, next);
    else drafts.delete(key);
  };
  const send = (): void => {
    const value = text.trim();
    if (!value || answering || !talking) return;
    change("");
    say(value, { node: talking, conversation: message.conversation, parent: message.data.id });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && !event.shiftKey) {
      send();
      event.preventDefault();
    } else if (event.key === "Escape") {
      field.current?.closest<HTMLElement>(".react-flow__node")?.focus({ preventScroll: true });
      event.preventDefault();
      event.stopPropagation();
    }
  };
  // Grows with its text, up to a few lines.
  useEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [text]);
  // The keys of the graph reach it (Enter).
  useEffect(() => {
    const handle: CardInputHandle = {
      focus: (prefill) => {
        const el = field.current;
        if (!el) return false;
        if (prefill !== undefined && prefill !== "/") change(prefill);
        el.focus({ preventScroll: true });
        return true;
      },
    };
    input.current = handle;
    return () => {
      if (input.current === handle) input.current = null;
    };
  });

  return (
    <div className="card-input nodrag nopan nowheel">
      {editable && (
        <>
          <div className="card-input__field">
            <textarea
              ref={field}
              className="card-input__text"
              rows={1}
              value={text}
              aria-label="Reply to this message"
              placeholder={
                message.data.role === "eugenia" ? "Reply to Eugenia…" : "Go on, or ask otherwise…"
              }
              onChange={(e) => change(e.target.value)}
              onKeyDown={onKeyDown}
            />
            <button
              type="button"
              className="oe-button oe-button--ghost oe-button--sm icon-only"
              aria-label="Reply"
              title="Reply (Enter)"
              disabled={answering}
              onClick={send}
            >
              <SendHorizontal aria-hidden="true" />
            </button>
          </div>
          <span className="card-input__hint">
            <kbd className="kbd">↵</kbd> reply under it · <kbd className="kbd">⇧↵</kbd> new line
          </span>
        </>
      )}
      <div className="card-input__row" role="group" aria-label="With this conversation">
        {editable && ai && message.data.role === "user" && (
          <button
            type="button"
            className="oe-button oe-button--ghost oe-button--sm card-input__action"
            title="Another answer of Eugenia, beside the others"
            disabled={answering}
            onClick={() => answerAgain(item)}
          >
            <RefreshCw aria-hidden="true" /> Ask Eugenia again
          </button>
        )}
        <button
          type="button"
          className="oe-button oe-button--ghost oe-button--sm card-input__action"
          onClick={() => openActivity({ name: "discussion", path: message.conversation })}
        >
          <MessagesSquare aria-hidden="true" /> The conversation
        </button>
        {editable && (
          <button
            type="button"
            className="oe-button oe-button--ghost oe-button--sm card-input__action"
            onClick={() => openActivity({ name: "extract", discussion: message.conversation })}
          >
            <Highlighter aria-hidden="true" /> Extract knowledge
          </button>
        )}
      </div>
    </div>
  );
}
