/**
 * The input of the active card of the graph (§9.2, view 0): what is written there goes to Eugenia
 * about that element — every element can start a discussion: a page, a knowledge item or a
 * flashcard to add (about its source), an answer (about its flashcard), a group (about its page).
 * Enter does what is most natural for it — discuss (the conversation starts in the discussions of
 * the page), answer a flashcard (judged at once, the answer added under it), reply to a discussion
 * or under a message; save a note without an AI; ask a question for a reader; in the library,
 * search its sources. As soon as the input has the focus, its commands are listed under it, over
 * the graph (`/quiz`, `/ask`, `/note`, `/extract`, `/import`, `/add`, `/review`, `/edit`,
 * `/move`, `/delete`, `/page`…): the arrow keys choose one, typing `/` filters them; they step
 * aside while a message is written (`/note …` still sends one as a note). Once a message is sent,
 * or with Escape, the graph has the keys again. A long text pasted into a category offers to extract its knowledge. What is
 * typed stays with the element until it is sent (a draft). The activities open in the window over
 * the graph, the message already sent.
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
  BookPlus,
  CheckCheck,
  Eye,
  FilePlus2,
  FileUp,
  FolderPlus,
  GraduationCap,
  Highlighter,
  Layers,
  MessageCircleQuestion,
  MessageSquare,
  MoveRight,
  PanelTop,
  Pencil,
  Plus,
  RefreshCw,
  SendHorizontal,
  StickyNote,
  Trash2,
} from "lucide-react";
import {
  flashcardsUnder,
  isCategory,
  knowledgeOf,
  newCandidates,
  type WikiNode,
} from "@openeugenia/core";
import { addProposedKnowledge } from "../lib/indexing.ts";
import {
  addedAs,
  answerGraphId,
  answersOf,
  drawnFrom,
  libraryChildren,
  quizCards,
  sectionGraphId,
  type GraphItem,
} from "../lib/graph.ts";
import type { Route } from "../lib/router.ts";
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

/**
 * Adds a knowledge item proposed by an index (and its flashcard) to the wiki, then shows it: the
 * same knowledge item as in the wiki, under the part of the index that proposed it.
 */
export async function addProposal(item: GraphItem, reveal: (id: string) => boolean): Promise<void> {
  const proposal = item.proposal!;
  const { source, key, candidate } = proposal;
  const added = await addProposedKnowledge(source.id, key, candidate.title);
  toast(`${plural(added, "knowledge item")} added to your wiki.`, "success");
  const derived = useWiki.getState().derived;
  const knowledge = derived && addedAs(drawnFrom(derived, source.id), candidate.title);
  if (!knowledge) return;
  // (The part of the index, with the prefix of the card when it is shown again elsewhere.)
  const prefix = item.id.slice(0, item.id.length - item.ref.length);
  reveal(`${prefix}${key ? sectionGraphId(source.id, key) : source.id}~${knowledge.id}`);
}

/** What Enter does with the text typed. */
type Verb = "discuss" | "reply" | "answer" | "note" | "ask" | "search";

const SEND_LABELS: Record<Verb, string> = {
  discuss: "Send",
  reply: "Reply",
  answer: "Answer",
  note: "Save the note",
  ask: "Ask",
  search: "Go to the first source found",
};

/** A command of the input (`/note`). */
interface Action {
  command: string;
  /** In the list of the commands. */
  description: string;
  icon: ReactNode;
  /** What follows the command (or what is typed, chosen from the button) goes with it. */
  takesText: boolean;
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
  const conversation = item.discussion?.path ?? item.message?.conversation;
  if (conversation) {
    const place = hierarchy.placeOf.get(conversation);
    node = place ? tree.nodes.get(place) : undefined;
  } else {
    const page =
      item.source ?? item.card ?? item.node ?? item.group?.owner ?? item.proposal?.source;
    node =
      page?.type === "source" ? (page.filedIn ? tree.nodes.get(page.filedIn) : undefined) : page;
  }
  while (node && !isCategory(node))
    node = node.parentId ? tree.nodes.get(node.parentId) : undefined;
  return node ?? tree.nodes.get(tree.rootId)!;
}

export function CardInput({ item }: { item: GraphItem }) {
  const derived = useDerived();
  const {
    owner,
    editable,
    mastery,
    threshold,
    openActivity,
    openPage,
    input,
    reveal,
    discuss,
    reply,
    answerAgain,
    answering,
    libraryQuery,
    setLibraryQuery,
    importFile,
    move,
    remove,
  } = useGraph();
  const ai = useSettings((s) => hasAI(s.settings));
  const workspace = useWiki((s) => s.workspace?.key ?? "");
  const draftKey = `${workspace}:${item.id}`;
  const searching = item.kind === "library";
  const [text, setText] = useState(() => (searching ? libraryQuery : (drafts.get(draftKey) ?? "")));
  // The commands, listed while the input has the focus: the one chosen with the arrow keys (-1:
  // none).
  const [focused, setFocused] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const [offer, setOffer] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const answer = useRef<AnswerHandle | null>(null);
  const listId = useId();

  const tree = derived.tree;
  const proposal = item.proposal;
  const group = item.group;
  // The page a discussion started here is about: the element, the source of a proposal, the
  // flashcard of an answer, the page of a group.
  const page =
    item.kind === "library"
      ? undefined
      : (item.source ?? item.card ?? item.node ?? group?.owner ?? proposal?.source);
  // (A group speaks for the page it belongs to.)
  const name = group ? group.owner.title : item.title;
  const title = short(name);
  /** Actions on the element itself (not on a group, a proposal or an answer). */
  const own = !group && !proposal && item.kind !== "answer";
  const record = page?.type === "source" && !owner && !page.isPublic && !page.virtual;
  const scope = categoryOf(derived, item);
  // A quiz: of a branch of the wiki, of a knowledge item, or of the knowledge of the wiki drawn
  // from a source (from a part of its index) — the same knowledge, reviewed from the source.
  const quizSource =
    item.kind === "source" ? item.node : item.kind === "section" ? item.source : undefined;
  const quizNode =
    quizSource ??
    (item.kind === "category" || item.kind === "knowledge"
      ? item.node
      : (item.kind === "flashcard" || item.kind === "answer") && (item.node ?? item.card)
        ? knowledgeOf(tree, (item.node ?? item.card)!)
        : undefined);
  const quizRoute: Route | undefined = quizNode && {
    name: "quiz",
    id: quizNode.id,
    ...(item.kind === "section" && item.section ? { section: item.section.key } : {}),
  };
  const cards = quizSource
    ? quizCards(derived, quizSource, item.kind === "section" ? item.section : undefined).length
    : quizNode
      ? flashcardsUnder(tree, quizNode.id).length
      : 0;
  const level = quizNode && item.kind !== "section" ? mastery.get(quizNode.id)?.value : undefined;
  const due = level !== undefined && level < threshold;
  const conversation = item.discussion?.path ?? item.message?.conversation;
  const pending = item.message?.pending === true;

  const verb: Verb | null = searching
    ? "search"
    : pending
      ? null
      : item.kind === "flashcard"
        ? editable
          ? "answer"
          : ai
            ? "ask"
            : null
        : conversation
          ? editable
            ? "reply"
            : null
          : editable
            ? ai
              ? "discuss"
              : "note"
            : ai
              ? "ask"
              : null;

  /** What is written from a proposal or an answer names it: the discussion is about its page. */
  const about = (typed: string): string =>
    proposal
      ? `About the knowledge to add “${proposal.candidate.title}”: ${typed}`
      : item.kind === "answer"
        ? `About my answer “${item.title}”: ${typed}`
        : typed;
  /** A question asked from an element that is not the category it is asked in names it. */
  const question = (typed: string): string =>
    scope.id === (page?.id ?? item.id) ? typed : `About “${name}”: ${typed}`;
  const note = async (typed: string): Promise<void> => {
    if (!page) return;
    // With an AI, Eugenia answers the note right away (candidate knowledge, source leads).
    if (ai) {
      openActivity(
        { name: "discussion", about: page.id, kind: "note" },
        typed ? { message: typed } : undefined,
      );
      return;
    }
    if (!typed) {
      toast("Write your note after /note.", "info");
      return;
    }
    try {
      await saveNote(page.id, typed);
      toast(`Note saved on “${page.title}”.`, "success");
    } catch (error) {
      toast(errorMessage(error), "error");
    }
  };
  /** The category a new source or a file is filed in: this one (not the root). */
  const category = item.kind === "category" ? item.node : group?.owner;
  const fileIn =
    category && isCategory(category) && category.id !== tree.rootId ? category.id : undefined;
  /** Where sources are added from: the library, a category, the sources of a category. */
  const shelf =
    searching ||
    item.kind === "category" ||
    (group?.kind === "sources" && group.owner.type === "category");

  const actions: Action[] = [];
  if (owner && editable && quizRoute && quizNode && cards > 0)
    actions.push({
      command: "quiz",
      description: `Review the ${plural(cards, "flashcard")} of “${short(
        item.kind === "section" ? item.title : quizNode.title,
      )}”${level !== undefined ? ` (mastery ${formatPercent(level)})` : ""}`,
      icon: <GraduationCap aria-hidden="true" />,
      takesText: false,
      due,
      run: () => openActivity(quizRoute, { start: true }),
    });
  if (editable && item.kind === "flashcard" && item.node)
    actions.push({
      command: "reveal",
      description: "I don't know: show the answer, then grade yourself",
      icon: <Eye aria-hidden="true" />,
      takesText: false,
      run: () => answer.current?.reveal(),
    });
  if (editable && ai && page && verb !== "discuss" && !conversation && own)
    actions.push({
      command: "discuss",
      description: `Discuss “${title}” with Eugenia`,
      icon: <MessageSquare aria-hidden="true" />,
      takesText: true,
      run: (typed) =>
        typed ? discuss(page.id, typed) : toast("Write your message after /discuss.", "info"),
    });
  if (editable && ai && item.message?.data.role === "user" && !answering)
    actions.push({
      command: "again",
      description: "Another answer of Eugenia to this message, beside the others",
      icon: <RefreshCw aria-hidden="true" />,
      takesText: false,
      run: () => answerAgain(item),
    });
  if (ai && !searching && own)
    actions.push({
      command: "ask",
      description: `A question about the wiki, searched in “${short(scope.title)}”`,
      icon: <MessageCircleQuestion aria-hidden="true" />,
      takesText: true,
      run: (typed) =>
        openActivity(
          { name: "ask", id: scope.id },
          typed ? { message: question(typed) } : undefined,
        ),
    });
  if (editable && page && verb !== "note" && !conversation && own)
    actions.push({
      command: "note",
      description: `A quick note on “${title}”, kept under it`,
      icon: <StickyNote aria-hidden="true" />,
      takesText: true,
      run: (typed) => void note(typed),
    });
  if (editable && proposal && newCandidates(tree, proposal.source.id, [proposal.candidate]).length)
    actions.push({
      command: "add",
      description: `Add “${short(proposal.candidate.title)}” and its flashcard to my wiki`,
      icon: <Plus aria-hidden="true" />,
      takesText: false,
      run: () =>
        void addProposal(item, reveal).catch((error: unknown) =>
          toast(errorMessage(error), "error"),
        ),
    });
  // The knowledge proposed by an index (a part of it), reviewed before it is added.
  const reviewed = proposal
    ? { source: proposal.source, key: proposal.key }
    : item.kind === "section" && item.source && item.section
      ? { source: item.source, key: item.section.key }
      : item.kind === "source" && item.node?.sourceIndex?.root && !record
        ? { source: item.node, key: "" }
        : undefined;
  if (editable && reviewed)
    actions.push({
      command: "review",
      description: "Review the knowledge proposed here, then add it to my wiki",
      icon: <CheckCheck aria-hidden="true" />,
      takesText: false,
      run: () =>
        openActivity({ name: "extract", id: reviewed.source.id, index: reviewed.key || "." }),
    });
  if (editable && shelf)
    actions.push({
      command: "import",
      description: `Add a recording, a PDF or a text to the library${
        fileIn ? `, filed in “${title}”` : ""
      } (a recording is transcribed)`,
      icon: <FileUp aria-hidden="true" />,
      takesText: false,
      run: () => importFile(fileIn),
    });
  if (editable && shelf)
    actions.push({
      command: "source",
      description: `A new source (a book, an article, a website…)${fileIn ? `, filed in “${title}”` : ""}`,
      icon: <BookPlus aria-hidden="true" />,
      takesText: false,
      run: () =>
        openActivity({
          name: "new",
          parentId: tree.libraryId,
          type: "source",
          ...(fileIn ? { category: fileIn } : {}),
        }),
    });
  if (editable && item.kind === "category" && item.node)
    actions.push(
      {
        command: "category",
        description: `A new category in “${title}”`,
        icon: <FolderPlus aria-hidden="true" />,
        takesText: false,
        run: () => openActivity({ name: "new", parentId: item.node!.id, type: "category" }),
      },
      {
        command: "knowledge",
        description: `A new knowledge item in “${title}”`,
        icon: <FilePlus2 aria-hidden="true" />,
        takesText: false,
        run: () => openActivity({ name: "new", parentId: item.node!.id, type: "knowledge" }),
      },
      {
        command: "extract",
        description: "Extract the knowledge of a text into this category",
        icon: <Highlighter aria-hidden="true" />,
        takesText: true,
        run: (typed) =>
          openActivity({ name: "extract", id: item.node!.id }, typed ? { text: typed } : undefined),
      },
    );
  if (editable && item.kind === "knowledge" && item.node)
    actions.push({
      command: "flashcard",
      description: `A new flashcard for “${title}”`,
      icon: <Layers aria-hidden="true" />,
      takesText: false,
      run: () => openActivity({ name: "new", parentId: item.node!.id, type: "flashcard" }),
    });
  if (editable && item.kind === "source" && item.node && !record && !item.node.virtual)
    actions.push({
      command: "extract",
      description: "Extract the knowledge of this source",
      icon: <Highlighter aria-hidden="true" />,
      takesText: false,
      run: () => openActivity({ name: "extract", id: item.node!.id }),
    });
  if (editable && conversation)
    actions.push({
      command: "extract",
      description: "Extract the knowledge of this discussion",
      icon: <Highlighter aria-hidden="true" />,
      takesText: false,
      run: () => openActivity({ name: "extract", discussion: conversation }),
    });
  if (editable && item.node && !item.node.virtual && !searching)
    actions.push({
      command: "edit",
      description: `Edit “${title}”`,
      icon: <Pencil aria-hidden="true" />,
      takesText: false,
      run: () => openActivity({ name: "edit", id: item.node!.id }),
    });
  const target = item.node;
  const movable =
    target &&
    !target.virtual &&
    target.id !== tree.rootId &&
    (target.type === "source" || (target.parentId !== null && target.parentId !== tree.libraryId));
  if (editable && target && movable)
    actions.push({
      command: "move",
      description:
        target.type === "source"
          ? `File “${title}” in another category`
          : `Move “${title}” under another page`,
      icon: <MoveRight aria-hidden="true" />,
      takesText: false,
      run: () => move(target.id),
    });
  if (editable && target && !target.virtual && target.id !== tree.rootId && !searching)
    actions.push({
      command: "delete",
      description: `Delete “${title}”`,
      icon: <Trash2 aria-hidden="true" />,
      takesText: false,
      run: () => remove(target.id),
    });
  actions.push({
    command: "page",
    description: "Its page (space bar)",
    icon: <PanelTop aria-hidden="true" />,
    takesText: false,
    run: () => openPage(item.id),
  });

  /** The text, kept as the draft of this element (in the library, its search). */
  const change = (next: string): void => {
    setText(next);
    if (searching) {
      if (!next.startsWith("/")) setLibraryQuery(next);
    } else if (next) drafts.set(draftKey, next);
    else drafts.delete(draftKey);
    if (!longText(next)) setOffer(false);
    setHighlight(-1);
  };
  const clear = (): void => change("");

  // The commands, listed while the input has the focus and nothing is typed yet — or the word
  // typed after `/`, those that begin with it; not while a message is written (they would cover
  // what is under the input).
  const slashed = /^\/\S*$/.test(text);
  const matches = slashed
    ? actions.filter((a) => a.command.startsWith(text.slice(1).toLowerCase()))
    : actions;
  const open = focused && matches.length > 0 && (text === "" || slashed);
  // The arrow keys choose one in an empty input, or after `/` (the first one at once).
  const navigable = text === "" || slashed;
  const at = slashed ? Math.max(0, highlight) : highlight;
  const chosen = open && navigable ? matches[Math.min(at, matches.length - 1)] : undefined;

  const choose = (action: Action): void => {
    const typed = text.startsWith("/") ? "" : text.trim();
    if (action.takesText && !typed) {
      change(`/${action.command} `);
      field.current?.focus();
      return;
    }
    // The command leaves the input (in the library, its search comes back); a text it takes
    // goes with it, else it stays.
    const consumed = action.takesText && typed !== "";
    if (text.startsWith("/")) change(searching ? libraryQuery : "");
    else if (consumed) clear();
    leave();
    action.run(consumed ? typed : "");
  };

  const submit = (): void => {
    if (chosen) return choose(chosen);
    const value = text.trim();
    const command = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(value);
    const action = command && actions.find((a) => a.command === command[1]!.toLowerCase());
    if (action) {
      change(searching ? libraryQuery : "");
      leave();
      action.run((command[2] ?? "").trim());
      return;
    }
    if (!verb) return;
    if (verb === "search") {
      const first = libraryChildren(derived, value)[0];
      if (first) reveal(first.id);
      return;
    }
    if (!value) return;
    clear();
    // Sent: the graph has the keys again (what follows shows under the card, or elsewhere).
    leave();
    switch (verb) {
      case "answer":
        answer.current?.answer(value);
        break;
      case "discuss":
        discuss(page!.id, about(value));
        break;
      case "reply":
        reply(conversation!, value, item.message?.data.id);
        break;
      case "note":
        void note(about(value));
        break;
      case "ask":
        leave();
        openActivity({ name: "ask", id: scope.id }, { message: question(value) });
        break;
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing) return;
    if (open && navigable && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      const n = matches.length;
      const from = Math.min(at, n - 1);
      setHighlight(event.key === "ArrowDown" ? (from + 1) % n : from <= 0 ? n - 1 : from - 1);
      event.preventDefault();
    } else if (event.key === "Tab" && chosen) {
      choose(chosen);
      event.preventDefault();
    } else if (event.key === "Enter" && !event.shiftKey) {
      submit();
      event.preventDefault();
    } else if (event.key === "Escape") {
      // In the library, the search is cleared first; then the graph has the keys again (the text
      // stays, the commands are no longer listed).
      if (searching && text) clear();
      else field.current?.closest<HTMLElement>(".react-flow__node")?.focus({ preventScroll: true });
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    const pasted = event.clipboardData.getData("text/plain");
    if (editable && item.kind === "category" && longText(pasted)) setOffer(true);
  };

  // In the library, the search follows the graph (cleared when another graph opens).
  useEffect(() => {
    if (searching && !text.startsWith("/") && text !== libraryQuery) setText(libraryQuery);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searching, libraryQuery]);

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

  /**
   * The input gives the focus back before a command opens a window: closing it would bring the
   * focus back to the input without its cursor (the keys typed then would be lost).
   */
  const leave = (): void => field.current?.blur();

  const flashcard = item.kind === "flashcard" && item.node && verb === "answer";
  // (A message being written, a reader without an AI: no input.)
  if (!verb) return null;
  const extract = actions.find((a) => a.command === "extract" && a.takesText);
  const label: Record<Verb, string> = {
    discuss: `Write to Eugenia about ${name}`,
    reply: item.message ? "Reply to this message" : `Reply to ${name}`,
    answer: `Your answer to ${name}`,
    note: `Note on ${name}`,
    ask: `Ask Eugenia about ${name}`,
    search: "Search the library",
  };
  const placeholder: Record<Verb, string> = {
    discuss: group
      ? `A new discussion on “${title}”…`
      : proposal
        ? `Discuss this knowledge with Eugenia…`
        : item.kind === "answer"
          ? "Discuss this answer with Eugenia…"
          : `Discuss “${title}” with Eugenia…`,
    reply: item.message
      ? item.message.data.role === "eugenia"
        ? "Reply to Eugenia…"
        : "Go on, or ask otherwise…"
      : "Go on with this discussion…",
    answer: "Your answer…",
    note: `A note on “${title}”…`,
    ask: `Ask Eugenia about “${title}”…`,
    search: "Search the library…",
  };

  return (
    <div className="card-input nodrag nopan nowheel">
      <div className="card-input__box">
        <div className="card-input__field">
          <textarea
            ref={field}
            className="card-input__text"
            rows={1}
            value={text}
            aria-label={label[verb]}
            placeholder={placeholder[verb]}
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            aria-activedescendant={chosen ? `${listId}-${chosen.command}` : undefined}
            onFocus={() => setFocused(true)}
            onBlur={() => {
              setFocused(false);
              setHighlight(-1);
            }}
            onChange={(e) => change(e.target.value)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
          />
          <button
            type="button"
            className="oe-button oe-button--ghost oe-button--sm icon-only"
            aria-label={SEND_LABELS[verb]}
            title={`${SEND_LABELS[verb]} (Enter)`}
            disabled={verb === "reply" && answering}
            onClick={submit}
          >
            <SendHorizontal aria-hidden="true" />
          </button>
        </div>
        {open && (
          <ul
            className="card-input__commands nowheel"
            id={listId}
            role="listbox"
            aria-label="Commands"
          >
            {matches.map((a) => (
              <li
                key={a.command}
                id={`${listId}-${a.command}`}
                role="option"
                aria-selected={a === chosen}
                className={`card-input__command${a.due ? " is-due" : ""}`}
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
      </div>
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
      {flashcard && <FlashcardAnswer card={item.node!} ai={ai} handle={answer} />}
    </div>
  );
}

interface AnswerHandle {
  answer(text: string): void;
  /** "I don't know": the expected answer shown, the user grades. */
  reveal(): void;
}

type AnswerState =
  | { phase: "idle" }
  | { phase: "busy" }
  /** Self-assessment: the expected answer shown, the user grades the answer. */
  | { phase: "grade"; answer: string; content: CardContent };

/**
 * A flashcard answered in its card: Eugenia judges the answer (else, or when she cannot, the user
 * grades it, the expected answer shown); the answer is recorded at once with its score, and
 * shown under the flashcard, where Eugenia's feedback is read.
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
  const { reveal } = useGraph();
  const [state, setState] = useState<AnswerState>({ phase: "idle" });

  /** Records an answer, then shows it under the flashcard. */
  const record = async (
    content: CardContent,
    entry: { answer: string; score: number; feedback: string; self: boolean },
  ): Promise<void> => {
    const before = answersOf(useWiki.getState().derived!, card.id).length;
    await recordAnswer(card, content, entry);
    setState({ phase: "idle" });
    reveal(answerGraphId(card.id, before));
  };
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
      await record(content, { answer: typed, ...judged, self: false });
    } catch (error) {
      toast(`${errorMessage(error)} Grade your answer yourself.`, "error");
      setState(content ? { phase: "grade", answer: typed, content } : { phase: "idle" });
    }
  };
  const self = async (score: number): Promise<void> => {
    if (state.phase !== "grade") return;
    const { answer: typed, content } = state;
    setState({ phase: "busy" });
    try {
      await record(content, {
        answer: typed,
        score,
        feedback: selfFeedback(score, content),
        self: true,
      });
    } catch (error) {
      toast(errorMessage(error), "error");
      setState({ phase: "grade", answer: typed, content });
    }
  };
  handle.current = {
    answer: (typed) => void answer(typed),
    reveal: () => void grade(""),
  };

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
    case "idle":
      return null;
  }
}
