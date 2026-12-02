/**
 * The answers given to a flashcard in the quizzes, in the flashcard itself (its card in the graph,
 * its page): the latest first, each with its score, its date and what the user typed — on the page,
 * Eugenia's feedback and the quiz it comes from too. Quizzes are private: only the owner sees them.
 */
import { useMemo } from "react";
import type { QuizEvent } from "@openeugenia/core";
import { formatDateTime, formatPercent, plural } from "../lib/format.ts";
import { useDerived, useIsOwner } from "../lib/hooks.ts";
import { href } from "../lib/router.ts";
import { Markdown } from "./Markdown.tsx";

/** The answers to a flashcard, the latest first. */
export function useQuizAnswers(cardId: string): QuizEvent[] {
  const derived = useDerived();
  return useMemo(
    () =>
      derived.quizEvents.filter((e) => e.card === cardId).sort((a, b) => b.at.localeCompare(a.at)),
    [derived.quizEvents, cardId],
  );
}

/** The tone of the badge of a score: known, partly known, to review. */
export function scoreTone(score: number): string {
  if (score >= 0.8) return "oe-badge--success";
  if (score >= 0.5) return "oe-badge--warning";
  return "oe-badge--danger";
}

export function QuizAnswers({
  cardId,
  limit,
  detailed = false,
}: {
  cardId: string;
  /** At most this many (the latest); the others are on the page of the flashcard. */
  limit?: number;
  /** With Eugenia's feedback and a link to each quiz. */
  detailed?: boolean;
}) {
  const owner = useIsOwner();
  const answers = useQuizAnswers(cardId);
  if (!owner) return null;
  const shown = limit === undefined ? answers : answers.slice(0, limit);
  return (
    <section className="quiz-answers" aria-label="Your answers">
      <span className="card-face__label">Your answers</span>
      {answers.length === 0 ? (
        <p className="muted small">No answer yet: this flashcard has not been quizzed.</p>
      ) : (
        <ol className="quiz-answers__list">
          {shown.map((e, i) => (
            <li key={`${e.at}-${i}`} className="quiz-answer">
              <span className="quiz-answer__head">
                <span className={`oe-badge ${scoreTone(e.score)}`} title="Score">
                  {formatPercent(e.score)}
                </span>
                <time dateTime={e.at}>{formatDateTime(e.at)}</time>
                {e.self && <span className="muted">self-assessment</span>}
                {detailed && e.source && (
                  <a href={href({ name: "discussion", path: e.source })}>The quiz</a>
                )}
              </span>
              {e.answer ? (
                <p className="quiz-answer__text">{e.answer}</p>
              ) : (
                <p className="quiz-answer__text muted">No answer typed.</p>
              )}
              {detailed && e.feedback && (
                <div className="quiz-answer__feedback">
                  <Markdown text={e.feedback} path={e.source ?? ""} />
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
      {answers.length > shown.length && (
        <p className="muted small">
          {plural(answers.length - shown.length, "earlier answer")} on the page of the flashcard.
        </p>
      )}
    </section>
  );
}
