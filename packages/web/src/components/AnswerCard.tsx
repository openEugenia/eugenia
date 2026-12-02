/**
 * An answer given to a flashcard (§8.3), in the extension of the flashcard in the graph (§9.2,
 * view 0): its score, its date and what the user typed; active, Eugenia's feedback and the
 * expected answer too. Quizzes are private: only the owner sees them.
 */
import { memo } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { CircleCheck } from "lucide-react";
import { parseFlashcardBody, parsePage } from "@openeugenia/core";
import type { GraphItem } from "../lib/graph.ts";
import { formatDateTime, formatPercent } from "../lib/format.ts";
import { useText } from "../lib/hooks.ts";
import { CardInput } from "./CardInput.tsx";
import type { GraphCardNode } from "./GraphCard.tsx";
import { Markdown } from "./Markdown.tsx";
import { scoreTone } from "./QuizAnswers.tsx";

export const AnswerCard = memo(function AnswerCard({ data, selected }: NodeProps<GraphCardNode>) {
  return <Answer item={data.item} branch={data.branch} selected={!!selected} />;
});

const Answer = memo(function Answer({
  item,
  branch,
  selected,
}: {
  item: GraphItem;
  branch: boolean;
  selected: boolean;
}) {
  const event = item.answer!;
  return (
    <div
      className={`graph-card graph-card--answer${selected ? " is-selected" : ""}${
        branch ? " is-branch" : ""
      }`}
    >
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <div className="graph-card__head">
        <span className="graph-card__kind">
          <CircleCheck aria-hidden="true" /> <span>Answer</span>
        </span>
        <span className={`oe-badge ${scoreTone(event.score)}`} title="Score">
          {formatPercent(event.score)}
        </span>
      </div>
      <span className={`graph-card__title${event.answer?.trim() ? "" : " muted"}`}>
        {item.title}
      </span>
      <span className="graph-card__summary">
        <time dateTime={event.at}>{formatDateTime(event.at)}</time>
        {event.self ? " · self-assessment" : ""}
      </span>
      {selected && (
        <div className="graph-card__body nodrag nowheel nopan">
          {event.feedback && (
            <div className="graph-card__text" aria-label="Feedback">
              <Markdown text={event.feedback} path={event.source ?? ""} />
            </div>
          )}
          {item.card && !event.self && <Expected path={item.card.indexPath} />}
          <CardInput item={item} />
        </div>
      )}
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  );
});

/** The expected answer of the flashcard. */
function Expected({ path }: { path: string }) {
  const { data } = useText(path);
  const expected = data ? parseFlashcardBody(parsePage(data).body).answer : "";
  if (!expected) return null;
  return (
    <div className="graph-card__text">
      <span className="graph-card__label">Expected answer</span>
      <Markdown text={expected} path={path} />
    </div>
  );
}
