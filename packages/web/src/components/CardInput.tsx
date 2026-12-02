/**
 * The input of the active card of the graph (§9.2, view 0): what is written there goes to Eugenia
 * about that element. Enter does what is most natural for it — discuss a page, answer a
 * flashcard (judged at once, in the card), reply to a discussion; save a note without an AI; ask
 * a question for a reader —, the buttons below it do the rest (quiz, questions about the branch,
 * note, extraction), and so do its commands (`/quiz`, `/note`, `/ask`, `/discuss`, `/extract`,
 * `/edit`, `/page`), listed as soon as `/` is typed. A long text pasted into a category offers to
 * extract its knowledge. What is typed stays with the element until it is sent (a draft). The
 * activities open in the window over the graph, the message already sent.
 */
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  Eye,
  GraduationCap,
  Highlighter,
  MessageCircleQuestion,
  MessageSquare,
  MessagesSquare,
  PanelTop,
  Pencil,
  SendHorizontal,
  StickyNote,
} from "lucide-react";
import { flashcardsUnder, isCategory, knowledgeOf, type WikiNode } from "@openeugenia/core";
import { conversationPage, conversationsOf, type GraphItem } from "../lib/graph.ts";
import type { Derived } from "../lib/workspace.ts";
import { formatPercent, plural } from "../lib/format.ts";
import { useDerived } from "../lib/hooks.ts";
import { saveNote } from "../lib/notes.ts";
import {
  judgeAnswer,
  loadCard,
  recordAnswer,
  selfFeedback,
  SELF_SCORES,
  type CardContent,
} from "../lib/quiz.ts";
import { hasAI } from "../lib/settings.ts";
import { useSettings } from "../store/settings.ts";
import { errorMessage, toast } from "../store/ui.ts";
import { useWiki } from "../store/wiki.ts";
import { Spinner } from "./common.tsx";
import { useGraph, type CardInputHandle } from "./GraphContext.ts";
import { Markdown } from "./Markdown.tsx";
import { scoreTone } from "./QuizAnswers.tsx";

/** What Enter does with the text typed. */
type Verb = "discuss" | "reply" | "answer" | "note" | "ask";

const VERBS: Record<Verb, { hint: string; send: string }> = {
  discuss: { hint: "discuss", send: "Send" },
  reply: { hint: "reply", send: "Reply" },
  answer: { hint: "answer", send: "Answer" },
  note: { hint: "save the note", send: "Save the note" },
  ask: { hint: "ask", send: "Ask" },
};

/** An action of the input: a command (`/note`), and a button for some of them. */
interface Action {
  command: string;
  /** Its button. */
  label: string;
  /** In the list of the commands. */
  description: string;
  icon: ReactNode;
  /** What follows the command (or what is typed, for its button) goes with it. */
  takesText: boolean;
  /** Shown as a button under the input. */
  button: boolean;
  /** Put forward (a quiz due). */
  due?: boolean;
  run(text: string): void;
}

/** Texts typed and not sent yet, by element (they stay while the graph moves). */
const drafts = new Map<string, string>();

/** A long text pasted: its knowledge may be extracted. */
function longText(text: string): boolean {
  return text.length >= 400 || text.split("\n").length >= 6;
}

function short(title: string): string {
  return title.length > 32 ? `${title.slice(0, 30)}…` : title;
}

/** The category questions about an element are asked in: itself, else the nearest above it. */
function categoryOf(derived: Derived, item: GraphItem): WikiNode {
  const { tree, hierarchy } = derived;
  let node: WikiNode | undefined;
  if (item.discussion) {
    const place = hierarchy.placeOf.get(item.discussion.path);
    node = place ? tree.nodes.get(place) : undefined;
  } else {
    const page = item.source ?? item.node;
    node =
      page?.type === "source" ? (page.filedIn ? tree.nodes.get(page.filedIn) : undefined) : page;
  }
  while (node && !isCategory(node))
    node = node.parentId ? tree.nodes.get(node.parentId) : undefined;
  return node ?? tree.nodes.get(tree.rootId)!;
}

export function CardInput({ item }: { item: GraphItem }) {
  const derived = useDerived();
  const { owner, editable, mastery, threshold, openActivity, openPage, input, talking, talk } =
    useGraph();
  const ai = useSettings((s) => hasAI(s.settings));
  const workspace = useWiki((s) => s.workspace?.key ?? "");
  const draftKey = `${workspace}:${item.id}`;
  const [text, setText] = useState(() => drafts.get(draftKey) ?? "");
  // The list of the commands: its highlighted one; closed by Escape until the text changes.
  const [highlight, setHighlight] = useState(0);
  const [closed, setClosed] = useState(false);
  const [offer, setOffer] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const answer = useRef<AnswerHandle | null>(null);
  const listId = useId();

  const page = item.source ?? item.node;
  const title = short(item.title);
  const tree = derived.tree;
  const record = page?.type === "source" && !owner && !page.isPublic && !page.virtual;
  const scope = categoryOf(derived, item);
  const quizNode =
    item.kind === "category" || item.kind === "knowledge"
      ? item.node
      : item.kind === "flashcard" && item.node
        ? knowledgeOf(tree, item.node)
        : undefined;
  const cards = quizNode ? flashcardsUnder(tree, quizNode.id).length : 0;
  const level = quizNode ? mastery.get(quizNode.id)?.value : undefined;
  const due = level !== undefined && level < threshold;

  const verb: Verb | null =
    item.kind === "flashcard"
      ? editable
        ? "answer"
        : ai
          ? "ask"
          : null
      : item.kind === "discussion"
        ? editable && ai
          ? "reply"
          : null
        : editable
          ? ai || talking === item.id
            ? "discuss"
            : "note"
          : ai
            ? "ask"
            : null;
  // In the discussion mode, on its page: a new conversation about it.
  const here = talking !== null && talking === page?.id;

  /** A question asked from an element that is not the category it is asked in names it. */
  const question = (typed: string): string =>
    scope.id === item.id ? typed : `About “${item.title}”: ${typed}`;
  const note = async (typed: string): Promise<void> => {
    if (!page) return;
    if (ai) {
      openActivity(
        { name: "discussion", about: page.id, kind: "note" },
        typed ? { message: typed } : undefined,
      );
      return;
    }
    if (!typed) return;
    try {
      await saveNote(page.id, typed);
      toast(`Note saved on “${page.title}”.`, "success");
    } catch (error) {
      toast(errorMessage(error), "error");
    }
  };

  const actions: Action[] = [];
  if (owner && editable && quizNode && cards > 0)
    actions.push({
      command: "quiz",
      label: `Quiz me · ${plural(cards, "card")}${level !== undefined ? ` · ${formatPercent(level)}` : ""}`,
      description: `Review the flashcards of “${short(quizNode.title)}”`,
      icon: <GraduationCap aria-hidden="true" />,
      takesText: false,
      button: item.kind !== "flashcard",
      due,
      run: () => openActivity({ name: "quiz", id: quizNode.id }, { start: true }),
    });
  if (editable && ai && page && item.kind !== "discussion")
    actions.push({
      command: "discuss",
      label: "Discuss",
      description: `Discuss “${title}” with Eugenia`,
      icon: <MessageSquare aria-hidden="true" />,
      takesText: true,
      button: verb !== "discuss",
      run: (typed) => talk(page.id, typed ? { text: typed } : {}),
    });
  // The discussion mode: the conversations of the page, under it.
  const conversations = page ? conversationsOf(derived, page.id) : [];
  if (owner && page && !page.virtual && !here && item.kind !== "discussion")
    actions.push({
      command: "talk",
      label: conversations.length > 0 ? `Discussions · ${conversations.length}` : "Discussions",
      description: `The conversations on “${title}”, under it (D)`,
      icon: <MessagesSquare aria-hidden="true" />,
      takesText: false,
      button: true,
      run: () => talk(page.id),
    });
  if (ai)
    actions.push({
      command: "ask",
      label:
        scope.id !== item.id
          ? `Ask “${short(scope.title)}”`
          : scope.id === tree.rootId
            ? "Ask the wiki"
            : "Ask the branch",
      description: `A question about the wiki, searched in “${short(scope.title)}”`,
      icon: <MessageCircleQuestion aria-hidden="true" />,
      takesText: true,
      button: verb !== "ask" && item.kind === "category",
      run: (typed) =>
        openActivity(
          { name: "ask", id: scope.id },
          typed ? { message: question(typed) } : undefined,
        ),
    });
  if (editable && page)
    actions.push({
      command: "note",
      label: "Note",
      description: `A quick note on “${title}”`,
      icon: <StickyNote aria-hidden="true" />,
      takesText: true,
      button: verb !== "note",
      run: (typed) => void note(typed),
    });
  if (editable && item.kind === "category" && item.node)
    actions.push({
      command: "extract",
      label: "Extract",
      description: "Extract the knowledge of a text into this category",
      icon: <Highlighter aria-hidden="true" />,
      takesText: true,
      button: false,
      run: (typed) =>
        openActivity({ name: "extract", id: item.node!.id }, typed ? { text: typed } : undefined),
    });
  if (editable && item.kind === "source" && item.node && !record && !item.node.virtual)
    actions.push({
      command: "extract",
      label: "Extract knowledge",
      description: "Extract the knowledge of this source",
      icon: <Highlighter aria-hidden="true" />,
      takesText: false,
      button: true,
      run: () => openActivity({ name: "extract", id: item.node!.id }),
    });
  if (editable && item.discussion)
    actions.push({
      command: "extract",
      label: "Extract knowledge",
      description: "Extract the knowledge of this discussion",
      icon: <Highlighter aria-hidden="true" />,
      takesText: false,
      button: true,
      run: () => openActivity({ name: "extract", discussion: item.discussion!.path }),
    });
  if (editable && item.node && !item.node.virtual)
    actions.push({
      command: "edit",
      label: "Edit",
      description: `Edit “${title}”`,
      icon: <Pencil aria-hidden="true" />,
      takesText: false,
      button: false,
      run: () => openActivity({ name: "edit", id: item.node!.id }),
    });
  actions.push({
    command: "page",
    label: "Page",
    description: "Its page, with every action on it",
    icon: <PanelTop aria-hidden="true" />,
    takesText: false,
    button: false,
    run: () => openPage(item.id),
  });

  /** The text, kept as the draft of this element. */
  const change = (next: string): void => {
    setText(next);
    setClosed(false);
    setHighlight(0);
    if (next) drafts.set(draftKey, next);
    else drafts.delete(draftKey);
    if (!longText(next)) setOffer(false);
  };
  const clear = (): void => change("");

  // The list of the commands, while the first word is being typed after `/`.
  const listed = /^\/\S*$/.test(text) && !closed;
  const matches = listed
    ? actions.filter((a) => a.command.startsWith(text.slice(1).toLowerCase()))
    : [];
  const open = listed && matches.length > 0;
  const chosen = matches[Math.min(highlight, matches.length - 1)];

  const choose = (action: Action): void => {
    if (action.takesText) {
      change(`/${action.command} `);
      field.current?.focus();
      return;
    }
    clear();
    action.run("");
  };

  const submit = (): void => {
    if (open && chosen) return choose(chosen);
    const value = text.trim();
    const command = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(value);
    const action = command && actions.find((a) => a.command === command[1]!.toLowerCase());
    if (action) {
      clear();
      action.run((command[2] ?? "").trim());
      return;
    }
    if (!verb || (!value && verb !== "answer")) return;
    if (verb === "answer") {
      if (!value && ai) return;
      clear();
      answer.current?.answer(value);
      return;
    }
    clear();
    switch (verb) {
      case "discuss":
        talk(page!.id, { text: value });
        break;
      case "reply":
        talk(conversationPage(derived, item.discussion!), {
          conversation: item.discussion!.path,
          text: value,
        });
        break;
      case "note":
        void note(value);
        break;
      case "ask":
        openActivity({ name: "ask", id: scope.id }, { message: question(value) });
        break;
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing) return;
    if (open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      const step = event.key === "ArrowDown" ? 1 : -1;
      setHighlight(
        (h) => (Math.min(h, matches.length - 1) + step + matches.length) % matches.length,
      );
      event.preventDefault();
    } else if (open && event.key === "Tab" && chosen) {
      choose(chosen);
      event.preventDefault();
    } else if (event.key === "Enter" && !event.shiftKey) {
      submit();
      event.preventDefault();
    } else if (event.key === "Escape") {
      // The list closes first; then the graph has the keys again (the text stays).
      if (open) setClosed(true);
      else field.current?.closest<HTMLElement>(".react-flow__node")?.focus({ preventScroll: true });
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    const pasted = event.clipboardData.getData("text/plain");
    if (editable && item.kind === "category" && longText(pasted)) setOffer(true);
  };

  // Grows with its text, up to a few lines.
  useEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [text]);

  // The keys of the graph reach it (Enter, `/`).
  useEffect(() => {
    const handle: CardInputHandle = {
      focus: (prefill) => {
        const el = field.current;
        if (!el) return false;
        if (prefill !== undefined) change(prefill);
        el.focus({ preventScroll: true });
        return true;
      },
    };
    input.current = handle;
    return () => {
      if (input.current === handle) input.current = null;
    };
  });

  const buttons = actions.filter((a) => a.button);
  // (In the discussion mode, they are all under the page.)
  const latest = here ? undefined : conversations[0];
  if (!verb && buttons.length === 0) return null;
  const extract = actions.find((a) => a.command === "extract" && a.takesText);
  const label = {
    discuss: `Write to Eugenia about ${item.title}`,
    reply: `Reply to ${item.title}`,
    answer: `Your answer to ${item.title}`,
    note: `Note on ${item.title}`,
    ask: `Ask Eugenia about ${item.title}`,
  };
  const placeholder = {
    discuss: here ? `A new conversation on “${title}”…` : `Discuss “${title}” with Eugenia…`,
    reply: "Reply to this discussion…",
    answer: "Your answer…",
    note: `A note on “${title}”…`,
    ask: `Ask Eugenia about “${title}”…`,
  };

  return (
    <div className="card-input nodrag nopan nowheel">
      {verb && (
        <>
          <div className="card-input__field">
            <textarea
              ref={field}
              className="card-input__text"
              rows={1}
              value={text}
              aria-label={label[verb]}
              placeholder={placeholder[verb]}
              aria-autocomplete="list"
              aria-controls={open ? listId : undefined}
              aria-activedescendant={open && chosen ? `${listId}-${chosen.command}` : undefined}
              onChange={(e) => change(e.target.value)}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
            />
            <button
              type="button"
              className="oe-button oe-button--ghost oe-button--sm icon-only"
              aria-label={VERBS[verb].send}
              title={`${VERBS[verb].send} (Enter)`}
              onClick={submit}
            >
              <SendHorizontal aria-hidden="true" />
            </button>
          </div>
          {open && (
            <ul className="card-input__commands" id={listId} role="listbox" aria-label="Commands">
              {matches.map((a) => (
                <li
                  key={a.command}
                  id={`${listId}-${a.command}`}
                  role="option"
                  aria-selected={a === chosen}
                  className="card-input__command"
                  onMouseDown={(e) => {
                    // Keeps the cursor in the input.
                    e.preventDefault();
                    choose(a);
                  }}
                >
                  {a.icon} <code>/{a.command}</code> <span className="muted">{a.description}</span>
                </li>
              ))}
            </ul>
          )}
          {offer && extract && (
            <div className="card-input__offer" role="status">
              <span>A long text: extract its knowledge into “{title}”?</span>
              <span className="card-input__row">
                <button
                  type="button"
                  className="oe-button oe-button--secondary oe-button--sm"
                  onClick={() => {
                    const pasted = text.trim();
                    clear();
                    extract.run(pasted);
                  }}
                >
                  <Highlighter aria-hidden="true" /> Extract its knowledge
                </button>
                <button
                  type="button"
                  className="oe-button oe-button--ghost oe-button--sm"
                  onClick={() => setOffer(false)}
                >
                  No, it is a message
                </button>
              </span>
            </div>
          )}
          {item.kind === "flashcard" && item.node && verb === "answer" && (
            <FlashcardAnswer card={item.node} ai={ai} handle={answer} />
          )}
          <span className="card-input__hint">
            <kbd className="kbd">↵</kbd> {VERBS[verb].hint} · <kbd className="kbd">⇧↵</kbd> new line
            · <kbd className="kbd">/</kbd> commands
          </span>
        </>
      )}
      {(buttons.length > 0 || (editable && latest)) && (
        <div className="card-input__row" role="group" aria-label={`With ${item.title}`}>
          {buttons.map((a) => (
            <button
              key={a.command}
              type="button"
              className={`oe-button oe-button--ghost oe-button--sm card-input__action${
                a.due ? " is-due" : ""
              }`}
              title={a.due ? "Below the reminder threshold: time to review" : a.description}
              onClick={() => {
                const typed = a.takesText ? text.trim() : "";
                if (typed) clear();
                a.run(typed);
              }}
            >
              {a.icon} {a.label}
            </button>
          ))}
          {editable && latest && page && (
            <button
              type="button"
              className="oe-button oe-button--ghost oe-button--sm card-input__action"
              title={`Continue “${latest.meta.title}”, in the discussion mode`}
              onClick={() => talk(page.id, { conversation: latest.path })}
            >
              <MessagesSquare aria-hidden="true" /> Continue “{short(latest.meta.title)}”
            </button>
          )}
        </div>
      )}
    </div>
  );
}

interface AnswerHandle {
  answer(text: string): void;
}

type AnswerState =
  | { phase: "idle" }
  | { phase: "busy" }
  /** Self-assessment: the expected answer shown, the user grades the answer. */
  | { phase: "grade"; answer: string; content: CardContent }
  | { phase: "done"; score: number; feedback: string; expected: string };

/**
 * A flashcard answered in its card: Eugenia judges the answer (else, or when she cannot, the user
 * grades it, the expected answer shown); the answer is recorded at once with its score.
 */
function FlashcardAnswer({
  card,
  ai,
  handle,
}: {
  card: WikiNode;
  ai: boolean;
  handle: { current: AnswerHandle | null };
}) {
  const [state, setState] = useState<AnswerState>({ phase: "idle" });

  const grade = async (typed: string): Promise<void> => {
    setState({ phase: "busy" });
    try {
      setState({ phase: "grade", answer: typed, content: await loadCard(card) });
    } catch (error) {
      toast(errorMessage(error), "error");
      setState({ phase: "idle" });
    }
  };
  const answer = async (typed: string): Promise<void> => {
    if (!ai) return grade(typed);
    setState({ phase: "busy" });
    let content: CardContent | null = null;
    try {
      content = await loadCard(card);
      const judged = await judgeAnswer(card, content, typed);
      await recordAnswer(card, content, { answer: typed, ...judged, self: false });
      setState({ phase: "done", ...judged, expected: content.answer });
    } catch (error) {
      toast(`${errorMessage(error)} Grade your answer yourself.`, "error");
      setState(content ? { phase: "grade", answer: typed, content } : { phase: "idle" });
    }
  };
  const self = async (score: number): Promise<void> => {
    if (state.phase !== "grade") return;
    const { answer: typed, content } = state;
    setState({ phase: "busy" });
    const feedback = selfFeedback(score, content);
    try {
      await recordAnswer(card, content, { answer: typed, score, feedback, self: true });
      setState({ phase: "done", score, feedback, expected: content.answer });
    } catch (error) {
      toast(errorMessage(error), "error");
      setState({ phase: "grade", answer: typed, content });
    }
  };
  handle.current = { answer: (typed) => void answer(typed) };

  switch (state.phase) {
    case "busy":
      return (
        <p className="muted small" role="status">
          <Spinner small label="Eugenia reads your answer" />{" "}
          {ai ? "Eugenia reads your answer…" : "Loading the expected answer…"}
        </p>
      );
    case "grade":
      return (
        <div className="card-input__result" role="group" aria-label="Grade your answer">
          <span className="card-face__label">Expected answer</span>
          <Markdown text={state.content.answer} path={card.indexPath} />
          <span className="card-input__row">
            {SELF_SCORES.map(({ score, label }) => (
              <button
                key={score}
                type="button"
                className="oe-button oe-button--secondary oe-button--sm"
                onClick={() => void self(score)}
              >
                {score === 0.5 ? "½" : score} — {label}
              </button>
            ))}
          </span>
        </div>
      );
    case "done":
      return (
        <div className="card-input__result" role="status" aria-label="Your answer, judged">
          <span className="card-input__row">
            <span className={`oe-badge ${scoreTone(state.score)}`} title="Score">
              {formatPercent(state.score)}
            </span>
            <span className="muted small">Recorded: your mastery follows.</span>
          </span>
          <Markdown text={state.feedback} path={card.indexPath} />
          <span className="card-face__label">Expected answer</span>
          <Markdown text={state.expected} path={card.indexPath} />
        </div>
      );
    case "idle":
      return (
        <button
          type="button"
          className="oe-button oe-button--ghost oe-button--sm card-input__reveal"
          onClick={() => void grade("")}
        >
          <Eye aria-hidden="true" /> I don't know: show the answer
        </button>
      );
  }
}
