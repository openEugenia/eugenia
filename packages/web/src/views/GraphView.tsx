/**
 * Unified graph (§9.2, view 0): the whole common hierarchy — categories, knowledge items and
 * their flashcards, the sources filed in the categories and the parts of their index, the
 * discussions placed under the pages — as one tree, drawn with xyflow. Around the active card,
 * only its branch from the root, its siblings and its children are shown, and the active card is
 * brought to the center of the screen at its real size. Only the links of this tree are drawn.
 * The layout is computed, never dragged: a tree from left to right, the branch of the active card
 * on one straight line, each column stacked on its own (the siblings of the active card stay
 * right above and below it, however many children it has). The arrow keys move along the
 * hierarchy. The active card shows its content and an input to write to Eugenia about it (Enter,
 * or `/` for its commands: discuss, answer a flashcard, quiz, note, ask…); the space bar (or a
 * double click, or its button) opens its page in a window, with every action on it, and the menu
 * (M) gathers everything else the app does. The activities (editor, quiz, extraction, library,
 * settings…) open in that window too, and a link to an element moves the graph to it: the graph
 * alone is enough to do everything. The active card and the activity open are in the address
 * (`at`, `open`): a link to them can be shared, and the Back button of the browser closes the
 * window. Coming back to the graph, the active card is the one left.
 *
 * The discussion mode (`talk`: the D key, or a message written to Eugenia on a card) puts a page
 * forward and blurs the rest of the graph behind it: its conversations hang under it as one tree
 * of messages, from top to bottom — each reply under the message it answers, so that a
 * conversation can branch (another question, another answer of Eugenia). The arrow keys move
 * through the messages (up to the message answered, down to its answers, left and right to the
 * other answers); Enter writes under the active message, and Eugenia's answer comes in its own
 * card as she writes it. Escape (or the Back button) comes back to the graph.
 */
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  Background,
  BackgroundVariant,
  getViewportForBounds,
  MiniMap,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useStoreApi,
  type AriaLabelConfig,
  type Edge,
  type NodeChange,
  type NodeTypes,
} from "@xyflow/react";
import "@xyflow/react/dist/base.css";
import {
  ArrowUpLeft,
  Keyboard,
  LayoutGrid,
  Map as MapIcon,
  MessagesSquare,
  Minus,
  Plus,
  Scan,
  X,
} from "lucide-react";
import {
  branchOf,
  hierarchyAncestors,
  latestOf,
  newMessage,
  readDiscussion,
  readSourceIndex,
  sourceIndexPages,
  threadOf,
  type DiscussionDocument,
  type SourceIndexNode,
  type ThreadMessage,
} from "@openeugenia/core";
import { isAbortError } from "@openeugenia/ai";
import { GraphCard, KIND_LABELS, type GraphCardNode } from "../components/GraphCard.tsx";
import {
  GraphContext,
  type CardInputHandle,
  type GraphContextValue,
} from "../components/GraphContext.ts";
import { Loading } from "../components/common.tsx";
import { ErrorBoundary } from "../components/ErrorBoundary.tsx";
import { MessageCard } from "../components/MessageCard.tsx";
import { Modal } from "../components/Modal.tsx";
import { WikiMenu } from "../components/WikiMenu.tsx";
import { answer, newConversation, saveMessages } from "../lib/conversation.ts";
import {
  alignedBranch,
  conversationPage,
  discussionGraphId,
  focusGraph,
  graphPath,
  layoutTalk,
  layoutTree,
  messageGraphId,
  pageRoute,
  recordTrail,
  sectionGraphId,
  talkGraph,
  type GraphItem,
  type GraphKind,
  type GraphMessage,
  type Point,
  type Size,
} from "../lib/graph.ts";
import { plural } from "../lib/format.ts";
import { handOff, type Handoff } from "../lib/handoff.ts";
import { useCanEdit, useDerived, useIsOwner } from "../lib/hooks.ts";
import { branchMasteryMap } from "../lib/mastery.ts";
import { hasAI } from "../lib/settings.ts";
import {
  address,
  graphActivity,
  hostNavigation,
  href,
  linkRoute,
  navigate,
  routeNodeId,
  type GraphState,
  type NavigateOptions,
  type Route,
} from "../lib/router.ts";
import type { Derived } from "../lib/workspace.ts";
import { useSettings } from "../store/settings.ts";
import { errorMessage, toast } from "../store/ui.ts";
import { useWiki } from "../store/wiki.ts";
import { WikiRoute } from "./WikiRoute.tsx";

const NODE_TYPES: NodeTypes = { item: GraphCard, message: MessageCard };

/** Colors of the kinds in the overview (the same as the cards). */
const MINIMAP_COLORS: Record<GraphKind, string> = {
  category: "var(--viz-series-1)",
  knowledge: "var(--viz-series-2)",
  flashcard: "var(--viz-series-3)",
  source: "var(--viz-series-4)",
  section: "color-mix(in srgb, var(--viz-series-4) 60%, var(--viz-muted))",
  discussion: "var(--viz-muted)",
  message: "var(--viz-muted)",
};

const KINDS: GraphKind[] = [
  "category",
  "knowledge",
  "flashcard",
  "source",
  "section",
  "discussion",
];

const ARIA_LABELS: Partial<AriaLabelConfig> = {
  "node.a11yDescription.default":
    "Press enter to select a card; on the active card, enter writes to Eugenia about it (slash lists its commands: discuss, answer, quiz, note, ask), escape comes back to the graph. Space opens its page, with all its actions; D shows its discussions under it (the discussion mode: the up and down arrows move through the messages, escape comes back). The arrow keys move through the hierarchy: left to the parent, right to the children, up and down to the siblings. M opens the menu of the wiki.",
};

const ARROWS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]);

const ORIGIN: Point = { x: 0, y: 0 };
const MIN_ZOOM = 0.1;
/** Duration of the moves of the cards when the layout changes. */
const MOVE_MS = 260;

/** Size of a card before it is measured. */
function estimate(item: GraphItem, selected: boolean): Size {
  if (item.kind === "message") return { width: 320, height: selected ? 240 : 110 };
  if (selected) return { width: 352, height: 320 };
  return { width: item.kind === "flashcard" ? 208 : 240, height: 92 };
}

const OVERVIEW_KEY = "eugenia:graph-overview";

/** Where the active card of a graph is kept, to come back to it. */
function activeKey(workspace: string, focusId: string): string {
  return `eugenia:graph-active:${workspace}:${focusId}`;
}

function saveActive(workspace: string, focusId: string, id: string): void {
  try {
    localStorage.setItem(activeKey(workspace, focusId), JSON.stringify(id));
  } catch {
    // storage unavailable
  }
}

/** The card of a graph left active last time, if any. */
function loadActive(workspace: string, focusId: string): string | undefined {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(activeKey(workspace, focusId)) ?? "null",
    );
    // (An earlier version kept its whole branch.)
    const id: unknown = Array.isArray(value) ? value.at(-1) : value;
    return typeof id === "string" ? id : undefined;
  } catch {
    return undefined;
  }
}

/** What the graph keeps in the entries of the history (see `windowDepth`, `talkDepth`). */
interface GraphHistory {
  graphWindows?: number;
  graphTalk?: number;
}

function graphHistory(): GraphHistory {
  const state: unknown = history.state;
  if (!state || typeof state !== "object") return {};
  const { graphWindows, graphTalk } = state as Record<string, unknown>;
  return {
    ...(typeof graphWindows === "number" && graphWindows > 0 ? { graphWindows } : {}),
    ...(typeof graphTalk === "number" && graphTalk > 0 ? { graphTalk } : {}),
  };
}

/**
 * Number of steps taken from the graph alone up to this entry of the history: windows opened
 * (pages, activities), the discussion mode (0: none).
 */
function windowDepth(): number {
  return graphHistory().graphWindows ?? 0;
}

/** The step of the history that entered the discussion mode (0: entered from a shared link). */
function talkDepth(): number {
  return graphHistory().graphTalk ?? 0;
}

/** The state of the history for one more step from this one. */
function oneStepMore(): GraphHistory {
  return { ...graphHistory(), graphWindows: windowDepth() + 1 };
}

/** The state of the graph in its address, without empty values. */
function clean(state: GraphState): GraphState {
  return {
    ...(state.at ? { at: state.at } : {}),
    ...(state.talk ? { talk: state.talk } : {}),
    ...(state.open ? { open: state.open } : {}),
  };
}

/** Activities where the user writes: Escape does not close their window. */
const WORK = new Set<Route["name"]>([
  "edit",
  "new",
  "extract",
  "quiz",
  "discussion",
  "ask",
  "settings",
]);

const ACTIVITY_LABELS: Partial<Record<Route["name"], string>> = {
  node: "Page",
  edit: "Edit",
  new: "New",
  extract: "Extract knowledge",
  quiz: "Quiz",
  discussion: "Discussion",
  discussions: "Discussions",
  library: "Library",
  ask: "Questions",
  dashboard: "Dashboard",
  search: "Search",
  settings: "Settings",
  changes: "Changes and synchronization",
  summaries: "Sub-wiki descriptions",
  tasks: "Eugenia's tasks",
};

/** Title of the window of an activity: what it is, and on which element. */
function activityTitle(route: Route, derived: Derived): string {
  const titleOf = (id: string | undefined): string | undefined =>
    id === undefined ? undefined : derived.tree.nodes.get(id)?.title;
  if (route.name === "new") {
    const where = titleOf(route.category) ?? titleOf(route.parentId);
    return `New ${route.type}${where ? ` · ${where}` : ""}`;
  }
  if (route.name === "discussion") {
    const label = route.kind === "note" ? "Quick note" : "Discussion";
    const about = titleOf(route.about);
    return about ? `${label} · ${about}` : label;
  }
  const label = ACTIVITY_LABELS[route.name] ?? "Eugenia";
  const id = "id" in route ? route.id : undefined;
  const about = titleOf(id);
  return about ? `${label} · ${about}` : label;
}

function loadOverview(): boolean {
  try {
    return localStorage.getItem(OVERVIEW_KEY) === "shown";
  } catch {
    return false;
  }
}

/** Index of a source, read when the source is shown open; `sha`: of its root page. */
type LoadedIndex = { sha: string; root: SourceIndexNode | null };

function reducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

/**
 * Positions shown on screen: the cards move to their new place in a short animation (their links
 * follow), so that the user sees where each one goes; new cards appear in place. `snap`: jump
 * there instead (first display).
 */
function useMovingPositions(
  target: Map<string, Point>,
  snap: RefObject<boolean>,
): Map<string, Point> {
  const [shown, setShown] = useState(target);
  const current = useRef(shown);
  current.current = shown;
  useEffect(() => {
    const from = current.current;
    if (from === target) return;
    const moves = [...target].some(([id, to]) => {
      const at = from.get(id);
      return at !== undefined && (Math.abs(at.x - to.x) > 0.5 || Math.abs(at.y - to.y) > 0.5);
    });
    if (!moves || snap.current || reducedMotion()) {
      setShown(target);
      return;
    }
    const begin = performance.now();
    let frame = 0;
    const step = (now: number): void => {
      const t = Math.min(1, (now - begin) / MOVE_MS);
      if (t >= 1) {
        setShown(target);
        return;
      }
      const k = easeInOutCubic(t);
      const next = new Map<string, Point>();
      for (const [id, to] of target) {
        const at = from.get(id);
        next.set(id, at ? { x: at.x + (to.x - at.x) * k, y: at.y + (to.y - at.y) * k } : to);
      }
      setShown(next);
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target, snap]);
  return shown;
}

function Graph({ focusId, state }: { focusId: string | undefined; state: GraphState }) {
  const { at, open, talk: talkParam } = state;
  const derived = useDerived();
  const owner = useIsOwner();
  const editable = useCanEdit();
  const workspace = useWiki((s) => s.workspace)!;
  const { tree } = derived;
  const focus = tree.nodes.get(focusId ?? tree.rootId) ?? tree.nodes.get(tree.rootId)!;
  // The discussion mode: the conversations of a page, the rest of the graph blurred behind.
  const talkNode = talkParam ? tree.nodes.get(talkParam) : undefined;
  const talking = talkNode && !talkNode.virtual ? talkNode.id : null;
  // Eugenia's answer being written, in the discussion mode.
  const [answering, setAnswering] = useState<GraphMessage | null>(null);
  const answerControl = useRef<AbortController | null>(null);
  const { setCenter, setViewport, zoomIn, zoomOut } = useReactFlow();
  const store = useStoreApi();
  const screen = useRef<HTMLDivElement>(null);
  // The input of the active card (Enter, `/`).
  const input = useRef<CardInputHandle | null>(null);

  // The active card is in the address (`at`); left out, the one left last time, else the root.
  // While the history goes back over windows to follow a link, the card it leads to.
  const pending = useRef<string | null>(null);
  // In the discussion mode, the graph behind is that of its page.
  const wanted = talking ?? pending.current ?? at ?? loadActive(workspace.key, focus.id);
  // The active card is selected, unless the user unselected it (a click on the background).
  const [unselected, setUnselected] = useState<string | null>(null);
  // Child last visited from each card (parent → child): the right arrow goes back to it.
  const [trail, setTrail] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [sizes, setSizes] = useState<Map<string, Size>>(new Map());
  const [indexes, setIndexes] = useState<Map<string, LoadedIndex>>(new Map());
  // Menu of the wiki (M).
  const [menu, setMenu] = useState(false);
  // The address of this graph in a given state.
  const graphRoute = useCallback(
    (next: GraphState): Route =>
      focusId ? { name: "graph", id: focusId, ...clean(next) } : { name: "root", ...clean(next) },
    [focusId],
  );
  // Activity open in a window over the graph (page, editor, quiz, discussion…): in the address.
  const activity = useMemo(
    () => graphActivity(graphRoute(open ? { open } : {})),
    [graphRoute, open],
  );
  // Overview of the whole graph (minimap): optional, it hides a corner of the graph.
  const [overview, setOverview] = useState(loadOverview);
  useEffect(() => {
    try {
      if (overview) localStorage.setItem(OVERVIEW_KEY, "shown");
      else localStorage.removeItem(OVERVIEW_KEY);
    } catch {
      // storage unavailable
    }
  }, [overview]);
  const loading = useRef(new Set<string>());
  // The view follows a card (none: the active one), centered at its real size, for a moment once
  // it is measured (its text is read, it grows); `until`: set at the first centering.
  // `sticky`: as long as the card grows (Eugenia's answer being written).
  const follow = useRef<{
    id?: string;
    duration: number;
    until: number | null;
    sticky?: boolean;
  } | null>(null);
  // Until the first centering, the cards jump to their place instead of moving there.
  const snap = useRef(true);

  // Indexes still matching their source.
  const indexMap = useMemo(() => {
    const map = new Map<string, SourceIndexNode | null>();
    for (const [id, loaded] of indexes) {
      if (tree.nodes.get(id)?.sourceIndex?.root?.sha === loaded.sha) map.set(id, loaded.root);
    }
    return map;
  }, [indexes, tree]);

  // The branch of the active card, from the root of this graph.
  const path = useMemo(() => {
    const full = wanted ? graphPath(derived, wanted) : null;
    const from = full ? full.indexOf(focus.id) : -1;
    return full && from >= 0 ? full.slice(from) : [focus.id];
  }, [derived, wanted, focus.id]);
  const graph = useMemo(
    () => focusGraph(derived, focus.id, path, indexMap),
    [derived, focus.id, path, indexMap],
  );
  // The messages of the discussion mode, under its page.
  const talkView = useMemo(
    () => (talking ? talkGraph(derived, talking, at, trail, answering) : null),
    [derived, talking, at, trail, answering],
  );
  const activeId = talkView ? talkView.activeId : graph.activeId;
  const selected = unselected === activeId ? null : activeId;
  const items = useMemo(
    () => (talkView ? [...graph.items, ...talkView.items] : graph.items),
    [graph.items, talkView],
  );
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);

  // The index of a source is read once, when the source (or a part of it) is active.
  useEffect(() => {
    for (const item of graph.items) {
      const node = item.node;
      const sha = node?.sourceIndex?.root?.sha;
      if (item.kind !== "source" || !item.expanded || !node || !sha || indexMap.has(node.id))
        continue;
      const key = `${node.id}:${sha}`;
      if (loading.current.has(key)) continue;
      loading.current.add(key);
      const pages = sourceIndexPages(workspace.files.keys(), node).flatMap((path) => {
        const file = workspace.files.get(path);
        return file ? [file] : [];
      });
      workspace
        .prefetch(pages)
        .then(() => readSourceIndex(workspace, node))
        .then(
          (doc) =>
            setIndexes((prev) => new Map(prev).set(node.id, { sha, root: doc?.root ?? null })),
          (error: unknown) => {
            setIndexes((prev) => new Map(prev).set(node.id, { sha, root: null }));
            toast(`Unreadable index of "${node.title}": ${errorMessage(error)}`, "error");
          },
        )
        .finally(() => loading.current.delete(key));
    }
  }, [graph.items, indexMap, workspace]);

  const onBranch = useMemo(
    () => new Set(talkView ? talkView.branch : graph.branch),
    [graph.branch, talkView],
  );
  const line = useMemo(
    () => alignedBranch(graph.items, graph.activeId, trail),
    [graph.items, graph.activeId, trail],
  );

  const sizeOf = useCallback(
    (id: string): Size => sizes.get(id) ?? estimate(byId.get(id)!, id === selected),
    [byId, sizes, selected],
  );
  // Where the cards go, and where they are shown while they move there.
  // The messages from top to bottom under their page, which keeps its place in the graph.
  const positions = useMemo(() => {
    const placed = layoutTree(graph.items, sizeOf, { line });
    const page = talking ? placed.get(talking) : undefined;
    if (!talkView || !talking || !page) return placed;
    const width = sizeOf(talking).width;
    const below = layoutTalk(talking, talkView.items, sizeOf, { line: talkView.line });
    for (const item of talkView.items) {
      const p = below.get(item.id);
      if (p) placed.set(item.id, { x: p.x + page.x + width / 2, y: p.y + page.y });
    }
    return placed;
  }, [graph.items, sizeOf, line, talkView, talking]);
  const shown = useMovingPositions(positions, snap);

  const nodes = useMemo<GraphCardNode[]>(
    () =>
      items.map((item) => {
        const size = sizes.get(item.id);
        const branch = onBranch.has(item.id);
        const hidden = !branch && item.childCount > 0;
        // In the discussion mode, the graph is behind: blurred, out of reach.
        const behind = talking !== null && item.kind !== "message" && item.id !== talking;
        const who = item.message?.data.role === "eugenia" ? "Eugenia" : "You";
        return {
          id: item.id,
          type: item.kind === "message" ? "message" : "item",
          position: shown.get(item.id) ?? positions.get(item.id) ?? ORIGIN,
          data: { item, branch },
          selected: item.id === selected,
          draggable: false,
          connectable: false,
          deletable: false,
          ...(behind ? { selectable: false, focusable: false, className: "is-background" } : {}),
          ...(talking !== null && !behind ? { zIndex: 1 } : {}),
          ariaLabel: item.message
            ? `${who}: ${item.title}${hidden ? `, ${plural(item.childCount, "answer")}` : ""}`
            : `${KIND_LABELS[item.kind]}: ${item.title}${
                hidden ? `, ${plural(item.childCount, "child", "children")}` : ""
              }`,
          ...(size ? { measured: size } : {}),
        };
      }),
    [items, shown, positions, onBranch, selected, sizes, talking],
  );
  const edges = useMemo<Edge[]>(() => {
    const drawn: Edge[] = graph.edges.map((e) => ({
      ...e,
      type: "smoothstep",
      selectable: false,
      focusable: false,
      className: `graph-edge graph-edge--${byId.get(e.target)?.kind ?? "category"}${
        onBranch.has(e.target) ? " is-branch" : ""
      }${talking ? " is-background" : ""}`,
    }));
    if (!talkView) return drawn;
    return [
      ...drawn,
      ...talkView.edges.map((e) => ({
        ...e,
        type: "smoothstep",
        selectable: false,
        focusable: false,
        zIndex: 1,
        // From under the page (its other links leave from its right side).
        ...(e.source === talking ? { sourceHandle: "below" } : {}),
        className: `graph-edge graph-edge--message${onBranch.has(e.target) ? " is-branch" : ""}`,
      })),
    ];
  }, [graph.edges, talkView, byId, onBranch, talking]);

  // The cards the keys move through: in the discussion mode, its page and its messages.
  const reachable = useMemo(() => {
    if (!talkView || !talking) return graph.items;
    const page = byId.get(talking);
    return page ? [{ ...page, parentId: null }, ...talkView.items] : talkView.items;
  }, [graph.items, talkView, talking, byId]);

  const latest = useRef({
    positions,
    sizes,
    items: reachable,
    activeId,
    selected,
    trail,
    activity,
    talking,
  });
  latest.current = {
    positions,
    sizes,
    items: reachable,
    activeId,
    selected,
    trail,
    activity,
    talking,
  };

  // Another graph: the cards jump to their place, then the view is centered at once.
  useEffect(() => {
    snap.current = true;
    follow.current = { duration: 0, until: null };
    setMenu(false);
    setUnselected(null);
  }, [focus.id, workspace.key]);

  // Another active card: its branch remembered (the right arrow comes back to it), the view
  // centered on it, the card kept to come back to it.
  useEffect(() => {
    setTrail((prev) => recordTrail(prev, talkView ? talkView.branch : graph.branch));
    if (!follow.current?.sticky) {
      follow.current = { duration: snap.current ? 0 : MOVE_MS, until: null };
    }
    if (!talking) saveActive(workspace.key, focus.id, activeId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  // An address without its active card (the graph reached from elsewhere): the one left there.
  useEffect(() => {
    if (at || talking) return;
    const saved = loadActive(workspace.key, focus.id);
    if (saved && saved !== focus.id) {
      navigate(graphRoute({ at: saved, ...(open ? { open } : {}) }), { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at, focus.id]);

  /**
   * Makes a card the active one, its branch, siblings and children shown, centered: in the
   * address, in place of the previous one (moving through the graph adds no step to the history).
   */
  const activate = useCallback(
    (id: string) => {
      setUnselected(null);
      follow.current = { duration: MOVE_MS, until: null };
      const t = latest.current.talking;
      if (id !== latest.current.activeId)
        navigate(graphRoute({ at: id, ...(t ? { talk: t } : {}) }), { replace: true });
    },
    [graphRoute],
  );

  // Measured sizes (the layout uses them) and selection.
  const onNodesChange = useCallback(
    (changes: NodeChange<GraphCardNode>[]) => {
      setSizes((prev) => {
        let next: Map<string, Size> | null = null;
        for (const change of changes) {
          if (change.type !== "dimensions" || !change.dimensions) continue;
          const width = Math.round(change.dimensions.width);
          const height = Math.round(change.dimensions.height);
          const old = (next ?? prev).get(change.id);
          if (old && old.width === width && old.height === height) continue;
          next ??= new Map(prev);
          next.set(change.id, { width, height });
        }
        return next ?? prev;
      });
      const chosen = changes.find((c) => c.type === "select" && c.selected);
      if (chosen && chosen.type === "select") {
        activate(chosen.id);
      } else if (changes.some((c) => c.type === "select" && !c.selected)) {
        setUnselected(latest.current.activeId);
      }
    },
    [activate],
  );

  /**
   * Opens an activity over the graph: a new entry of the history (the Back button closes it), or
   * the current one replaced (`replace`: the same activity going on under another address).
   */
  const showActivity = useCallback(
    (route: Route, options: NavigateOptions = {}) => {
      setMenu(false);
      const { activeId: current, talking: t } = latest.current;
      const target = graphRoute({ at: current, ...(t ? { talk: t } : {}), open: address(route) });
      if (options.replace) navigate(target, { replace: true });
      else navigate(target, { state: oneStepMore() });
    },
    [graphRoute],
  );

  /**
   * Opens the page of a card in the window, with every action on it: a new entry of the history
   * (the Back button closes it). The card becomes the active one.
   */
  const openPage = useCallback(
    (id: string) => {
      const item = latest.current.items.find((i) => i.id === id);
      if (!item) return;
      const route = pageRoute(item);
      if (latest.current.activity && href(latest.current.activity) === href(route)) return;
      setMenu(false);
      const t = latest.current.talking;
      navigate(graphRoute({ at: id, ...(t ? { talk: t } : {}), open: address(route) }), {
        state: oneStepMore(),
      });
    },
    [graphRoute],
  );

  /**
   * Back to the graph alone: the history goes back over the windows opened from it (as many Back
   * buttons), else the address loses them (a shared link).
   */
  const closeWindows = useCallback(() => {
    const { activity: opened, activeId: current, talking: t } = latest.current;
    if (!opened) return;
    // In the discussion mode, back to it (not further).
    const base = t ? talkDepth() : 0;
    const depth = windowDepth();
    if (depth > base) history.go(-(depth - base));
    else navigate(graphRoute({ at: current, ...(t ? { talk: t } : {}) }), { replace: true });
  }, [graphRoute]);

  /**
   * Moves the graph to an element: its branch, its card active — in the graph of the whole wiki
   * when it is outside this one. False when it is not in the graph. Following a link is a step of
   * the history: the windows opened from the graph are closed (back over them), then the element
   * is shown, unless it already was.
   */
  const reveal = useCallback(
    (id: string): boolean => {
      const current = useWiki.getState().derived;
      const full = current ? graphPath(current, id) : null;
      if (!full) return false;
      setMenu(false);
      if (!full.includes(focus.id)) {
        navigate({ name: "root", at: id });
        return true;
      }
      // (A link followed leaves the discussion mode too.)
      const { activity: opened, activeId: shown, talking: t } = latest.current;
      if (t) answerControl.current?.abort();
      const depth = windowDepth();
      if ((opened || t) && depth > 0) {
        pending.current = id;
        history.go(-depth);
      } else if (opened || t || id !== shown) {
        navigate(graphRoute({ at: id }));
      }
      return true;
    },
    [focus.id, graphRoute],
  );

  // Back over the windows to follow a link: then the step to the element it leads to.
  useEffect(() => {
    const id = pending.current;
    if (id === null || open || talkParam) return;
    pending.current = null;
    if (id !== (at ?? focus.id)) navigate(graphRoute({ at: id }));
  }, [at, open, talkParam, focus.id, graphRoute]);

  // Behind the window of an activity (opened here or from a shared link), the graph shows the
  // element it is about.
  useEffect(() => {
    const current = useWiki.getState().derived;
    // (In the discussion mode, its page stays.)
    if (!activity || !current || latest.current.talking) return;
    const id =
      activity.name === "new" ? (activity.category ?? activity.parentId) : routeNodeId(activity);
    const target =
      activity.name === "discussion" && activity.path
        ? discussionGraphId(activity.path)
        : activity.name === "node" && activity.section && id
          ? sectionGraphId(id, activity.section)
          : id;
    if (!target || target === current.tree.libraryId) return;
    const full = graphPath(current, target);
    if (full?.includes(focus.id) && target !== latest.current.activeId) {
      navigate(graphRoute({ at: target, ...(open ? { open } : {}) }), { replace: true });
    }
    // Each time another activity opens (not when the graph moves under it).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activity]);

  /**
   * In-app navigations from the graph and its windows (links, the end of an activity): an
   * element is shown in the graph, an activity in a window over it; only another graph or
   * another wiki leaves it.
   */
  const host = useCallback(
    (route: Route, options: NavigateOptions): boolean => {
      switch (route.name) {
        case "root":
        case "graph":
        case "new-wiki":
        case "not-found":
          return false;
        case "node": {
          const library = useWiki.getState().derived?.tree.libraryId;
          const id = route.section ? sectionGraphId(route.id, route.section) : route.id;
          if (route.id !== library && reveal(id)) return true;
          break;
        }
      }
      showActivity(route, options);
      return true;
    },
    [reveal, showActivity],
  );
  useEffect(() => hostNavigation(host), [host]);
  // The links of the graph and of its windows (those of the side tree and of the app bar lead to
  // pages): before the app follows them (see `startRouting`).
  useEffect(() => {
    const element = screen.current;
    if (!element) return;
    const onClick = (event: MouseEvent): void => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(link instanceof HTMLAnchorElement) || link.target || link.hasAttribute("download"))
        return;
      if (link.getAttribute("href") === "#") return;
      const route = linkRoute(link.href);
      if (route && host(route, {})) event.preventDefault();
    };
    element.addEventListener("click", onClick);
    return () => element.removeEventListener("click", onClick);
  }, [host]);

  /** Centers this card on the screen, at its real size (once it is measured). */
  const centerOn = useCallback(
    (id: string, duration: number): boolean => {
      const { positions: at, sizes: measured } = latest.current;
      const p = at.get(id);
      const s = measured.get(id);
      if (!p || !s) return false;
      void setCenter(p.x + s.width / 2, p.y + s.height / 2, { zoom: 1, duration });
      return true;
    },
    [setCenter],
  );

  useEffect(() => {
    const f = follow.current;
    if (!f) return;
    if (f.until !== null && Date.now() > f.until && !f.sticky) {
      follow.current = null;
      return;
    }
    const id = f.id ?? activeId;
    if (!sizes.has(id) || !positions.has(id)) return;
    const duration = f.duration;
    f.duration = 200;
    if (!f.sticky) f.until ??= Date.now() + 1200;
    snap.current = false;
    requestAnimationFrame(() => centerOn(id, duration));
  }, [positions, sizes, activeId, centerOn]);

  /** Shows every card where it is going (not where it is while it moves). */
  const fitAll = useCallback(
    (duration: number) => {
      const { positions: at, sizes: measured, items } = latest.current;
      const boxes = items.flatMap((i) => {
        const p = at.get(i.id);
        const s = measured.get(i.id);
        return p && s ? [{ x: p.x, y: p.y, width: s.width, height: s.height }] : [];
      });
      const { width, height } = store.getState();
      if (boxes.length === 0 || !width || !height) return;
      const x = Math.min(...boxes.map((b) => b.x));
      const y = Math.min(...boxes.map((b) => b.y));
      const box = {
        x,
        y,
        width: Math.max(...boxes.map((b) => b.x + b.width)) - x,
        height: Math.max(...boxes.map((b) => b.y + b.height)) - y,
      };
      void setViewport(getViewportForBounds(box, width, height, MIN_ZOOM, 1, 0.08), {
        duration,
      });
    },
    [setViewport, store],
  );

  /**
   * Arrow keys, from the active card: left to its parent, right to its children (the child last
   * visited, else the first one), up and down to its siblings. In the discussion mode, turned a
   * quarter: up to the message answered, down to its answers (the one last visited, else the
   * newest), left and right to the other answers.
   */
  const move = useCallback(
    (key: string): boolean => {
      const {
        items: cards,
        activeId: from,
        selected: chosen,
        trail: visited,
        talking: t,
      } = latest.current;
      const current = cards.find((i) => i.id === from);
      if (!current) return false;
      const childrenOf = (id: string): GraphItem[] => cards.filter((i) => i.parentId === id);
      const [up, down, before] = t
        ? ["ArrowUp", "ArrowDown", "ArrowLeft"]
        : ["ArrowLeft", "ArrowRight", "ArrowUp"];
      let next: GraphItem | undefined;
      if (key === up) {
        next = cards.find((i) => i.id === current.parentId);
      } else if (key === down) {
        const kids = childrenOf(current.id);
        next = kids.find((k) => k.id === visited.get(current.id)) ?? (t ? kids.at(-1) : kids[0]);
      } else if (current.parentId !== null) {
        const siblings = childrenOf(current.parentId);
        next = siblings[siblings.indexOf(current) + (key === before ? -1 : 1)];
      }
      // Nowhere to go: the active card is selected (and centered) again.
      const target = next ?? (chosen !== current.id ? current : undefined);
      if (!target) return false;
      activate(target.id);
      screen.current
        ?.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(target.id)}"]`)
        ?.focus({ preventScroll: true });
      return true;
    },
    [activate],
  );

  /**
   * Eugenia answers a message of a conversation (`parent`): her answer comes in its own card under
   * it as she writes it, the view following it; then it is saved, and becomes the active message.
   */
  const answerTo = useCallback(
    async (saved: { path: string; doc: DiscussionDocument }, parent: string, nodeId: string) => {
      const current = useWiki.getState().derived;
      if (!current) return;
      answerControl.current?.abort();
      const controller = new AbortController();
      answerControl.current = controller;
      const kind = saved.doc.fields.kind ?? "discussion";
      const draft: ThreadMessage = {
        role: "eugenia",
        timestamp: new Date().toISOString(),
        content: "",
        id: "answering",
        parent,
      };
      setAnswering({ conversation: saved.path, kind, data: draft, pending: true });
      follow.current = {
        id: messageGraphId(saved.path, draft.id),
        duration: MOVE_MS,
        until: null,
        sticky: true,
      };
      try {
        const reply = await answer({
          derived: current,
          node: current.tree.nodes.get(nodeId),
          kind,
          history: branchOf(threadOf(saved.doc), parent),
          signal: controller.signal,
          onText: (text) => setAnswering((a) => a && { ...a, data: { ...a.data, content: text } }),
        });
        if (reply.text && !controller.signal.aborted) {
          const after = await saveMessages(saved, [
            newMessage("eugenia", reply.text, {
              parent,
              ...(reply.basedOn.length > 0 ? { meta: { based_on: reply.basedOn } } : {}),
            }),
          ]);
          setAnswering(null);
          activate(messageGraphId(after.path, threadOf(after.doc).at(-1)!.id));
          return;
        }
      } catch (error) {
        if (!isAbortError(error)) toast(errorMessage(error), "error");
      } finally {
        if (answerControl.current === controller) answerControl.current = null;
      }
      setAnswering(null);
      follow.current = { duration: MOVE_MS, until: null };
    },
    [activate],
  );

  /**
   * A message of the discussion mode: a new conversation about its page, or a reply under a
   * message — saved (one file), made the active message; then Eugenia answers it (with an AI).
   */
  const say = useCallback(
    (text: string, on: { node: string; conversation?: string; parent?: string }) => {
      void (async () => {
        const ws = useWiki.getState().workspace;
        if (!ws) return;
        let saved: { path: string; doc: DiscussionDocument };
        try {
          const doc = on.conversation
            ? await readDiscussion(ws, on.conversation)
            : newConversation(text, { about: on.node });
          saved = await saveMessages({ path: on.conversation ?? null, doc }, [
            newMessage("user", text, { parent: on.parent ?? null }),
          ]);
        } catch (error) {
          toast(errorMessage(error), "error");
          return;
        }
        const asked = threadOf(saved.doc).at(-1)!;
        activate(messageGraphId(saved.path, asked.id));
        if (hasAI(useSettings.getState().settings)) await answerTo(saved, asked.id, on.node);
      })();
    },
    [activate, answerTo],
  );

  /** Another answer of Eugenia to a message of the user, beside the others. */
  const answerAgain = useCallback(
    (item: GraphItem) => {
      const m = item.message;
      const t = latest.current.talking;
      const ws = useWiki.getState().workspace;
      if (!m || !t || !ws) return;
      void (async () => {
        try {
          const doc = await readDiscussion(ws, m.conversation);
          await answerTo({ path: m.conversation, doc }, m.data.id, t);
        } catch (error) {
          toast(errorMessage(error), "error");
        }
      })();
    },
    [answerTo],
  );

  /**
   * The discussion mode on a page (a step of the history: Back comes back to the graph); with
   * `text`, a new conversation about it; with `conversation`, that one gone on with, from its
   * latest message.
   */
  const talk = useCallback(
    (nodeId: string, options: { text?: string; conversation?: string } = {}) => {
      const current = useWiki.getState().derived;
      if (!current) return;
      setMenu(false);
      let target = nodeId;
      let parent: string | undefined;
      if (options.conversation) {
        const last = latestOf(current.threads.get(options.conversation) ?? []);
        if (last) {
          target = messageGraphId(options.conversation, last.id);
          parent = last.id;
        }
      }
      if (latest.current.talking === nodeId) activate(target);
      else if (!graphPath(current, nodeId)?.includes(focus.id)) {
        // Outside this graph: in the graph of the whole wiki.
        navigate({ name: "root", at: target, talk: nodeId });
      } else {
        const depth = windowDepth() + 1;
        navigate(graphRoute({ at: target, talk: nodeId }), {
          state: { ...graphHistory(), graphWindows: depth, graphTalk: depth },
        });
      }
      if (options.text) {
        say(options.text, {
          node: nodeId,
          ...(options.conversation ? { conversation: options.conversation } : {}),
          ...(parent ? { parent } : {}),
        });
      }
    },
    [activate, focus.id, graphRoute, say],
  );

  /** Back to the graph: the history goes back to where the discussion mode was entered. */
  const leaveTalk = useCallback(() => {
    const t = latest.current.talking;
    if (!t) return;
    answerControl.current?.abort();
    const base = talkDepth();
    const depth = windowDepth();
    if (base > 0 && depth >= base) history.go(-(depth - base + 1));
    else navigate(graphRoute({ at: t }), { replace: true });
  }, [graphRoute]);

  // Leaving the discussion mode (or the graph) stops Eugenia.
  useEffect(() => {
    if (!talking) answerControl.current?.abort();
  }, [talking]);
  useEffect(() => () => answerControl.current?.abort(), []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const space = event.key === " ";
      const m = event.key === "m" || event.key === "M";
      const enter = event.key === "Enter";
      // (`/` takes Shift on some keyboards.)
      const slash = event.key === "/";
      const escape = event.key === "Escape";
      const d = event.key === "d" || event.key === "D";
      if (
        (!space && !m && !enter && !slash && !escape && !d && !ARROWS.has(event.key)) ||
        event.defaultPrevented
      )
        return;
      if (event.altKey || event.ctrlKey || event.metaKey || (event.shiftKey && !slash)) return;
      // From the graph (or from nowhere): not from the side panel, a field or a dialog.
      const target = event.target instanceof Element ? event.target : null;
      if (target && target !== document.body && !screen.current?.contains(target)) return;
      if (target?.closest("input, textarea, select, [contenteditable], dialog, .nokey")) return;
      if (document.querySelector("dialog[open]")) return;
      if (m) {
        setMenu(true);
        event.preventDefault();
        return;
      }
      if (escape) {
        // The discussion mode: back to the graph.
        if (latest.current.talking) {
          leaveTalk();
          event.preventDefault();
        }
        return;
      }
      if (d) {
        // The discussion mode on the active card (its page; a discussion: its conversation).
        const { items: cards, activeId: current, talking: t } = latest.current;
        const item = cards.find((i) => i.id === current);
        const derivedNow = useWiki.getState().derived;
        if (t || !item || !derivedNow) return;
        if (item.discussion)
          talk(conversationPage(derivedNow, item.discussion), {
            conversation: item.discussion.path,
          });
        else if (item.node ?? item.source) talk((item.node ?? item.source)!.id);
        else return;
        event.preventDefault();
        return;
      }
      if (enter || slash) {
        if (enter && target?.closest("button, a[href], summary, [role='button']")) return;
        // Enter on another card selects it; on the active card (or from nowhere), the cursor goes
        // to its input — with `/`, its commands listed.
        const card = target?.closest(".react-flow__node")?.getAttribute("data-id");
        if (enter && card && card !== latest.current.activeId) return;
        if (input.current?.focus(slash ? "/" : undefined)) event.preventDefault();
        return;
      }
      if (space) {
        // On a button or a link, the space bar presses it.
        if (target?.closest("button, a[href], summary, [role='button']")) return;
        // The focused card (selected by the space bar too), else the active one.
        const card = target?.closest(".react-flow__node")?.getAttribute("data-id");
        const { items, activeId: current } = latest.current;
        openPage(card && items.some((i) => i.id === card) ? card : current);
        event.preventDefault();
        return;
      }
      if (move(event.key)) event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [move, openPage, leaveTalk, talk]);

  const mastery = useMemo(() => branchMasteryMap(tree, derived.mastery), [tree, derived.mastery]);
  const context = useMemo<GraphContextValue>(
    () => ({
      owner,
      editable,
      focusId: focus.id,
      threshold: derived.config.mastery.reminder_threshold,
      mastery,
      openPage,
      openActivity: (route: Route, handoff?: Handoff) => {
        if (handoff) handOff(route, handoff);
        showActivity(route);
      },
      input,
      talking,
      talk,
      say,
      answerAgain,
      stopAnswer: () => answerControl.current?.abort(),
      leaveTalk,
      answering: answering !== null,
    }),
    [
      owner,
      editable,
      focus.id,
      derived.config.mastery.reminder_threshold,
      mastery,
      openPage,
      showActivity,
      talking,
      talk,
      say,
      answerAgain,
      leaveTalk,
      answering,
    ],
  );

  const chain = focus.id === tree.rootId ? [] : hierarchyAncestors(tree, focus);
  const parent = chain.at(-1);
  const shownKinds = new Set(graph.items.map((i) => i.kind));

  return (
    <div className="graph-screen" ref={screen}>
      <header className="graph-screen__head">
        <div className="graph-screen__title">
          {chain.length > 0 && (
            <nav className="breadcrumb" aria-label="Breadcrumb">
              {chain.map((a, i) => (
                <span key={a.id}>
                  <a
                    href={href(
                      a.id === tree.rootId ? { name: "root" } : { name: "graph", id: a.id },
                    )}
                  >
                    {a.title}
                  </a>
                  {i < chain.length - 1 && <span aria-hidden="true"> › </span>}
                </span>
              ))}
            </nav>
          )}
          <h1>{focus.title}</h1>
        </div>
        <div className="toolbar graph-screen__tools">
          {parent && (
            <a
              className="oe-button oe-button--ghost oe-button--sm"
              href={href(
                parent.id === tree.rootId ? { name: "root" } : { name: "graph", id: parent.id },
              )}
            >
              <ArrowUpLeft aria-hidden="true" />{" "}
              <span className="graph-screen__label">Up to "{parent.title}"</span>
            </a>
          )}
          <button
            type="button"
            className="oe-button oe-button--ghost oe-button--sm"
            title="Everything else the app does (M)"
            onClick={() => setMenu(true)}
          >
            <LayoutGrid aria-hidden="true" /> <span className="graph-screen__label">Menu</span>
          </button>
        </div>
        <div className="graph-screen__meta">
          <ul className="legend graph-legend" aria-label="Kinds of elements">
            {KINDS.filter((k) => shownKinds.has(k)).map((k) => (
              <li key={k} className="legend__item">
                <span className={`graph-swatch graph-swatch--${k}`} aria-hidden="true" />
                {KIND_LABELS[k]}
              </li>
            ))}
          </ul>
          {talking ? (
            <p className="graph-hint">
              <Keyboard aria-hidden="true" /> <kbd className="kbd">↑</kbd> message answered ·{" "}
              <kbd className="kbd">↓</kbd> its answers · <kbd className="kbd">←</kbd>{" "}
              <kbd className="kbd">→</kbd> other answers · <kbd className="kbd">↵</kbd> write ·{" "}
              <kbd className="kbd">Esc</kbd> back to the graph
            </p>
          ) : (
            <p className="graph-hint">
              <Keyboard aria-hidden="true" /> <kbd className="kbd">←</kbd> parent ·{" "}
              <kbd className="kbd">→</kbd> children · <kbd className="kbd">↑</kbd>{" "}
              <kbd className="kbd">↓</kbd> siblings · <kbd className="kbd">↵</kbd> write ·{" "}
              <kbd className="kbd">/</kbd> commands · <kbd className="kbd">D</kbd> discussions ·{" "}
              <kbd className="kbd">Space</kbd> page · <kbd className="kbd">M</kbd> menu
            </p>
          )}
        </div>
      </header>
      <GraphContext.Provider value={context}>
        <div className={`graph-canvas${talking ? " is-talking" : ""}`}>
          <ReactFlow<GraphCardNode>
            nodes={nodes}
            edges={edges}
            nodeTypes={NODE_TYPES}
            onNodesChange={onNodesChange}
            onNodeDoubleClick={(_, node) => openPage(node.id)}
            nodesDraggable={false}
            nodesConnectable={false}
            edgesFocusable={false}
            elementsSelectable
            selectNodesOnDrag={false}
            zoomOnDoubleClick={false}
            deleteKeyCode={null}
            multiSelectionKeyCode={null}
            selectionKeyCode={null}
            panActivationKeyCode={null}
            onMoveStart={(event) => {
              // The user moves the view: it no longer follows the active card.
              if (event) follow.current = null;
            }}
            minZoom={MIN_ZOOM}
            maxZoom={1.6}
            ariaLabelConfig={ARIA_LABELS}
            aria-label={`Graph of ${focus.title}`}
          >
            <Background variant={BackgroundVariant.Dots} gap={24} size={1} />
            {talking && talkNode && (
              <Panel position="top-center" className="talk-banner" aria-label="Discussion mode">
                <MessagesSquare aria-hidden="true" />
                <span>
                  Discussions on <strong>{talkNode.title}</strong>
                </span>
                <button
                  type="button"
                  className="oe-button oe-button--ghost oe-button--sm"
                  onClick={leaveTalk}
                >
                  <X aria-hidden="true" /> Back to the graph <kbd className="kbd">Esc</kbd>
                </button>
              </Panel>
            )}
            <Panel position="bottom-left" className="graph-controls">
              <button
                type="button"
                className="oe-button oe-button--secondary oe-button--sm icon-only"
                aria-label="Zoom in"
                title="Zoom in"
                onClick={() => void zoomIn({ duration: 150 })}
              >
                <Plus />
              </button>
              <button
                type="button"
                className="oe-button oe-button--secondary oe-button--sm icon-only"
                aria-label="Zoom out"
                title="Zoom out"
                onClick={() => void zoomOut({ duration: 150 })}
              >
                <Minus />
              </button>
              <button
                type="button"
                className="oe-button oe-button--secondary oe-button--sm icon-only"
                aria-label="Show everything"
                title="Show everything"
                onClick={() => {
                  follow.current = null;
                  fitAll(200);
                }}
              >
                <Scan />
              </button>
              <button
                type="button"
                className="oe-button oe-button--secondary oe-button--sm icon-only"
                aria-label="Overview"
                title={overview ? "Hide the overview" : "Show the overview"}
                aria-pressed={overview}
                onClick={() => setOverview((v) => !v)}
              >
                <MapIcon />
              </button>
            </Panel>
            {overview && (
              <MiniMap<GraphCardNode>
                position="bottom-right"
                pannable
                zoomable
                ariaLabel="Overview of the graph"
                nodeColor={(n) => MINIMAP_COLORS[n.data.item.kind]}
                nodeBorderRadius={4}
              />
            )}
          </ReactFlow>
        </div>
        <Modal title="Menu" open={menu} onClose={() => setMenu(false)}>
          <WikiMenu onClose={() => setMenu(false)} />
        </Modal>
        <Modal
          title={activity ? activityTitle(activity, derived) : ""}
          open={activity !== null}
          onClose={closeWindows}
          sheet
          dismissible={activity === null || !WORK.has(activity.name)}
          closeLabel="Back to the graph"
        >
          {activity && (
            <div className="activity">
              <ErrorBoundary resetKey={href(activity)}>
                <Suspense fallback={<Loading />}>
                  <WikiRoute route={activity} />
                </Suspense>
              </ErrorBoundary>
            </div>
          )}
        </Modal>
      </GraphContext.Provider>
    </div>
  );
}

export function GraphView({ id, state }: { id?: string; state: GraphState }) {
  return (
    <ReactFlowProvider>
      <Graph focusId={id} state={state} />
    </ReactFlowProvider>
  );
}
