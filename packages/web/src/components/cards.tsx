/**
 * The cards of the graph, as Eugenia draws them (see `CardParts` of MooD): what matters about each
 * node — its mastery, the answers to a flashcard, the original of a reference —, and what its
 * field does. The rest comes from the classes.
 */
import { useEffect, useState, type ReactNode } from "react";
import {
  BookOpen,
  ExternalLink,
  FileText,
  Folder,
  Layers,
  Lightbulb,
  MessagesSquare,
  Play,
  Plus,
  Sparkles,
  User,
} from "lucide-react";
import {
  Flashcard,
  Knowledge,
  Message,
  indexKnowledge,
  joinPath,
  newCandidates,
  sourceIndexState,
  type SourceIndexNode,
  type SourceIndexStatus,
  type WikiNode,
} from "@openeugenia/core";
import { Discussion, Library, Message as AnyMessage, Node, Section } from "@openeugenia/mood";
import type { Card, CardField, CardParts, Graph } from "@openeugenia/mood/react";
import { addProposal, ask, commandsOfCard, isMissing, note } from "../lib/card-commands.ts";
import {
  answerFlashcard,
  feedbackOn,
  flashcardOf,
  indexPartOf,
  isRecord,
  pageOfCard,
  topicOf,
  writeMessage,
  type GraphApp,
} from "../lib/cards.ts";
import { formatDate, formatPercent, plural } from "../lib/format.ts";
import { discussionOf, proposalOf, WikiGraph, type Proposal } from "../lib/graph.ts";
import { openAttachment, useBinaryUrl } from "../lib/hooks.ts";
import { useSourceIndex } from "../lib/indexing.ts";
import { recordAnswer, selfFeedback, SELF_SCORES } from "../lib/quiz.ts";
import { useTasks } from "../lib/tasks.ts";
import { errorMessage, toast } from "../store/ui.ts";
import { useWiki } from "../store/wiki.ts";
import { MasteryMeter } from "./charts.tsx";
import {
  DISCUSSION_KIND_LABELS,
  DiscussionKindIcon,
  RecordBadge,
  REFERENCE_KIND_LABELS,
  Spinner,
  SummaryStatusBadge,
  TypeIcon,
  UnsourcedBadge,
} from "./common.tsx";
import { Markdown } from "./Markdown.tsx";
import { VisibilityToggle } from "./NodeActions.tsx";
import { scoreTone } from "./QuizAnswers.tsx";
import { INDEX_STATUS_LABELS } from "./ReferencePanels.tsx";

/** (Without any badge: MooD would show a visibility.) */
const NO_BADGE = <></>;

export function cardParts(
  app: GraphApp,
  card: Card,
  active: boolean,
  graph: Graph,
): CardParts | undefined {
  const { node } = card;
  const commands = (): ReturnType<typeof commandsOfCard> => commandsOfCard(app, graph, card);
  const field = (): CardField | null => (active ? fieldOf(app, graph, card) : null);

  if (card.kind === "draft")
    return { kind: "Eugenia", icon: <Sparkles aria-hidden="true" />, field: null };
  if (card.group === "references") return { icon: <BookOpen aria-hidden="true" />, field: null };
  if (card.group) return { icon: <MessagesSquare aria-hidden="true" />, field: field(), commands };

  const proposal = proposalOf(card);
  if (proposal) {
    const { flashcard, candidate } = proposal;
    return {
      icon: flashcard ? <Layers aria-hidden="true" /> : <Lightbulb aria-hidden="true" />,
      ...(flashcard ? {} : { summary: candidate.question ? "With its flashcard" : "" }),
      ...(active ? { body: <ProposalBody app={app} card={card} proposal={proposal} /> } : {}),
      field: field(),
      commands,
    };
  }
  if (node instanceof AnyMessage)
    return { ...messageParts(app, node, active), field: field(), commands };
  if (node instanceof Discussion)
    return { ...discussionParts(app, node, active), field: field(), commands };
  if (node instanceof Section)
    return { ...sectionParts(app, node, active), field: field(), commands };

  const page = pageOfCard(app, card);
  // (Between two states of the wiki.)
  if (!page) return { badges: NO_BADGE };
  const { tree } = app.derived;
  return {
    ...(page.id === tree.rootId ? { kind: "Wiki" } : {}),
    ...(page.referenceKind ? { kind: REFERENCE_KIND_LABELS[page.referenceKind] } : {}),
    icon: <TypeIcon node={page} />,
    badges: <Badges app={app} page={page} />,
    summary: summaryOf(app, graph, card, page),
    ...(active ? { body: bodyOf(app, node, page) } : {}),
    field: field(),
    commands,
  };
}

// ---------------------------------------------------------------------------
// Fields
// ---------------------------------------------------------------------------

/** What is written on a card: a message, a note, an answer, a question, a search. */
function fieldOf(app: GraphApp, graph: Graph, card: Card): CardField | null {
  const { node } = card;
  const { editable, ai } = app;
  if (node instanceof Library && card.kind === "node")
    return {
      hint: "Search the library",
      label: "Search the library",
      onWrite: (text) => app.searchLibrary(text.startsWith("/") ? "" : text),
      say: (text) => {
        const [first] = new WikiGraph(app.repository, text).contentsOf(node);
        return first instanceof Node ? first : `No reference matches “${text}”.`;
      },
    };
  const topic = topicOf(app, card);
  if (!topic) return null;
  if (!editable)
    return ai
      ? {
          hint: `Ask Eugenia about “${shorten(topic.title)}”`,
          label: `Ask Eugenia about ${topic.title}`,
          say: (question) => ask(app, graph, card, question),
        }
      : null;
  const flashcard = node instanceof Flashcard ? flashcardOf(app, node) : undefined;
  if (flashcard && card.kind === "node")
    return {
      label: `Your answer to ${node.title}`,
      say: (answer, call) => answerFlashcard(app, flashcard, answer, call),
    };
  const discussion = card.kind === "node" ? discussionOf(node) : undefined;
  if (discussion && discussion.type !== "quiz")
    return {
      hint: "Reply",
      label: node instanceof AnyMessage ? "Reply to this message" : `Reply to ${node.title}`,
      say: (text) => writeMessage(text, { on: node }),
    };
  if (!ai)
    return {
      hint: `A note on “${shorten(topic.title)}”`,
      label: `Note on ${topic.title}`,
      say: (text) => note(app, card, text),
    };
  return {
    hint: card.group ? "A new discussion" : `Discuss “${shorten(topic.title)}” with Eugenia`,
    label: `Write to Eugenia about ${topic.title}`,
    say: (text) => writeMessage(topic.intro + text, { about: topic.id }),
  };
}

const shorten = (title: string): string => (title.length > 32 ? `${title.slice(0, 30)}…` : title);

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

function Badges({ app, page }: { app: GraphApp; page: WikiNode }) {
  const { owner, mastery, threshold, derived } = app;
  if (page.id === derived.tree.libraryId) return null;
  const { value, count = 0 } = mastery.get(page.id) ?? {};
  return (
    <span className="card-badges">
      {owner && value !== undefined && (
        <MasteryMeter
          value={value}
          threshold={threshold}
          compact
          label={
            page.type === "flashcard"
              ? "Mastery"
              : `Average mastery (${plural(count, "flashcard")})`
          }
        />
      )}
      {page.type === "knowledge" && !page.sourced && <UnsourcedBadge compact />}
      {derived.pendingNodes.has(page.id) && (
        <span className="oe-badge oe-badge--warning" title="Changes not saved yet">
          Not saved
        </span>
      )}
      {owner && <VisibilityToggle node={page} compact />}
      {isRecord(app, page) && <RecordBadge compact />}
    </span>
  );
}

/** One line under the title: what the node contains, or what is known about it. */
function summaryOf(app: GraphApp, graph: Graph, card: Card, page: WikiNode): ReactNode {
  const { derived, owner } = app;
  switch (page.type) {
    case "flashcard": {
      if (!owner) return "Question and answer";
      const answers = derived.quizEvents.filter((e) => e.card === page.id);
      const last = answers.sort((a, b) => a.at.localeCompare(b.at)).at(-1);
      return last
        ? `${plural(answers.length, "answer")} · last ${formatPercent(last.score)}, on ${formatDate(last.at)}`
        : "Not reviewed yet";
    }
    case "reference": {
      const who = [page.authors.join(", "), page.published?.slice(0, 4)].filter(Boolean).join(", ");
      const indexed = page.sourceIndex?.root ? "Indexed" : "Not indexed";
      return who ? `${who} · ${indexed}` : indexed;
    }
    default:
      return page.id === derived.tree.libraryId ? (
        <LibrarySummary app={app} card={card} />
      ) : (
        <Counts graph={graph} card={card} />
      );
  }
}

const IMPORTING: Record<string, string> = {
  transcribing: "Transcribing",
  splitting: "Cutting into parts",
};

function LibrarySummary({ app, card }: { app: GraphApp; card: Card }) {
  const { importing } = app;
  if (importing)
    return (
      <>
        <Spinner small label="Adding a file" /> {IMPORTING[importing.step] ?? "Adding"} “
        {importing.name}”{importing.detail ? ` (${importing.detail})` : ""}…
      </>
    );
  const all = card.node.children.length;
  if (all === 0) return "No reference yet";
  const query = app.libraryQuery.trim();
  const total = plural(all, "reference");
  return query ? `${card.count} of ${total} · “${query}”` : total;
}

/** What a node holds: a logo and a number for each kind. */
function Counts({ graph, card }: { graph: Graph; card: Card }) {
  const { node } = card;
  const count = (type: string): number => node.children.filter((n) => n.type === type).length;
  const chips: [icon: ReactNode, text: string, count: number][] = [
    [<Folder key="" aria-hidden="true" />, "category|categories", count("category")],
    [<Lightbulb key="" aria-hidden="true" />, "knowledge item|knowledge items", count("knowledge")],
    [<Layers key="" aria-hidden="true" />, "flashcard|flashcards", count("flashcard")],
    [
      <BookOpen key="" aria-hidden="true" />,
      "reference|references",
      graph.referencesOf(card, []).length,
    ],
    [
      <MessagesSquare key="" aria-hidden="true" />,
      "discussion|discussions",
      graph.discussionsOf(node).length,
    ],
  ];
  const shown = chips.filter(([, , count]) => count > 0);
  if (shown.length === 0) return "Empty";
  return (
    <span className="card-chips">
      {shown.map(([icon, words, count]) => {
        const [one, many] = words.split("|") as [string, string];
        const text = plural(count, one, many);
        return (
          <span key={words} className="card-chip" title={text} role="img" aria-label={text}>
            {icon}
            <span aria-hidden="true">{count}</span>
          </span>
        );
      })}
    </span>
  );
}

function bodyOf(app: GraphApp, node: Node, page: WikiNode): ReactNode {
  if (page.id === app.derived.tree.libraryId) return null;
  if (node instanceof Knowledge)
    return <CardText text={node.statement} path={page.indexPath} className="prose knowledge" />;
  if (node instanceof Flashcard)
    return (
      <>
        <CardText text={node.question || "_(missing question)_"} path={page.indexPath} />
        {app.grading?.card === page.id && <Grade app={app} page={page} />}
      </>
    );
  if (page.type === "reference") return <ReferenceBody app={app} page={page} />;
  return <CategoryBody app={app} node={node} page={page} />;
}

function CardText({
  text,
  path,
  label,
  className,
}: {
  text: string;
  path: string;
  label?: string;
  className?: string;
}) {
  if (text.trim() === "") return null;
  return (
    <div className="card-text nowheel">
      {label && <span className="card-label">{label}</span>}
      <Markdown text={text} path={path} {...(className ? { className } : {})} />
    </div>
  );
}

/**
 * The description of a category, written by Eugenia from what it holds. Without one yet, the text
 * of the page; never for the root, whose text presents the wiki and not the knowledge it holds.
 */
function CategoryBody({ app, node, page }: { app: GraphApp; node: Node; page: WikiNode }) {
  const { derived, owner } = app;
  // (When reading the public part, `_summary.md` holds the public description.)
  const file = page.summaries.private ?? page.summaries.public;
  const summary = file && derived.summaries.get(file.path);
  if (file && summary)
    return (
      <>
        <CardText text={summary.body} path={file.path} />
        {owner && derived.summaryStates.private.get(page.id) === "stale" && (
          <SummaryStatusBadge state="stale" />
        )}
      </>
    );
  if (page.id !== derived.tree.rootId)
    return <CardText text={node.content} path={page.indexPath} />;
  return (
    <p className="muted small">
      Eugenia sums up here the knowledge of your wiki, once its categories hold some.
    </p>
  );
}

/**
 * An answer that the user grades, the expected answer in front of them; it is recorded at once,
 * and shown under the flashcard.
 */
function Grade({ app, page }: { app: GraphApp; page: WikiNode }) {
  const [busy, setBusy] = useState(false);
  const { answer, content } = app.grading!;
  const grade = async (score: number): Promise<void> => {
    setBusy(true);
    try {
      const feedback = selfFeedback(score, content);
      const id = await recordAnswer(page, content, { answer, score, feedback, self: true });
      app.setGrading(null);
      const recorded = app.repository.get(id);
      if (recorded) app.show(recorded);
    } catch (error) {
      toast(errorMessage(error), "error");
      setBusy(false);
    }
  };
  return (
    <div className="card-grade" role="group" aria-label="Grade your answer">
      {answer && <CardText text={answer} path={page.indexPath} label="Your answer" />}
      <CardText text={content.answer} path={page.indexPath} label="Expected answer" />
      <div className="card-row">
        {SELF_SCORES.map(({ score, label }) => (
          <button
            key={score}
            type="button"
            className="oe-button oe-button--secondary oe-button--sm"
            disabled={busy}
            onClick={() => void grade(score)}
          >
            {score === 0.5 ? "½" : score} — {label}
          </button>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// References, and the parts of their index
// ---------------------------------------------------------------------------

function ReferenceBody({ app, page }: { app: GraphApp; page: WikiNode }) {
  const record = isRecord(app, page);
  const { index } = useSourceIndex(record ? undefined : page);
  const status = useIndexStatus(page, app.owner);
  const indexing = useTasks((s) => s.tasks[page.id]);
  return (
    <>
      {index && <CardText text={index.root.description} path={page.indexPath} />}
      {record && (
        <p className="muted small">
          The content of this reference is private: only its bibliographic record is published.
        </p>
      )}
      {indexing ? (
        <p className="muted small">
          <Spinner small label="Indexing" /> Eugenia is indexing this reference…
        </p>
      ) : (
        status &&
        status !== "current" && <p className="muted small">{INDEX_STATUS_LABELS[status]}</p>
      )}
      {index && <ToExtract app={app} source={page} part={index.root} />}
      <Original page={page} />
    </>
  );
}

/** State of the index of a reference, for the owner. */
function useIndexStatus(page: WikiNode, enabled: boolean): SourceIndexStatus | null {
  const workspace = useWiki((s) => s.workspace);
  const version = useWiki((s) => s.version);
  const [status, setStatus] = useState<SourceIndexStatus | null>(null);
  useEffect(() => {
    if (!workspace || !enabled) return;
    let left = false;
    sourceIndexState(workspace, page).then(
      (state) => !left && setStatus(state.status),
      () => !left && setStatus(null),
    );
    return () => {
      left = true;
    };
  }, [workspace, enabled, page, version]);
  return status;
}

/** The knowledge that a part of an index proposes, and how much of it is in the wiki. */
function ToExtract({
  app,
  source,
  part,
}: {
  app: GraphApp;
  source: WikiNode;
  part: SourceIndexNode;
}) {
  const all = indexKnowledge(part).map((k) => k.candidate);
  if (all.length === 0) return null;
  const added = all.length - newCandidates(app.derived.tree, source.id, all).length;
  return (
    <span className="card-label">
      {plural(all.length, "knowledge item")} to extract
      {added > 0 ? ` · ${added} in your wiki` : ""}
    </span>
  );
}

function sectionParts(app: GraphApp, section: Section, active: boolean): CardParts {
  const part = indexPartOf(app, section);
  const { sourceId = "" } = app.derived.tree.sections.get(section.id) ?? {};
  const source = app.derived.tree.nodes.get(sourceId);
  const toExtract = part ? indexKnowledge(part).length : 0;
  const summary = [
    section.children.length > 0 ? plural(section.children.length, "part") : "",
    toExtract > 0 ? `${plural(toExtract, "knowledge item")} to extract` : "",
  ];
  return {
    badges: NO_BADGE,
    summary: summary.filter(Boolean).join(" · "),
    ...(active && source && part
      ? {
          body: (
            <>
              <CardText text={part.description} path={source.indexPath} />
              <ToExtract app={app} source={source} part={part} />
            </>
          ),
        }
      : {}),
  };
}

const AUDIO_FILE = /\.(mp3|m4a|wav|ogg|oga|opus|flac|aac|webm|weba|mp4|mpeg|mpga)$/i;
const ORIGINAL = "oe-button oe-button--ghost oe-button--sm card-original__link";

/** The original of a reference, always within reach: its address, its file. */
function Original({ page }: { page: WikiNode }) {
  const { url, file } = page;
  const path = file ? joinPath(page.path, file) : undefined;
  // (A private file is not published: reading the public part, it is not there.)
  const attached = page.attachments.find((a) => a.path === path)?.path;
  if (!url && !attached) return null;
  const isAudio = page.referenceKind === "audio" || AUDIO_FILE.test(attached ?? "");
  return (
    <div className="card-original" role="group" aria-label="Original">
      {attached && isAudio && <Recording path={attached} />}
      {url && (
        <a className={ORIGINAL} href={url} target="_blank" rel="noopener noreferrer">
          <ExternalLink aria-hidden="true" /> {siteOf(url)}
        </a>
      )}
      {attached && !isAudio && (
        <button
          type="button"
          className={ORIGINAL}
          onClick={() =>
            void openAttachment(attached).catch((error: unknown) =>
              toast(errorMessage(error), "error"),
            )
          }
        >
          <FileText aria-hidden="true" /> {file}
        </button>
      )}
    </div>
  );
}

function siteOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "") || "The original";
  } catch {
    return url; // not an address: shown as it is
  }
}

/** A recording, played in the card: it is only read when the user asks to listen. */
function Recording({ path }: { path: string }) {
  const [listening, setListening] = useState(false);
  const { data: url, loading, error } = useBinaryUrl(listening ? path : undefined);
  if (!listening)
    return (
      <button type="button" className={ORIGINAL} onClick={() => setListening(true)}>
        <Play aria-hidden="true" /> Listen to the recording
      </button>
    );
  if (error) return <p className="muted small">Unreadable recording: {error}</p>;
  if (loading || !url) return <Spinner small label="Loading the recording" />;
  // (Its transcription is the page itself.)
  return <audio className="card-original__audio" controls autoPlay src={url} />;
}

/** Knowledge that is not in the wiki yet: what it says, and a button to add it. */
function ProposalBody({ app, card, proposal }: { app: GraphApp; card: Card; proposal: Proposal }) {
  const [adding, setAdding] = useState(false);
  const path = `${card.node.path}/index.md`;
  const { candidate, flashcard } = proposal;
  const add = async (): Promise<void> => {
    setAdding(true);
    try {
      const added = await addProposal(app, card);
      if (added) app.show(added);
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setAdding(false);
    }
  };
  return (
    <>
      {flashcard ? (
        <CardText text={candidate.answer} path={path} label="Answer" />
      ) : (
        <CardText text={candidate.statement} path={path} className="prose knowledge" />
      )}
      {app.editable && isMissing(app, card, proposal) && (
        <div className="card-row">
          <button
            type="button"
            className="oe-button oe-button--secondary oe-button--sm"
            disabled={adding}
            onClick={() => void add()}
          >
            {adding ? <Spinner small label="Adding" /> : <Plus aria-hidden="true" />} Add it to my
            wiki
          </button>
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Discussions and their messages
// ---------------------------------------------------------------------------

function discussionParts(app: GraphApp, discussion: Discussion, active: boolean): CardParts {
  const meta = app.derived.discussionById.get(discussion.id)?.meta;
  if (!meta) return { badges: NO_BADGE };
  const { kind, created, messages, preview } = meta;
  return {
    kind: DISCUSSION_KIND_LABELS[kind],
    icon: <DiscussionKindIcon kind={kind} />,
    badges: NO_BADGE,
    summary: [created && formatDate(created), plural(messages, "message")]
      .filter(Boolean)
      .join(" · "),
    ...(active ? { body: <p className="muted small">{preview || "No message yet."}</p> } : {}),
  };
}

function messageParts(app: GraphApp, message: AnyMessage, active: boolean): CardParts {
  const byEugenia = message.author === "ai";
  const { based_on = [] } = message.attributes;
  const kind = message instanceof Message ? message.attributes.kind : undefined;
  const feedback = feedbackOn(message);
  const judged = message instanceof Message && kind === "feedback" ? message : feedback;
  const { score, self_assessed } = judged?.attributes ?? {};
  const asked = feedback && app.repository.get(flashcardOf(app, message)?.id ?? "");
  return {
    kind: byEugenia ? (kind === "summary" ? "Eugenia · summary" : "Eugenia") : "You",
    icon: byEugenia ? <Sparkles aria-hidden="true" /> : <User aria-hidden="true" />,
    badges:
      score === undefined ? (
        NO_BADGE
      ) : (
        <span
          className={`oe-badge ${scoreTone(score)}`}
          title={self_assessed ? "Score that you gave yourself" : "Score"}
        >
          {formatPercent(score)}
        </span>
      ),
    ...(active
      ? {
          body: (
            <>
              {asked instanceof Flashcard && (
                <CardText
                  text={asked.expected_answer}
                  path={`${asked.path}/index.md`}
                  label="Expected answer"
                />
              )}
              {based_on.length > 0 && (
                <p className="muted small">
                  Based on {plural(based_on.length, "element")} of your wiki.
                </p>
              )}
            </>
          ),
        }
      : {}),
  };
}
