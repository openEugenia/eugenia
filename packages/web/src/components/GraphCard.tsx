/**
 * Card of an element in the unified graph (§9.2, view 0): the library, a category, a knowledge
 * item, a flashcard, a source, a section of an index, a knowledge item it proposes and its
 * flashcard, a group (the sources or the discussions of an element) or a discussion. It shows
 * what matters about it — its title, what it holds (a logo and a number for each kind of
 * element: sub-elements, sources, discussions), its description, its mastery — and, active, an
 * input to write to Eugenia about it (`CardInput`), its commands behind `/`. A source always gives
 * access to its original (its address, its file: a recording is played in the card); a proposed
 * knowledge item is added to the wiki in one click. Every other action is on its page, opened in
 * a window over the graph by a double click or with the space bar. Its visibility icon makes it
 * public or private in one click.
 */
import { memo, useEffect, useState, type ReactNode } from "react";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import {
  BookOpen,
  ChevronRight,
  ExternalLink,
  FileText,
  Folder,
  Layers,
  Library,
  Lightbulb,
  ListTree,
  MessagesSquare,
  Play,
  Plus,
} from "lucide-react";
import {
  indexKnowledge,
  joinPath,
  newCandidates,
  parseFlashcardBody,
  parseKnowledgeBody,
  parsePage,
  parseSummary,
  sourceIndexState,
  type SourceIndexNode,
  type SourceIndexStatus,
  type WikiNode,
} from "@openeugenia/core";
import {
  discussionsOf,
  libraryChildren,
  sourcesOf,
  type GraphItem,
  type GraphProposal,
} from "../lib/graph.ts";
import { formatDate, formatPercent, plural } from "../lib/format.ts";
import { openAttachment, useBinaryUrl, useCanEdit, useDerived, useText } from "../lib/hooks.ts";
import { useSourceIndex } from "../lib/indexing.ts";
import { useTasks } from "../lib/tasks.ts";
import { errorMessage, toast } from "../store/ui.ts";
import { useWiki } from "../store/wiki.ts";
import { MasteryMeter } from "./charts.tsx";
import {
  DiscussionKindIcon,
  DISCUSSION_KIND_LABELS,
  RecordBadge,
  SOURCE_KIND_LABELS,
  Spinner,
  SummaryStatusBadge,
  TypeIcon,
  UnsourcedBadge,
} from "./common.tsx";
import { addProposal, CardInput } from "./CardInput.tsx";
import { useGraph } from "./GraphContext.ts";
import { Markdown } from "./Markdown.tsx";
import { VisibilityToggle } from "./NodeActions.tsx";
import { INDEX_STATUS_LABELS } from "./SourcePanels.tsx";

/**
 * A card of the graph: an element (`item`), a message of a conversation (`message`), an answer
 * to a flashcard (`answer`). `branch`: the card is on the branch of the active element (from the
 * root down to it), or follows it in a conversation.
 */
export type GraphCardNode = Node<
  { item: GraphItem; branch: boolean },
  "item" | "message" | "answer"
>;

export const KIND_LABELS: Record<GraphItem["kind"], string> = {
  library: "Library",
  category: "Category",
  knowledge: "Knowledge",
  flashcard: "Flashcard",
  answer: "Answer",
  source: "Source",
  section: "Part of an index",
  proposal: "Knowledge to add",
  "proposed-card": "Flashcard to add",
  group: "Group",
  discussion: "Discussion",
  message: "Message",
};

function kindLabel(item: GraphItem, rootId: string): string {
  if (item.kind === "category" && item.id === rootId) return "Wiki";
  if (item.group) return item.group.kind === "sources" ? "Sources" : "Discussions";
  if (item.kind === "source" && item.node?.sourceKind)
    return SOURCE_KIND_LABELS[item.node.sourceKind];
  if (item.kind === "discussion" && item.discussion)
    return DISCUSSION_KIND_LABELS[item.discussion.meta.kind];
  return KIND_LABELS[item.kind];
}

function KindIcon({ item }: { item: GraphItem }) {
  if (item.kind === "library") return <Library aria-hidden="true" />;
  if (item.group)
    return item.group.kind === "sources" ? (
      <BookOpen aria-hidden="true" />
    ) : (
      <MessagesSquare aria-hidden="true" />
    );
  if (item.kind === "proposal") return <Lightbulb aria-hidden="true" />;
  if (item.kind === "proposed-card") return <Layers aria-hidden="true" />;
  if (item.node) return <TypeIcon node={item.node} />;
  if (item.discussion) return <DiscussionKindIcon kind={item.discussion.meta.kind} />;
  return <ListTree aria-hidden="true" />;
}

/** What an element holds, a logo and a number for each kind: its sub-elements, its sources, its discussions. */
function Counts({ node }: { node: WikiNode }) {
  const derived = useDerived();
  const { tree } = derived;
  const kids = node.childIds.map((id) => tree.nodes.get(id));
  const root = node.id === tree.rootId;
  const chips: { key: string; icon: ReactNode; count: number; label: string }[] = [
    {
      key: "categories",
      icon: <Folder aria-hidden="true" />,
      count: kids.filter((k) => k?.type === "category").length,
      label: "category|categories",
    },
    {
      key: "knowledge",
      icon: <Lightbulb aria-hidden="true" />,
      count: kids.filter((k) => k?.type === "knowledge").length,
      label: "knowledge item|knowledge items",
    },
    {
      key: "flashcards",
      icon: <Layers aria-hidden="true" />,
      count: kids.filter((k) => k?.type === "flashcard").length,
      label: "flashcard|flashcards",
    },
    {
      key: "sources",
      icon: <BookOpen aria-hidden="true" />,
      count: root ? libraryChildren(derived).length : sourcesOf(derived, node).length,
      label: "source|sources",
    },
    {
      key: "discussions",
      icon: <MessagesSquare aria-hidden="true" />,
      count: discussionsOf(derived, node.id).length,
      label: "discussion|discussions",
    },
  ].filter((c) => c.count > 0);
  if (chips.length === 0) return <span>Empty</span>;
  return (
    <span className="graph-chips">
      {chips.map((c) => {
        const [one, many] = c.label.split("|") as [string, string];
        const text = plural(c.count, one, many);
        return (
          <span
            key={c.key}
            className={`graph-chip graph-chip--${c.key}`}
            title={text}
            aria-label={text}
          >
            {c.icon}
            <span aria-hidden="true">{c.count}</span>
          </span>
        );
      })}
    </span>
  );
}

/** Whether a knowledge item proposed by an index is already in the wiki. */
function useProposalAdded(proposal: GraphProposal): boolean {
  const derived = useDerived();
  return newCandidates(derived.tree, proposal.source.id, [proposal.candidate]).length === 0;
}

/** One line under the title: what the element contains or is. */
function Summary({ item }: { item: GraphItem }) {
  const derived = useDerived();
  const { owner, libraryQuery, importing } = useGraph();
  const node = item.node;
  switch (item.kind) {
    case "library": {
      const all = libraryChildren(derived).length;
      if (importing) {
        return (
          <span>
            <Spinner small label="Adding a file" />{" "}
            {importing.step === "transcribing"
              ? "Transcribing"
              : importing.step === "splitting"
                ? "Cutting into parts"
                : "Adding"}{" "}
            “{importing.name}”{importing.detail ? ` (${importing.detail})` : ""}…
          </span>
        );
      }
      const query = libraryQuery.trim();
      if (!query) return <span>{all > 0 ? plural(all, "source") : "No source yet"}</span>;
      return (
        <span>
          {libraryChildren(derived, query).length} of {plural(all, "source")} · “{query}”
        </span>
      );
    }
    case "category":
    case "knowledge":
      return <Counts node={node!} />;
    case "group": {
      const { kind, owner: page } = item.group!;
      const count =
        kind === "sources"
          ? sourcesOf(derived, page).length
          : discussionsOf(derived, page.id).length;
      return (
        <span className="graph-chips">
          <span className="graph-chip">
            <KindIcon item={item} /> {plural(count, kind === "sources" ? "source" : "discussion")}
          </span>
        </span>
      );
    }
    case "proposal":
      return <ProposalSummary proposal={item.proposal!} />;
    case "proposed-card":
      return <span>Its flashcard</span>;
    case "flashcard":
      return owner ? <FlashcardSummary item={item} /> : <span>Question and answer</span>;
    case "source": {
      const year = node!.published?.slice(0, 4);
      const who = [node!.authors.join(", "), year].filter(Boolean).join(", ");
      return (
        <span>
          {who ? `${who} · ` : ""}
          {node!.sourceIndex?.root ? "Indexed" : "Not indexed"}
        </span>
      );
    }
    case "section": {
      const proposed = indexKnowledge(item.section!).length;
      return (
        <span>
          {item.section!.description}
          {proposed > 0 ? ` · ${plural(proposed, "knowledge item")} to extract` : ""}
        </span>
      );
    }
    case "discussion": {
      const meta = item.discussion!.meta;
      return (
        <span>
          {[meta.created && formatDate(meta.created), plural(meta.messages, "message")]
            .filter(Boolean)
            .join(" · ")}
        </span>
      );
    }
    default:
      return null;
  }
}

/** A proposed knowledge item: already in the wiki, or to add (with its flashcard). */
function ProposalSummary({ proposal }: { proposal: GraphProposal }) {
  const added = useProposalAdded(proposal);
  const { candidate } = proposal;
  if (added) return <span>In your wiki</span>;
  return (
    <span>{candidate.question.trim() ? "To add, with its flashcard" : "To add to your wiki"}</span>
  );
}

/** The answers given to a flashcard (under it): how many, the score of the last one. */
function FlashcardSummary({ item }: { item: GraphItem }) {
  const derived = useDerived();
  const answers = derived.quizEvents.filter((e) => e.card === item.id);
  const last = answers.reduce<(typeof answers)[number] | undefined>(
    (latest, e) => (!latest || e.at > latest.at ? e : latest),
    undefined,
  );
  if (!last) return <span>Not reviewed yet</span>;
  return (
    <span>
      {plural(answers.length, "answer")} · last {formatPercent(last.score)}, on{" "}
      {formatDate(last.at)}
    </span>
  );
}

function Badges({ item }: { item: GraphItem }) {
  const derived = useDerived();
  const { owner, mastery, threshold } = useGraph();
  const node = item.node ?? item.source;
  if (!node || item.kind === "library") return null;
  const value = item.node ? mastery.get(item.node.id) : undefined;
  return (
    <span className="graph-card__badges">
      {owner && item.node && value?.value !== undefined && (
        <MasteryMeter
          value={value.value}
          threshold={threshold}
          compact
          label={
            item.kind === "flashcard"
              ? "Mastery"
              : `Average mastery (${plural(value.count, "flashcard")})`
          }
        />
      )}
      {item.kind === "knowledge" && !node.sourced && <UnsourcedBadge compact />}
      {item.node && derived.pendingNodes.has(item.node.id) && (
        <span className="oe-badge oe-badge--warning" title="Changes not saved yet">
          Not saved
        </span>
      )}
      {owner && item.node && <VisibilityToggle node={item.node} compact />}
      {!owner && item.kind === "source" && !node.isPublic && !node.virtual && (
        <RecordBadge compact />
      )}
    </span>
  );
}

// ---- Content (of the active card, to read) ---------------------------------------------------

function PageText({ node, render }: { node: WikiNode; render(body: string): ReactNode }) {
  const { data, loading } = useText(node.virtual ? undefined : node.indexPath);
  if (loading) return <Spinner small label="Loading" />;
  const body = data ? parsePage(data).body : "";
  return body.trim() ? <>{render(body)}</> : null;
}

/**
 * The description of a category, written by Eugenia from what it holds; for the root of the
 * wiki, a summary of all its categories of knowledge. Without one yet, the text of the page
 * (never for the root: it presents the wiki, not the knowledge it holds).
 */
function CategoryContent({ node }: { node: WikiNode }) {
  const derived = useDerived();
  const { owner } = useGraph();
  // When reading the public part, `_summary.md` holds the public description.
  const file = node.summaries.private ?? node.summaries.public;
  const { data, loading } = useText(file?.path);
  const state = owner ? derived.summaryStates.private.get(node.id) : undefined;
  const summary = data ? parseSummary(data) : undefined;
  const root = node.id === derived.tree.rootId;
  if (file) {
    return (
      <div className="graph-card__description" aria-label="Description">
        {loading && <Spinner small label="Loading" />}
        {summary && <Markdown text={summary.body} path={file.path} />}
        {state?.status === "stale" && <SummaryStatusBadge state={state} />}
      </div>
    );
  }
  if (root) {
    return (
      <p className="muted small">
        Eugenia sums up here the knowledge of your wiki, once its categories hold some.
      </p>
    );
  }
  return (
    <PageText
      node={node}
      render={(body) => (
        <div className="graph-card__text">
          <Markdown text={body} path={node.indexPath} />
        </div>
      )}
    />
  );
}

function KnowledgeContent({ node }: { node: WikiNode }) {
  return (
    <PageText
      node={node}
      render={(body) => (
        <div className="graph-card__text">
          <Markdown
            text={parseKnowledgeBody(body).statement}
            path={node.indexPath}
            className="prose knowledge"
          />
        </div>
      )}
    />
  );
}

/** The question (the input of the card takes the answer; see `CardInput`). */
function FlashcardContent({ node }: { node: WikiNode }) {
  return (
    <PageText
      node={node}
      render={(body) => (
        <div className="graph-card__text">
          <Markdown
            text={parseFlashcardBody(body).question || "_(missing question)_"}
            path={node.indexPath}
          />
        </div>
      )}
    />
  );
}

/** State of the index of a source, for the owner. */
function useIndexStatus(node: WikiNode, enabled: boolean): SourceIndexStatus | null {
  const workspace = useWiki((s) => s.workspace);
  const version = useWiki((s) => s.version);
  const [status, setStatus] = useState<SourceIndexStatus | null>(null);
  useEffect(() => {
    if (!workspace || !enabled) return;
    let cancelled = false;
    sourceIndexState(workspace, node).then(
      (state) => !cancelled && setStatus(state.status),
      () => !cancelled && setStatus(null),
    );
    return () => {
      cancelled = true;
    };
  }, [workspace, enabled, node, version]);
  return status;
}

/** Knowledge proposed by a part of an index (and the parts below it): how much is left to add. */
function ProposedKnowledge({ source, section }: { source: WikiNode; section: SourceIndexNode }) {
  const derived = useDerived();
  const all = indexKnowledge(section).map((k) => k.candidate);
  if (all.length === 0) return null;
  const remaining = newCandidates(derived.tree, source.id, all).length;
  return (
    <span className="graph-card__label">
      {plural(all.length, "knowledge item")} to extract
      {remaining < all.length ? ` · ${all.length - remaining} in your wiki` : ""}
    </span>
  );
}

const AUDIO_FILE = /\.(mp3|m4a|wav|ogg|oga|opus|flac|aac|webm|weba|mp4|mpeg|mpga)$/i;

/** A recording, played in the card: read only when the user asks to listen. */
function Recording({ path }: { path: string }) {
  const [listening, setListening] = useState(false);
  const { data: url, loading, error } = useBinaryUrl(listening ? path : undefined);
  if (!listening) {
    return (
      <button
        type="button"
        className="oe-button oe-button--ghost oe-button--sm graph-card__original-link"
        onClick={(e) => {
          e.stopPropagation();
          setListening(true);
        }}
      >
        <Play aria-hidden="true" /> Listen to the recording
      </button>
    );
  }
  if (error) return <p className="muted small">Unreadable recording: {error}</p>;
  if (loading || !url) return <Spinner small label="Loading the recording" />;
  // eslint-disable-next-line jsx-a11y/media-has-caption -- the transcription is the page itself
  return <audio className="graph-card__audio" controls autoPlay src={url} />;
}

/** The original of a source, always within reach: its address, its file (a recording played). */
function Original({ node }: { node: WikiNode }) {
  const path = node.file ? joinPath(node.path, node.file) : undefined;
  // (A private file is not published: reading the public part, it is not there.)
  const attached = path && node.attachments.some((a) => a.path === path) ? path : undefined;
  const audio =
    attached !== undefined && (node.sourceKind === "audio" || AUDIO_FILE.test(attached));
  if (!node.url && !attached) return null;
  let host = node.url ?? "";
  try {
    host = new URL(node.url ?? "").hostname.replace(/^www\./, "");
  } catch {
    // not an address: shown as is
  }
  return (
    <div className="graph-card__original" aria-label="Original">
      {attached && audio && <Recording path={attached} />}
      {node.url && (
        <a
          className="oe-button oe-button--ghost oe-button--sm graph-card__original-link"
          href={node.url}
          target="_blank"
          rel="noopener noreferrer"
        >
          <ExternalLink aria-hidden="true" /> {host || "The original"}
        </a>
      )}
      {attached && !audio && (
        <button
          type="button"
          className="oe-button oe-button--ghost oe-button--sm graph-card__original-link"
          onClick={(e) => {
            e.stopPropagation();
            openAttachment(attached).catch((error: unknown) => toast(String(error), "error"));
          }}
        >
          <FileText aria-hidden="true" /> {node.file}
        </button>
      )}
    </div>
  );
}

function SourceContent({ node }: { node: WikiNode }) {
  const { owner } = useGraph();
  const record = !owner && !node.isPublic && !node.virtual;
  const { index, loading } = useSourceIndex(record ? undefined : node);
  const status = useIndexStatus(node, owner);
  const job = useTasks((s) => s.tasks[node.id]);
  return (
    <>
      {index ? (
        <div className="graph-card__text">
          <p>{index.root.description}</p>
        </div>
      ) : loading ? (
        <Spinner small label="Loading the index" />
      ) : null}
      {record && (
        <p className="muted small">
          The content of this source is private: only its bibliographic record is published.
        </p>
      )}
      {job ? (
        <p className="muted small">
          <Spinner small label="Indexing" /> Eugenia is indexing this source…
        </p>
      ) : (
        owner &&
        status &&
        status !== "current" && <p className="muted small">{INDEX_STATUS_LABELS[status]}</p>
      )}
      {index && <ProposedKnowledge source={node} section={index.root} />}
      <Original node={node} />
    </>
  );
}

function SectionContent({ source, section }: { source: WikiNode; section: SourceIndexNode }) {
  return (
    <>
      <div className="graph-card__text">
        <p>{section.description}</p>
      </div>
      <ProposedKnowledge source={source} section={section} />
    </>
  );
}

/** Adds a proposed knowledge item (and its flashcard) to the wiki, in one click. */
function AddProposal({ item }: { item: GraphItem }) {
  const editable = useCanEdit();
  const { reveal } = useGraph();
  const proposal = item.proposal!;
  const added = useProposalAdded(proposal);
  const [adding, setAdding] = useState(false);
  if (added) return <p className="muted small">This knowledge is in your wiki.</p>;
  if (!editable) return null;
  return (
    <button
      type="button"
      className="oe-button oe-button--secondary oe-button--sm graph-card__add"
      disabled={adding}
      onClick={(e) => {
        e.stopPropagation();
        setAdding(true);
        addProposal(item, reveal)
          .catch((error: unknown) => toast(errorMessage(error), "error"))
          .finally(() => setAdding(false));
      }}
    >
      {adding ? <Spinner small label="Adding" /> : <Plus aria-hidden="true" />} Add it to my wiki
    </button>
  );
}

function ProposalContent({ item }: { item: GraphItem }) {
  const proposal = item.proposal!;
  return (
    <>
      <div className="graph-card__text">
        <Markdown
          text={proposal.candidate.statement}
          path={proposal.source.indexPath}
          className="prose knowledge"
        />
      </div>
      <AddProposal item={item} />
    </>
  );
}

function ProposedCardContent({ item }: { item: GraphItem }) {
  const proposal = item.proposal!;
  return (
    <>
      <div className="graph-card__text">
        <span className="graph-card__label">Answer</span>
        <Markdown text={proposal.candidate.answer} path={proposal.source.indexPath} />
      </div>
      <AddProposal item={item} />
    </>
  );
}

function DiscussionContent({ item }: { item: GraphItem }) {
  const meta = item.discussion!.meta;
  return (
    <div className="graph-card__text">
      {meta.preview ? <p>{meta.preview}</p> : <p className="muted">No message yet.</p>}
    </div>
  );
}

function Content({ item }: { item: GraphItem }) {
  switch (item.kind) {
    case "category":
      return <CategoryContent node={item.node!} />;
    case "knowledge":
      return <KnowledgeContent node={item.node!} />;
    case "flashcard":
      return <FlashcardContent node={item.node!} />;
    case "source":
      return <SourceContent node={item.node!} />;
    case "section":
      return <SectionContent source={item.source!} section={item.section!} />;
    case "proposal":
      return <ProposalContent item={item} />;
    case "proposed-card":
      return <ProposedCardContent item={item} />;
    case "discussion":
      return <DiscussionContent item={item} />;
    default:
      return null;
  }
}

// ---- Card -------------------------------------------------------------------------------------

export const GraphCard = memo(function GraphCard({ data, selected }: NodeProps<GraphCardNode>) {
  return <Card item={data.item} branch={data.branch} selected={!!selected} />;
});

/** The card itself: rendered again when its element or its state changes, not when it moves. */
const Card = memo(function Card({
  item,
  branch,
  selected,
}: {
  item: GraphItem;
  branch: boolean;
  selected: boolean;
}) {
  const derived = useDerived();
  const { focusId } = useGraph();
  const count = item.childCount;
  // Active, the description replaces the line under the title (the library and the groups keep
  // their count).
  const described = selected && item.kind !== "library" && item.kind !== "group";
  // Cards that show what they hold, a logo and a number for each kind: the arrow alone.
  const counted = item.kind === "category" || item.kind === "knowledge";
  return (
    <div
      className={`graph-card graph-card--${item.kind}${selected ? " is-selected" : ""}${
        item.id === focusId ? " is-focus" : ""
      }${branch ? " is-branch" : ""}`}
    >
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <div className="graph-card__head">
        <span className="graph-card__kind">
          <KindIcon item={item} /> <span>{kindLabel(item, derived.tree.rootId)}</span>
        </span>
        <Badges item={item} />
      </div>
      <span className="graph-card__title">{item.title}</span>
      {!described && (
        <span className="graph-card__summary">
          <Summary item={item} />
        </span>
      )}
      {selected && (
        <div className="graph-card__body nodrag nowheel nopan">
          <Content item={item} />
          <CardInput item={item} />
        </div>
      )}
      {/* Children not shown (only those of the active card and its branch are): how many. */}
      {item.expandable && !branch && (
        <span
          className="graph-card__more"
          aria-hidden="true"
          title={count > 0 ? plural(count, "child", "children") : "Children"}
        >
          {count > 0 && !counted && <span>{count}</span>}
          <ChevronRight />
        </span>
      )}
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  );
});
