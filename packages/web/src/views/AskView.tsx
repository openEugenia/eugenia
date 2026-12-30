/**
 * Questions about the tree (§8.5). The search covers the whole common hierarchy of the scope:
 * categories and knowledge, the references filed in them (and the sections of their index), the
 * discussions placed in them. Elements are found by their words, by their meaning (with search by
 * meaning set up) and by going down the tree from the descriptions, as the user chose; Eugenia then
 * answers from what was found only, citing it.
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  BookOpen,
  FolderSearch,
  ListTree,
  Save,
  Send,
  Sparkles,
  Square,
} from "lucide-react";
import { isCategory, newMessage } from "@openeugenia/core";
import {
  citedIds,
  isAbortError,
  streamAnswer,
  type KnowledgeExcerpt,
  type WikiSearchStep,
} from "@openeugenia/ai";
import { Breadcrumb, InfoBox, Spinner } from "../components/common.tsx";
import { Markdown } from "../components/Markdown.tsx";
import { NodePicker } from "../components/NodePicker.tsx";
import { taskContext } from "../lib/ai.ts";
import { commitDiscussion, newConversation, saveMessages } from "../lib/conversation.ts";
import { elementLink } from "../lib/discussions.ts";
import { peekHandoff, takeHandoff } from "../lib/handoff.ts";
import { useCanEdit, useDerived, useIsOwner, useReveal } from "../lib/hooks.ts";
import { branchInvolvesPrivate, searchWiki } from "../lib/retrieval.ts";
import { href, navigate } from "../lib/router.ts";
import { hasEmbeddings } from "../lib/settings.ts";
import { useSettings } from "../store/settings.ts";
import { errorMessage, toast } from "../store/ui.ts";
import { useWiki } from "../store/wiki.ts";

interface Step {
  kind: WikiSearchStep["kind"];
  titles: string[];
}

/** Element the answer is based on. */
interface Consulted extends Omit<KnowledgeExcerpt, "content"> {
  cited: boolean;
}

const STEP_LABELS: Record<Step["kind"], string> = {
  found: "Found",
  opened: "Goes down into",
  kept: "Keeps",
};

export function AskView({ id }: { id?: string }) {
  const derived = useDerived();
  const owner = useIsOwner();
  const editable = useCanEdit();
  const settings = useSettings((s) => s.settings);
  const scope =
    derived.tree.nodes.get(id ?? derived.tree.rootId) ??
    derived.tree.nodes.get(derived.tree.rootId)!;
  const [question, setQuestion] = useState("");
  const [asked, setAsked] = useState("");
  const [steps, setSteps] = useState<Step[]>([]);
  const [answer, setAnswer] = useState("");
  const [consulted, setConsulted] = useState<Consulted[]>([]);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(false);
  const [picker, setPicker] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const response = useReveal<HTMLElement>();

  // Opened from the input of a card of the graph: its question is asked at once.
  const [handoff] = useState(() => peekHandoff({ name: "ask", ...(id ? { id } : {}) }));
  const askNow = useRef<((text: string) => void) | null>(null);
  useEffect(() => {
    const message = handoff?.message;
    if (!message) return;
    const timer = setTimeout(() => {
      if (takeHandoff(handoff)) askNow.current?.(message);
    }, 0);
    return () => clearTimeout(timer);
  }, [handoff]);

  const run = (e: FormEvent): void => {
    e.preventDefault();
    void ask(question);
  };
  askNow.current = (text) => {
    setQuestion(text);
    void ask(text);
  };

  const ask = async (typed: string): Promise<void> => {
    const text = typed.trim();
    if (!text || running || !useWiki.getState().workspace) return;
    setAsked(text);
    setSteps([]);
    setAnswer("");
    setConsulted([]);
    setDone(false);
    setRunning(true);
    const controller = new AbortController();
    abort.current = controller;
    try {
      const involvesPrivate = owner && branchInvolvesPrivate(derived, scope.id);
      const context = await taskContext(involvesPrivate, controller.signal);
      const knowledge = await searchWiki(context, derived, owner, text, scope.id, {
        onStep: ({ kind, elements }) =>
          setSteps((s) => [...s, { kind, titles: elements.map((e) => e.title) }]),
      });
      let written = "";
      for await (const piece of streamAnswer(context, { question: text, knowledge })) {
        if (!written) response.reveal();
        written += piece;
        setAnswer(written);
      }
      const cited = new Set(citedIds(written));
      const list = knowledge.map((k): Consulted => ({ ...k, cited: cited.has(k.id) }));
      setConsulted(list.sort((a, b) => Number(b.cited) - Number(a.cited)));
      setDone(true);
    } catch (error) {
      if (!isAbortError(error)) toast(errorMessage(error), "error");
    } finally {
      setRunning(false);
      abort.current = null;
    }
  };

  const save = async (): Promise<void> => {
    if (!answer) return;
    const question = newMessage("user", asked);
    const { path, doc } = await saveMessages(
      { path: null, doc: newConversation(asked, { about: scope.id, kind: "question" }) },
      [question, newMessage("eugenia", answer, { parent: question.meta!.id! })],
    );
    await commitDiscussion(path, `Question — ${doc.fields.title}`);
    toast("Question saved in your discussions.", "success");
    navigate({ name: "discussion", path });
  };

  const cited = consulted.filter((c) => c.cited);

  return (
    <div className="page">
      <Breadcrumb tree={derived.tree} node={scope} />
      <h1>Questions about the wiki</h1>
      <p className="muted">
        Scope: <strong>{scope.title}</strong>{" "}
        <button
          type="button"
          className="oe-button oe-button--ghost oe-button--sm"
          onClick={() => setPicker(true)}
        >
          Change
        </button>
      </p>
      <p className="muted small">
        Eugenia searches the whole tree of this scope: knowledge, the references filed in it (and
        the index of their content), the discussions. She answers from what she finds there only,
        and cites it.
        {owner && !hasEmbeddings(settings) && (
          <>
            {" "}
            Set up search by meaning in the <a href={href({ name: "settings" })}>settings</a> so
            that she also finds elements by their meaning.
          </>
        )}
      </p>
      {!owner && <InfoBox>Only the public part of this wiki is consulted.</InfoBox>}
      <form className="composer" style={{ position: "static" }} onSubmit={run}>
        <textarea
          className="oe-textarea"
          placeholder="What does my wiki say about…?"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          aria-label="Your question"
        />
        <div className="actions">
          {running ? (
            <button
              type="button"
              className="oe-button oe-button--secondary"
              onClick={() => abort.current?.abort()}
            >
              <Square aria-hidden="true" /> Stop
            </button>
          ) : (
            <button type="submit" className="oe-button" disabled={!question.trim()}>
              <Send aria-hidden="true" /> Ask Eugenia
            </button>
          )}
        </div>
      </form>
      {(steps.length > 0 || running) && (
        <section className="section">
          <h2>Search</h2>
          <ul className="steps-log">
            <li>
              <BookOpen aria-hidden="true" /> Reading the descriptions of "{scope.title}"
            </li>
            {steps.map((s, i) => (
              <li key={i}>
                {s.kind === "found" ? (
                  <Sparkles aria-hidden="true" />
                ) : s.kind === "opened" ? (
                  <FolderSearch aria-hidden="true" />
                ) : (
                  <BookOpen aria-hidden="true" />
                )}
                {STEP_LABELS[s.kind]} {s.titles.map((t) => `"${t}"`).join(", ")}
              </li>
            ))}
            {running && !answer && (
              <li>
                <Spinner small /> Eugenia is searching…
              </li>
            )}
          </ul>
        </section>
      )}
      {answer && (
        <section ref={response.ref} className="section oe-card">
          <span className="oe-eyebrow" style={{ fontSize: "var(--oe-font-size-xs)" }}>
            Answer
          </span>
          <Markdown text={answer} path={scope.indexPath} />
          {done && cited.length === 0 && (
            <p className="small" style={{ display: "flex", gap: "0.4rem", alignItems: "center" }}>
              <AlertTriangle aria-hidden="true" className="inline-icon" /> This answer cites no
              element of your wiki.
            </p>
          )}
          {done && consulted.length > 0 && (
            <div className="section">
              <h3 className="small">Based on</h3>
              <ul className="link-list">
                {consulted.map((c) => {
                  const link = elementLink(derived.tree, derived.discussionById, c.id);
                  return (
                    <li key={c.id}>
                      <ListTree aria-hidden="true" />
                      {link ? <a href={link.href}>{c.title}</a> : <span>{c.title}</span>}
                      <span className="muted small">
                        {[c.type, c.path.join(" › ")].filter(Boolean).join(" · ")}
                        {c.cited ? "" : " · read, not cited"}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          {done && editable && (
            <div className="actions">
              <button
                type="button"
                className="oe-button oe-button--secondary oe-button--sm"
                onClick={() => void save()}
              >
                <Save aria-hidden="true" /> Save as a discussion
              </button>
            </div>
          )}
        </section>
      )}
      {picker && (
        <NodePicker
          open
          title="Scope of the question"
          tree={derived.tree}
          filter={(n) => isCategory(n)}
          onClose={() => setPicker(false)}
          onSelect={(n) => {
            setPicker(false);
            navigate({ name: "ask", id: n.id });
          }}
        />
      )}
    </div>
  );
}
