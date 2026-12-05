/**
 * Conversational quiz (§8.3): questions by increasing mastery, evaluation by Eugenia (or
 * self-assessment offline), mastery updated right away, quiz committed in one go at the end of
 * the session.
 */
import { useEffect, useRef, useState } from "react";
import {
  Brain,
  Check,
  CircleStop,
  ExternalLink,
  Eye,
  Pencil,
  RotateCcw,
  Send,
  Sparkles,
} from "lucide-react";
import {
  applyEvaluation,
  currentMastery,
  dayNumber,
  discussionEntries,
  newDiscussionDocument,
  newDiscussionPath,
  findIndexNode,
  sortForQuiz,
  writeDiscussion,
  type CardState,
  type DiscussionDocument,
  type DiscussionMessage,
  type WikiNode,
} from "@openeugenia/core";
import { evaluateAnswer, type Evaluation } from "@openeugenia/ai";
import { MasteryMeter } from "../components/charts.tsx";
import { Breadcrumb, EmptyState, ErrorBox, InfoBox, Spinner } from "../components/common.tsx";
import { Markdown } from "../components/Markdown.tsx";
import { taskContext } from "../lib/ai.ts";
import { formatPercent, plural } from "../lib/format.ts";
import { peekHandoff, takeHandoff } from "../lib/handoff.ts";
import { useCanEdit, useDerived, useReveal } from "../lib/hooks.ts";
import { useSourceIndex } from "../lib/indexing.ts";
import { quizCards } from "../lib/graph.ts";
import { loadCard, type CardContent } from "../lib/quiz.ts";
import { href } from "../lib/router.ts";
import { hasAI } from "../lib/settings.ts";
import { useSettings } from "../store/settings.ts";
import { errorMessage, toast } from "../store/ui.ts";
import { useWiki } from "../store/wiki.ts";

interface Result {
  card: WikiNode;
  score: number;
  before: number;
  after: number;
}

const now = (): string => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

/**
 * Below Eugenia's feedback: the card's official answer and the full knowledge item, to see what
 * could have been added, with links to open or touch up the card in another tab without
 * interrupting the quiz.
 */
function CardReference({
  card,
  content,
  showAnswer,
}: {
  card: WikiNode;
  content: CardContent;
  showAnswer: boolean;
}) {
  const newTab = { target: "_blank", rel: "noopener", title: "Opens in a new tab" };
  return (
    <div className="message__reference">
      {showAnswer && (
        <div>
          <span className="message__reference-label">Expected answer</span>
          <Markdown text={content.answer} path={card.indexPath} />
        </div>
      )}
      {content.knowledge && content.knowledge !== content.answer && (
        <div>
          <span className="message__reference-label">Knowledge</span>
          <Markdown text={content.knowledge} path={card.indexPath} />
        </div>
      )}
      <div className="actions actions--start">
        <a
          className="oe-button oe-button--ghost oe-button--sm"
          href={href({ name: "node", id: card.id })}
          {...newTab}
        >
          <ExternalLink aria-hidden="true" /> Open the card
        </a>
        <a
          className="oe-button oe-button--ghost oe-button--sm"
          href={href({ name: "edit", id: card.id })}
          {...newTab}
        >
          <Pencil aria-hidden="true" /> Edit the card
        </a>
      </div>
    </div>
  );
}

export function QuizView({ id, section }: { id: string; section?: string }) {
  const derived = useDerived();
  const editable = useCanEdit();
  const settings = useSettings((s) => s.settings);
  const online = useWiki((s) => s.online);
  const node = derived.tree.nodes.get(id);
  // From a part of the index of a source: the index, to know what it proposed.
  const sourceIndex = useSourceIndex(section && node?.type === "source" ? node : undefined);
  const part =
    section && sourceIndex.index ? findIndexNode(sourceIndex.index.root, section) : undefined;
  const ready = !section || !sourceIndex.loading;
  const name = node ? (part && part.key ? `${node.title} › ${part.name}` : node.title) : "";
  const [phase, setPhase] = useState<"intro" | "running" | "finished">("intro");
  const [mode, setMode] = useState<"ai" | "self">(hasAI(settings) ? "ai" : "self");
  const [order, setOrder] = useState<WikiNode[]>([]);
  const [index, setIndex] = useState(0);
  const [content, setContent] = useState<CardContent | null>(null);
  // Content of the cards already asked, to show the official answer under each feedback.
  const [contents, setContents] = useState<Map<string, CardContent>>(new Map());
  const [answer, setAnswer] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [doc, setDoc] = useState<DiscussionDocument | null>(null);
  const [path, setPath] = useState<string | null>(null);
  const [results, setResults] = useState<Result[]>([]);
  const [states, setStates] = useState<Map<string, CardState>>(new Map());
  const [lastEvaluation, setLastEvaluation] = useState<Evaluation | null>(null);
  const latest = useReveal<HTMLDivElement>();
  const live = useRef({ path, answered: 0, phase, title: name });
  live.current = { path, answered: results.length, phase, title: name };

  // Opened from a card of the graph ("Quiz me"): the quiz starts at once, without its
  // introduction (the evaluation by Eugenia when an AI is set up, else the self-assessment).
  const [handoff] = useState(() =>
    peekHandoff({ name: "quiz", id, ...(section ? { section } : {}) }),
  );
  const begin = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!handoff?.start || !ready) return;
    const timer = setTimeout(() => {
      if (takeHandoff(handoff)) begin.current?.();
    }, 0);
    return () => clearTimeout(timer);
  }, [handoff, ready]);

  // Leaving the page during a quiz: the answers already given are committed.
  useEffect(
    () => () => {
      const { path: p, answered, phase: ph, title } = live.current;
      if (p && answered > 0 && ph === "running")
        void useWiki.getState().commit(`Quiz — ${title} (${answered} answer(s), interrupted)`, [p]);
    },
    [],
  );

  if (!node)
    return (
      <div className="page">
        <ErrorBox title="Page not found">This category does not exist.</ErrorBox>
      </div>
    );
  if (!editable)
    return (
      <div className="page">
        <InfoBox>
          Quizzes record your reviews in your private repository: open your wiki with a token to
          review.
        </InfoBox>
      </div>
    );
  const today = dayNumber(Date.now());
  const threshold = derived.config.mastery.reminder_threshold;
  const cards = sortForQuiz(quizCards(derived, node, part), derived.mastery, today);

  const save = async (next: DiscussionDocument, quizPath: string): Promise<void> => {
    await useWiki.getState().stage([writeDiscussion(quizPath, next)], `Quiz — ${name}`);
  };

  const ask = async (i: number, list: WikiNode[], current: DiscussionDocument): Promise<void> => {
    const card = list[i];
    if (!card) return;
    setBusy(true);
    setRevealed(false);
    setAnswer("");
    setLastEvaluation(null);
    try {
      const c = await loadCard(card);
      setContent(c);
      setContents((m) => new Map(m).set(card.id, c));
      setIndex(i);
      setDoc({
        ...current,
        messages: [
          ...current.messages,
          {
            role: "eugenia",
            timestamp: now(),
            content: c.question,
            meta: { card: card.id, role: "question" },
          },
        ],
      });
      latest.reveal();
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setBusy(false);
    }
  };

  const start = async (): Promise<void> => {
    const workspace = useWiki.getState().workspace;
    if (!workspace || cards.length === 0) return;
    const title = `Quiz — ${name}`;
    const quizPath = newDiscussionPath(workspace.config, title, discussionEntries(workspace));
    const fresh = newDiscussionDocument({
      title,
      kind: "quiz",
      scopeNode: node.id,
    });
    setOrder(cards);
    setPath(quizPath);
    setResults([]);
    setStates(new Map(derived.mastery));
    setPhase("running");
    await ask(0, cards, fresh);
  };
  begin.current = phase === "intro" ? () => void start() : null;

  const record = async (score: number, feedback: string, self: boolean): Promise<void> => {
    const card = order[index];
    if (!card || !doc || !path) return;
    const state = states.get(card.id);
    const before = state ? currentMastery(state, today) : derived.config.mastery.initial;
    const nextState = state
      ? applyEvaluation(state, score, today, derived.config.mastery)
      : undefined;
    const after = nextState ? currentMastery(nextState, today) : before;
    if (nextState) setStates((m) => new Map(m).set(card.id, nextState));
    const userText = answer.trim();
    const messages: DiscussionMessage[] = [
      ...doc.messages,
      ...(!self || userText
        ? [{ role: "user" as const, timestamp: now(), content: userText || "(no answer)" }]
        : []),
      {
        role: "eugenia",
        timestamp: now(),
        content: feedback,
        meta: { card: card.id, role: "feedback", score, ...(self ? { self: true } : {}) },
      },
    ];
    const next = { ...doc, fields: { ...doc.fields, updated: now() }, messages };
    setDoc(next);
    latest.reveal();
    setResults((r) => [...r, { card, score, before, after }]);
    await save(next, path);
  };

  const submit = async (): Promise<void> => {
    const card = order[index];
    if (!card || !content) return;
    setBusy(true);
    try {
      const context = await taskContext(!card.isPublic);
      const evaluation = await evaluateAnswer(context, {
        knowledge: content.knowledge,
        question: content.question,
        expected: content.answer,
        answer,
      });
      const parts = [evaluation.feedback];
      if (evaluation.missing.length) parts.push(`Missing: ${evaluation.missing.join("; ")}.`);
      if (evaluation.superfluous.length)
        parts.push(`Superfluous: ${evaluation.superfluous.join("; ")}.`);
      setLastEvaluation(evaluation);
      await record(evaluation.score, parts.join("\n\n"), false);
    } catch (error) {
      toast(`${errorMessage(error)} You can switch to self-assessment.`, "error");
    } finally {
      setBusy(false);
    }
  };

  const selfScore = async (score: number): Promise<void> => {
    const labels: Record<number, string> = { 0: "to review", 0.5: "partly", 1: "known" };
    // Self-assessment keeps a trace of the typed answer, if there is one.
    await record(
      score,
      `Self-assessment: ${labels[score]} (expected answer: ${content?.answer ?? ""}).`,
      true,
    );
  };

  const next = async (): Promise<void> => {
    if (!doc) return;
    if (index + 1 >= order.length) return finish();
    await ask(index + 1, order, doc);
  };

  const finish = async (): Promise<void> => {
    if (path && results.length > 0) {
      await useWiki
        .getState()
        .commit(`Quiz — ${name} (${plural(results.length, "answer")})`, [path]);
    }
    setPhase("finished");
  };

  const card = order[index];
  const answered = card ? results.some((r) => r.card.id === card.id) : false;
  const lastReply = doc?.messages.findLastIndex((m) => m.role === "eugenia") ?? -1;
  const mean = results.length
    ? results.reduce((s, r) => s + r.score, 0) / results.length
    : undefined;

  return (
    <div className="page">
      <Breadcrumb tree={derived.tree} node={node} />
      <h1>Quiz — {name}</h1>

      {phase === "intro" && !ready && <Spinner label="Loading the index" />}
      {phase === "intro" && ready && (
        <section className="oe-card">
          {cards.length === 0 ? (
            <EmptyState title="No flashcard to review">
              {node.type === "source"
                ? "None of the knowledge of this source is in your wiki yet: add some to review it."
                : "This branch does not contain any flashcard yet: add some to its atomic knowledge to review it."}
            </EmptyState>
          ) : (
            <>
              <p>
                {plural(cards.length, "flashcard")}, asked from the least to the best mastered. Stop
                whenever you want: each answer updates your mastery.
              </p>
              <fieldset className="oe-field" style={{ border: 0, padding: 0 }}>
                <legend className="oe-label">Evaluation of the answers</legend>
                <label className="check">
                  <input
                    type="radio"
                    name="mode"
                    checked={mode === "ai"}
                    disabled={!hasAI(settings)}
                    onChange={() => setMode("ai")}
                  />
                  <span>
                    By Eugenia, who compares your answer with the expected answer{" "}
                    {!hasAI(settings) && "(set up an AI in the settings)"}
                  </span>
                </label>
                <label className="check">
                  <input
                    type="radio"
                    name="mode"
                    checked={mode === "self"}
                    onChange={() => setMode("self")}
                  />
                  <span>
                    Self-assessment: you reveal the answer and grade yourself (0, ½ or 1), even
                    offline
                  </span>
                </label>
                {!online && mode === "ai" && (
                  <span className="oe-help">
                    Offline: only a local AI can evaluate your answers.
                  </span>
                )}
              </fieldset>
              <div className="actions actions--start">
                <button type="button" className="oe-button" onClick={() => void start()}>
                  <Brain aria-hidden="true" /> Start
                </button>
              </div>
            </>
          )}
        </section>
      )}

      {phase === "running" && (
        <section>
          <div
            className="actions"
            style={{ justifyContent: "space-between", marginBottom: "1rem" }}
          >
            <span className="small muted">
              Question {index + 1} of {order.length}
            </span>
            <button
              type="button"
              className="oe-button oe-button--ghost oe-button--sm"
              onClick={() => void finish()}
            >
              <CircleStop aria-hidden="true" /> Stop
            </button>
          </div>
          <div className="progress" aria-hidden="true">
            <span style={{ width: `${(results.length / Math.max(1, order.length)) * 100}%` }} />
          </div>
          <div className="conversation section">
            {doc?.messages.map((m, i) => {
              const cardId = m.meta?.role === "feedback" ? String(m.meta.card) : undefined;
              const reference = cardId ? derived.tree.nodes.get(cardId) : undefined;
              const referenceContent = cardId ? contents.get(cardId) : undefined;
              return (
                <div
                  key={i}
                  ref={i === lastReply ? latest.ref : undefined}
                  className={`message message--${m.role}`}
                >
                  <span className="message__who">
                    {m.role === "eugenia" ? "Eugenia" : "You"}
                    {typeof m.meta?.score === "number" && (
                      <span className="score">· score {formatPercent(m.meta.score as number)}</span>
                    )}
                  </span>
                  <div className="message__bubble">
                    <Markdown text={m.content} path={path ?? node.indexPath} />
                    {reference && referenceContent && (
                      <CardReference
                        card={reference}
                        content={referenceContent}
                        // Self-assessment already revealed the answer, repeated in the message.
                        showAnswer={m.meta?.self !== true}
                      />
                    )}
                  </div>
                </div>
              );
            })}
            {busy && <Spinner label="Eugenia is thinking" />}
          </div>
          {card && content && !answered && (
            <div className="composer">
              {mode === "self" && revealed && (
                <div className="oe-alert oe-alert--info">
                  <strong className="oe-alert__title">Expected answer</strong>
                  <Markdown text={content.answer} path={card.indexPath} />
                </div>
              )}
              <textarea
                className="oe-textarea"
                placeholder="Your answer…"
                value={answer}
                onChange={(e) => setAnswer(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && mode === "ai") void submit();
                }}
                aria-label="Your answer"
                autoFocus
              />
              <div className="actions">
                {mode === "ai" ? (
                  <>
                    <button
                      type="button"
                      className="oe-button oe-button--ghost oe-button--sm"
                      onClick={() => setMode("self")}
                    >
                      Switch to self-assessment
                    </button>
                    <button
                      type="button"
                      className="oe-button"
                      disabled={busy}
                      onClick={() => void submit()}
                    >
                      <Send aria-hidden="true" /> Answer
                    </button>
                  </>
                ) : !revealed ? (
                  <button type="button" className="oe-button" onClick={() => setRevealed(true)}>
                    <Eye aria-hidden="true" /> Reveal the answer
                  </button>
                ) : (
                  <>
                    <span className="small muted">Your grade:</span>
                    <button
                      type="button"
                      className="oe-button oe-button--secondary"
                      onClick={() => void selfScore(0)}
                    >
                      0 — to review
                    </button>
                    <button
                      type="button"
                      className="oe-button oe-button--secondary"
                      onClick={() => void selfScore(0.5)}
                    >
                      ½ — partly
                    </button>
                    <button type="button" className="oe-button" onClick={() => void selfScore(1)}>
                      1 — known
                    </button>
                  </>
                )}
              </div>
            </div>
          )}
          {card && answered && (
            <div className="composer">
              {(() => {
                const r = results[results.length - 1]!;
                return (
                  <p
                    className="small"
                    style={{
                      display: "flex",
                      gap: "0.75rem",
                      alignItems: "center",
                      flexWrap: "wrap",
                    }}
                  >
                    Mastery of "{r.card.title}":{" "}
                    <MasteryMeter value={r.before} threshold={threshold} /> →{" "}
                    <MasteryMeter value={r.after} threshold={threshold} />
                    {lastEvaluation &&
                      lastEvaluation.score > derived.config.mastery.success_threshold && (
                        <Check aria-label="Success" style={{ color: "var(--oe-color-success)" }} />
                      )}
                  </p>
                );
              })()}
              <div className="actions">
                <button type="button" className="oe-button" onClick={() => void next()} autoFocus>
                  {index + 1 >= order.length ? "Finish" : "Next question"}
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {phase === "finished" && (
        <section className="oe-card oe-card--featured">
          <h2 className="oe-card__title">
            <Sparkles aria-hidden="true" style={{ display: "inline", verticalAlign: "-0.15em" }} />{" "}
            Quiz finished
          </h2>
          {results.length === 0 ? (
            <p>No answer: nothing was saved.</p>
          ) : (
            <>
              <p>
                {plural(results.length, "answer")}, average score{" "}
                <strong>{formatPercent(mean)}</strong>. The quiz is saved in your{" "}
                <a href={href({ name: "discussions", kind: "quiz" })}>discussions</a>: it is the
                trace your mastery is recomputed from.
              </p>
              <table className="chart-table">
                <thead>
                  <tr>
                    <th>Flashcard</th>
                    <th>Score</th>
                    <th>Mastery</th>
                  </tr>
                </thead>
                <tbody>
                  {results.map((r, i) => (
                    <tr key={i}>
                      <td>
                        <a href={href({ name: "node", id: r.card.id })}>{r.card.title}</a>
                      </td>
                      <td>{formatPercent(r.score)}</td>
                      <td>
                        {formatPercent(r.before)} → {formatPercent(r.after)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          <div className="actions actions--start">
            <button type="button" className="oe-button" onClick={() => setPhase("intro")}>
              <RotateCcw aria-hidden="true" /> Start another quiz
            </button>
            <a className="oe-button oe-button--ghost" href={href({ name: "node", id: node.id })}>
              Back to "{node.title}"
            </a>
          </div>
        </section>
      )}
    </div>
  );
}
