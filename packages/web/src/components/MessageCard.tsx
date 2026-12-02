/**
 * A message of a conversation in the graph (§9.2, view 0), in the extension of the page it is
 * about: who wrote it, when, its text. Active, its whole text and an input to answer it — the
 * reply goes under it, and Eugenia answers the reply under it —, its commands behind `/` (ask
 * Eugenia again, extract the knowledge of the conversation, open it as a page). Eugenia's answer
 * being written shows as it comes, and can be stopped.
 */
import { memo } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { ChevronRight, Sparkles, Square, User } from "lucide-react";
import type { GraphItem } from "../lib/graph.ts";
import { formatDateTime, plural } from "../lib/format.ts";
import { CardInput } from "./CardInput.tsx";
import { Spinner } from "./common.tsx";
import type { GraphCardNode } from "./GraphCard.tsx";
import { useGraph } from "./GraphContext.ts";
import { Markdown } from "./Markdown.tsx";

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
      <Handle type="target" position={Position.Left} isConnectable={false} />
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
          className="oe-button oe-button--secondary oe-button--sm nodrag message-card__stop"
          onClick={(e) => {
            e.stopPropagation();
            stopAnswer();
          }}
        >
          <Square aria-hidden="true" /> Stop
        </button>
      )}
      {selected && !pending && (
        <div className="graph-card__body nodrag nowheel nopan">
          <CardInput item={item} />
        </div>
      )}
      {/* Answers not shown (only those of the active message and of its line are): how many. */}
      {!branch && !selected && item.childCount > 0 && (
        <span className="graph-card__more" title={plural(item.childCount, "answer")}>
          <span>{item.childCount}</span>
          <ChevronRight aria-hidden="true" />
        </span>
      )}
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  );
});
