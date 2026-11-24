/**
 * Card of an element in the unified graph (§9.2, view 7): category, knowledge item, flashcard,
 * source, section of an index or discussion. It shows what the element is; active, its content,
 * to read — a flashcard, the answers given to it in the quizzes. Every action on it is on its
 * page, opened in a window over the graph from the card, by a double click or with the space bar:
 * with the menu of the graph, the graph alone is enough to reach everything the app does. Its
 * visibility icon makes it public or private in one click.
 */
import { createContext, memo, useContext, useEffect, useState, type ReactNode } from "react";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { ChevronRight, ListTree, PanelTop } from "lucide-react";
import {
  indexKnowledge,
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
import type { GraphItem } from "../lib/graph.ts";
import { formatDate, formatPercent, plural } from "../lib/format.ts";
import { useDerived, useText } from "../lib/hooks.ts";
import { useSourceIndex } from "../lib/indexing.ts";
import type { BranchMastery } from "../lib/mastery.ts";
import { useTasks } from "../lib/tasks.ts";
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
import { Markdown } from "./Markdown.tsx";
import { VisibilityToggle } from "./NodeActions.tsx";
import { QuizAnswers, useQuizAnswers } from "./QuizAnswers.tsx";
import { INDEX_STATUS_LABELS } from "./SourcePanels.tsx";

export interface GraphContextValue {
  owner: boolean;
  editable: boolean;
  focusId: string;
  threshold: number;
  mastery: Map<string, BranchMastery>;
  /** Opens the page of a card in a window over the graph, with every action on it. */
  openPage(id: string): void;
}

export const GraphContext = createContext<GraphContextValue | null>(null);

function useGraph(): GraphContextValue {
  const value = useContext(GraphContext);
  if (!value) throw new Error("GraphCard outside of the graph.");
  return value;
}

/** `branch`: the card is on the branch of the active element (from the root down to it). */
export type GraphCardNode = Node<{ item: GraphItem; branch: boolean }, "item">;

export const KIND_LABELS: Record<GraphItem["kind"], string> = {
  category: "Category",
  knowledge: "Knowledge",
  flashcard: "Flashcard",
  source: "Source",
  section: "Part of an index",
  discussion: "Discussion",
};

function kindLabel(item: GraphItem, rootId: string): string {
  if (item.kind === "category" && item.id === rootId) return "Wiki";
  if (item.kind === "source" && item.node?.sourceKind)
    return SOURCE_KIND_LABELS[item.node.sourceKind];
  if (item.kind === "discussion" && item.discussion)
    return DISCUSSION_KIND_LABELS[item.discussion.meta.kind];
  return KIND_LABELS[item.kind];
}

function KindIcon({ item }: { item: GraphItem }) {
  if (item.node) return <TypeIcon node={item.node} />;
  if (item.discussion) return <DiscussionKindIcon kind={item.discussion.meta.kind} />;
  return <ListTree aria-hidden="true" />;
}

/** One line under the title: what the element contains or is. */
function Summary({ item }: { item: GraphItem }) {
  const derived = useDerived();
  const { owner, mastery } = useGraph();
  const node = item.node;
  switch (item.kind) {
    case "category": {
      const kids = node!.childIds.map((id) => derived.tree.nodes.get(id));
      const categories = kids.filter((k) => k?.type === "category").length;
      const knowledge = kids.filter((k) => k?.type === "knowledge").length;
      const sources = derived.hierarchy.sourcesAt.get(node!.id)?.length ?? 0;
      const discussions = derived.hierarchy.discussionsAt.get(node!.id)?.length ?? 0;
      const parts = [
        categories > 0 && plural(categories, "category", "categories"),
        knowledge > 0 && plural(knowledge, "knowledge item"),
        sources > 0 && plural(sources, "source"),
        discussions > 0 && plural(discussions, "discussion"),
      ].filter(Boolean);
      return <span>{parts.length > 0 ? parts.join(" · ") : "Empty"}</span>;
    }
    case "knowledge": {
      const cards = node!.childIds.length;
      return (
        <span>
          {node!.description ? `${node!.description} · ` : ""}
          {cards > 0 ? plural(cards, "flashcard") : "No flashcard"}
        </span>
      );
    }
    case "flashcard":
      return owner ? <FlashcardSummary node={node!} /> : <span>Question and answer</span>;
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
  }
}

/** The answers given to a flashcard: how many, the score of the last one. */
function FlashcardSummary({ node }: { node: WikiNode }) {
  const answers = useQuizAnswers(node.id);
  const last = answers[0];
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
  if (!node) return null;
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

function CategoryContent({ node }: { node: WikiNode }) {
  const derived = useDerived();
  const { owner } = useGraph();
  // When reading the public part, `_summary.md` holds the public description.
  const file = node.summaries.private ?? node.summaries.public;
  const { data, loading } = useText(file?.path);
  const state = owner ? derived.summaryStates.private.get(node.id) : undefined;
  const summary = data ? parseSummary(data) : undefined;
  return (
    <>
      {(file || state?.status === "missing") && (
        <div className="graph-card__description" aria-label="Sub-wiki description">
          <span className="graph-card__label">
            Description <SummaryStatusBadge state={state} />
          </span>
          {loading && <Spinner small label="Loading" />}
          {summary && <Markdown text={summary.body} path={file!.path} />}
          {!file && <p className="muted small">This sub-wiki has no description yet.</p>}
        </div>
      )}
      <PageText
        node={node}
        render={(body) => (
          <div className="graph-card__text">
            <Markdown text={body} path={node.indexPath} />
          </div>
        )}
      />
    </>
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

/** The question, then the answers given to it in the quizzes (the latest ones). */
function FlashcardContent({ node }: { node: WikiNode }) {
  return (
    <>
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
      <QuizAnswers cardId={node.id} limit={3} />
    </>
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
    <div className="graph-card__proposed">
      <span className="graph-card__label">
        {plural(all.length, "knowledge item")} to extract
        {remaining < all.length ? ` · ${all.length - remaining} in your wiki` : ""}
      </span>
    </div>
  );
}

function SourceContent({ node }: { node: WikiNode }) {
  const derived = useDerived();
  const { owner } = useGraph();
  const record = !owner && !node.isPublic && !node.virtual;
  const { index, loading } = useSourceIndex(record ? undefined : node);
  const status = useIndexStatus(node, owner);
  const job = useTasks((s) => s.tasks[node.id]);
  const category = node.filedIn ? derived.tree.nodes.get(node.filedIn) : undefined;
  const used = derived.knowledgeBySource.get(node.id)?.length ?? 0;
  return (
    <>
      <dl className="graph-card__record">
        {node.authors.length > 0 && (
          <>
            <dt>Authors</dt>
            <dd>{node.authors.join(", ")}</dd>
          </>
        )}
        {node.published && (
          <>
            <dt>Published</dt>
            <dd>{node.published}</dd>
          </>
        )}
        {node.url && (
          <>
            <dt>Address</dt>
            <dd>{node.url.replace(/^https?:\/\//, "")}</dd>
          </>
        )}
        <dt>Filed in</dt>
        <dd>
          {category && category.id !== derived.tree.rootId
            ? category.title
            : "Not filed in a category yet"}
        </dd>
        <dt>Cited by</dt>
        <dd>{used > 0 ? plural(used, "knowledge item") : "No knowledge item yet"}</dd>
      </dl>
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
        status && (
          <p className="muted small">
            <ListTree aria-hidden="true" className="inline-icon" /> {INDEX_STATUS_LABELS[status]}
            {index?.generated && status !== "missing"
              ? ` · indexed on ${formatDate(index.generated)} by ${index.model}`
              : ""}
          </p>
        )
      )}
      {loading && !index && <Spinner small label="Loading the index" />}
      {index && (
        <>
          <div className="graph-card__text">
            <p>{index.root.description}</p>
          </div>
          <ProposedKnowledge source={node} section={index.root} />
        </>
      )}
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
    case "discussion":
      return <DiscussionContent item={item} />;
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
  const { focusId, openPage } = useGraph();
  const count = item.childCount;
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
      {/* Selected, a knowledge item or a part of an index shows its whole text instead. */}
      {!(selected && (item.kind === "section" || item.kind === "knowledge")) && (
        <span className="graph-card__summary">
          <Summary item={item} />
        </span>
      )}
      {selected && (
        <div className="graph-card__body nodrag nowheel nopan">
          <Content item={item} />
          <button
            type="button"
            className="oe-button oe-button--secondary oe-button--sm graph-card__open"
            aria-label={`Open the page of ${item.title}`}
            title="Its page, with every action on it (space bar, or double click)"
            onClick={(e) => {
              e.stopPropagation();
              openPage(item.id);
            }}
          >
            <PanelTop aria-hidden="true" /> Page <kbd className="kbd">Space</kbd>
          </button>
        </div>
      )}
      {/* Children not shown (only those of the active card and its branch are): how many. */}
      {item.expandable && !branch && (
        <span
          className="graph-card__more"
          aria-hidden="true"
          title={count > 0 ? plural(count, "child", "children") : "Children"}
        >
          {count > 0 && <span>{count}</span>}
          <ChevronRight />
        </span>
      )}
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  );
});
