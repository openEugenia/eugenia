/**
 * Unified graph (§9.2, view 0), the main interface of the app: a single graph of the whole common
 * hierarchy, from the root of the wiki, drawn with xyflow. Each card shows its sub-elements in
 * the middle — categories, knowledge items, flashcards and the answers given to them, the parts
 * of the index of a source and the knowledge they propose to add, the messages of a discussion —
 * and two folded groups, a logo and a number each: its sources above (the library, under the
 * root), its discussions below; a click, or the keys S and D, unfolds them. Around the active
 * card, only its branch from the root, its siblings and its children are shown, and the active
 * card is brought to the center of the screen at its real size. Only the links of this tree are
 * drawn. The layout is computed, never dragged: a tree from left to right, the branch of the
 * active card on one straight line, each column stacked on its own (the siblings of the active
 * card stay right above and below it, however many children it has). The arrow keys move along
 * the hierarchy.
 *
 * The active card shows what matters about it — its title, what it holds, its description, its
 * mastery — and an input to write to Eugenia about it (Enter, or `/` and its button for its
 * commands: quiz, ask, note, extract, add a file, move, delete…). A message written on a page
 * starts a conversation in its discussions, and Eugenia's answer comes in its own card under the
 * message, as she writes; a reply goes under the message it answers, so that a conversation can
 * branch. A flashcard is answered in its card, the answer judged and added under it. The space
 * bar (or a double click) opens the page of the active card in a window, and the menu (M) gathers
 * everything else the app does; the activities (editor, quiz, extraction, settings…) open in that
 * window too, and a link to an element moves the graph to it: the graph alone is enough to do
 * everything. A file dropped on the graph (a recording, a PDF, a text) joins the library. The
 * active card and the activity open are in the address (`at`, `open`): a link to them can be
 * shared, and the Back button of the browser closes the window. Coming back to the graph, the
 * active card is the one left.
 */
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  Background,
  BackgroundVariant,
  getViewportForBounds,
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
import { Keyboard, LayoutGrid, Minus, Plus, Scan } from "lucide-react";
import {
  branchOf,
  isCategory,
  placementProblem,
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
import { AnswerCard } from "../components/AnswerCard.tsx";
import { GraphCard, KIND_LABELS, type GraphCardNode } from "../components/GraphCard.tsx";
import {
  GraphContext,
  type CardInputHandle,
  type GraphContextValue,
  type Importing,
} from "../components/GraphContext.ts";
import { Loading } from "../components/common.tsx";
import { ErrorBoundary } from "../components/ErrorBoundary.tsx";
import { MessageCard } from "../components/MessageCard.tsx";
import { Modal } from "../components/Modal.tsx";
import { DeleteDialog, moveWithConfirmation } from "../components/NodeActions.tsx";
import { NodePicker } from "../components/NodePicker.tsx";
import { fileSource } from "../components/SourcePanels.tsx";
import { WikiMenu } from "../components/WikiMenu.tsx";
import { answer, newConversation, saveMessages } from "../lib/conversation.ts";
import {
  discussionGraphId,
  focusGraph,
  graphPath,
  layoutTree,
  messageGraphId,
  pageRoute,
  recordTrail,
  sectionGraphId,
  type GraphItem,
  type GraphMessage,
  type GroupKind,
  type Point,
  type Size,
} from "../lib/graph.ts";
import { plural } from "../lib/format.ts";
import { handOff, type Handoff } from "../lib/handoff.ts";
import { useCanEdit, useDerived, useIsOwner } from "../lib/hooks.ts";
import { IMPORT_ACCEPT, importKind, importSourceFile } from "../lib/importing.ts";
import { branchMasteryMap, withSourceMastery } from "../lib/mastery.ts";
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

const NODE_TYPES: NodeTypes = { item: GraphCard, message: MessageCard, answer: AnswerCard };

const ARIA_LABELS: Partial<AriaLabelConfig> = {
  "node.a11yDescription.default":
    "Press enter to select a card; on the active card, enter writes to Eugenia about it (slash lists its commands: quiz, ask, note, extract, add a file, move, delete…), escape comes back to the graph. Space opens its page. The arrow keys move through the hierarchy: left to the parent, right to the children, up and down to the siblings. S unfolds the sources of the active card, D its discussions. M opens the menu of the wiki.",
};

const ARROWS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]);

const ORIGIN: Point = { x: 0, y: 0 };
const MIN_ZOOM = 0.1;
/** Duration of the moves of the cards when the layout changes. */
const MOVE_MS = 260;

/** Size of a card before it is measured. */
function estimate(item: GraphItem, selected: boolean): Size {
  if (item.kind === "message") return { width: 320, height: selected ? 240 : 110 };
  if (selected) return { width: 352, height: 280 };
  if (item.kind === "group") return { width: 176, height: 56 };
  const small = ["flashcard", "answer", "proposed-card"].includes(item.kind);
  return { width: small ? 208 : 240, height: 92 };
}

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

/**
 * Number of windows (pages, activities) opened from the graph alone up to this entry of the
 * history (0: none), kept in the entry itself.
 */
function windowDepth(): number {
  const state: unknown = history.state;
  if (!state || typeof state !== "object") return 0;
  const { graphWindows } = state as Record<string, unknown>;
  return typeof graphWindows === "number" && graphWindows > 0 ? graphWindows : 0;
}

/** The state of the history for one more window from this one. */
function oneStepMore(): { graphWindows: number } {
  return { graphWindows: windowDepth() + 1 };
}

/** The state of the graph in its address, without empty values. */
function clean(state: GraphState): GraphState {
  return {
    ...(state.at ? { at: state.at } : {}),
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

function Graph({ state }: { state: GraphState }) {
  const { at, open } = state;
  const derived = useDerived();
  const owner = useIsOwner();
  const editable = useCanEdit();
  const workspace = useWiki((s) => s.workspace)!;
  const { tree } = derived;
  // A single graph, from the root of the wiki.
  const focus = tree.nodes.get(tree.rootId)!;
  // Eugenia's answer being written, under the message it answers.
  const [answering, setAnswering] = useState<GraphMessage | null>(null);
  const answerControl = useRef<AbortController | null>(null);
  const { setCenter, setViewport, zoomIn, zoomOut } = useReactFlow();
  const store = useStoreApi();
  const screen = useRef<HTMLDivElement>(null);
  // The input of the active card (Enter, `/`).
  const input = useRef<CardInputHandle | null>(null);
  // The quick search of the library: the sources shown under it.
  const [libraryQuery, setLibraryQuery] = useState("");
  // A file being added to the library, and the category it is filed in.
  const [importing, setImporting] = useState<Importing | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const importCategory = useRef<string | undefined>(undefined);

  // The active card is in the address (`at`); left out, the one left last time, else the root.
  // While the history goes back over windows to follow a link, the card it leads to.
  const pending = useRef<string | null>(null);
  const wanted = pending.current ?? at ?? loadActive(workspace.key, focus.id);
  // The active card is selected, unless the user unselected it (a click on the background).
  const [unselected, setUnselected] = useState<string | null>(null);
  // Child last visited from each card (parent → child): the right arrow goes back to it.
  const [trail, setTrail] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [sizes, setSizes] = useState<Map<string, Size>>(new Map());
  const [indexes, setIndexes] = useState<Map<string, LoadedIndex>>(new Map());
  // Menu of the wiki (M).
  const [menu, setMenu] = useState(false);
  // A page being moved (its destination chosen) or deleted (confirmed).
  const [moving, setMoving] = useState<string | null>(null);
  // (With the card to come back to once it is deleted: the parent of its card.)
  const [deleting, setDeleting] = useState<{ id: string; parent: string | null } | null>(null);
  // The address of the graph in a given state.
  const graphRoute = useCallback(
    (next: GraphState): Route => ({ name: "root", ...clean(next) }),
    [],
  );
  // Activity open in a window over the graph (page, editor, quiz, discussion…): in the address.
  const activity = useMemo(
    () => graphActivity(graphRoute(open ? { open } : {})),
    [graphRoute, open],
  );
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

  // The branch of the active card, from the root.
  const path = useMemo(
    () => (wanted ? graphPath(derived, wanted, answering) : null) ?? [focus.id],
    [derived, wanted, focus.id, answering],
  );
  const graph = useMemo(
    () => focusGraph(derived, path, indexMap, { pending: answering, libraryQuery, trail }),
    [derived, path, indexMap, answering, libraryQuery, trail],
  );
  const { items, activeId } = graph;
  const selected = unselected === activeId ? null : activeId;
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);

  // The index of a source is read once, when the source (or a part of it) is active.
  useEffect(() => {
    for (const item of items) {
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
  }, [items, indexMap, workspace]);

  // The branch of the active card.
  const onBranch = useMemo(() => new Set(graph.branch), [graph.branch]);

  const sizeOf = useCallback(
    (id: string): Size => sizes.get(id) ?? estimate(byId.get(id)!, id === selected),
    [byId, sizes, selected],
  );
  // Where the cards go, and where they are shown while they move there.
  const positions = useMemo(
    () => layoutTree(items, sizeOf, { line: graph.line }),
    [items, sizeOf, graph.line],
  );
  const shown = useMovingPositions(positions, snap);

  const nodes = useMemo<GraphCardNode[]>(
    () =>
      items.map((item) => {
        const size = sizes.get(item.id);
        const branch = onBranch.has(item.id);
        const hidden = !branch && item.childCount > 0;
        const who = item.message?.data.role === "eugenia" ? "Eugenia" : "You";
        return {
          id: item.id,
          type: item.kind === "message" ? "message" : item.kind === "answer" ? "answer" : "item",
          position: shown.get(item.id) ?? positions.get(item.id) ?? ORIGIN,
          data: { item, branch },
          selected: item.id === selected,
          draggable: false,
          connectable: false,
          deletable: false,
          ariaLabel: item.message
            ? `${who}: ${item.title}${hidden ? `, ${plural(item.childCount, "answer")}` : ""}`
            : `${KIND_LABELS[item.kind]}: ${item.title}${
                hidden ? `, ${plural(item.childCount, "child", "children")}` : ""
              }`,
          ...(size ? { measured: size } : {}),
        };
      }),
    [items, shown, positions, onBranch, selected, sizes],
  );
  const edges = useMemo<Edge[]>(
    () =>
      graph.edges.map((e) => ({
        ...e,
        type: "smoothstep",
        selectable: false,
        focusable: false,
        className: `graph-edge graph-edge--${byId.get(e.target)?.kind ?? "category"}${
          onBranch.has(e.target) ? " is-branch" : ""
        }`,
      })),
    [graph.edges, byId, onBranch],
  );

  const latest = useRef({ positions, sizes, items, activeId, selected, trail, activity });
  latest.current = { positions, sizes, items, activeId, selected, trail, activity };

  // Another graph: the cards jump to their place, then the view is centered at once.
  useEffect(() => {
    snap.current = true;
    follow.current = { duration: 0, until: null };
    setMenu(false);
    setUnselected(null);
    setLibraryQuery("");
  }, [focus.id, workspace.key]);

  // Another active card: its branch remembered (the right arrow comes back to it), the view
  // centered on it, the card kept to come back to it.
  useEffect(() => {
    setTrail((prev) => recordTrail(prev, graph.branch));
    if (!follow.current?.sticky) {
      follow.current = { duration: snap.current ? 0 : MOVE_MS, until: null };
    }
    // (Eugenia's answer being written is not kept: it has no place once saved.)
    if (!byId.get(activeId)?.message?.pending) saveActive(workspace.key, focus.id, activeId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  // An address without its active card (the graph reached from elsewhere): the one left there.
  useEffect(() => {
    if (at) return;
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
      if (id !== latest.current.activeId) navigate(graphRoute({ at: id }), { replace: true });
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
      const target = graphRoute({ at: latest.current.activeId, open: address(route) });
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
      navigate(graphRoute({ at: id, open: address(route) }), { state: oneStepMore() });
    },
    [graphRoute],
  );

  /**
   * Back to the graph alone: the history goes back over the windows opened from it (as many Back
   * buttons), else the address loses them (a shared link).
   */
  const closeWindows = useCallback(() => {
    const { activity: opened, activeId: current } = latest.current;
    if (!opened) return;
    const depth = windowDepth();
    if (depth > 0) history.go(-depth);
    else navigate(graphRoute({ at: current }), { replace: true });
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
      if (!current || !graphPath(current, id)) return false;
      setMenu(false);
      const { activity: opened, activeId: shownId } = latest.current;
      const depth = windowDepth();
      if (opened && depth > 0) {
        pending.current = id;
        history.go(-depth);
      } else if (opened || id !== shownId) {
        navigate(graphRoute({ at: id }));
      }
      return true;
    },
    [graphRoute],
  );

  // Back over the windows to follow a link: then the step to the element it leads to.
  useEffect(() => {
    const id = pending.current;
    if (id === null || open) return;
    pending.current = null;
    if (id !== (at ?? focus.id)) navigate(graphRoute({ at: id }));
  }, [at, open, focus.id, graphRoute]);

  // Behind the window of an activity (opened here or from a shared link), the graph shows the
  // element it is about.
  useEffect(() => {
    const current = useWiki.getState().derived;
    if (!activity || !current) return;
    const id =
      activity.name === "new" ? (activity.category ?? activity.parentId) : routeNodeId(activity);
    const target =
      activity.name === "discussion" && activity.path
        ? discussionGraphId(activity.path)
        : activity.name === "node" && activity.section && id
          ? sectionGraphId(id, activity.section)
          : activity.name === "library"
            ? current.tree.libraryId
            : id;
    if (!target) return;
    // (A message of the conversation shown stays active.)
    const shownItem = latest.current.items.find((i) => i.id === latest.current.activeId);
    if (shownItem?.message && discussionGraphId(shownItem.message.conversation) === target) return;
    if (graphPath(current, target) && target !== latest.current.activeId) {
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
      const { positions: placed, sizes: measured } = latest.current;
      const p = placed.get(id);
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
      const { positions: placed, sizes: measured, items: cards } = latest.current;
      const boxes = cards.flatMap((i) => {
        const p = placed.get(i.id);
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
   * visited, else the first of its sub-elements — in a conversation, the newest answer), up and
   * down to its siblings.
   */
  const move = useCallback(
    (key: string): boolean => {
      const { items: cards, activeId: from, selected: chosen, trail: visited } = latest.current;
      const current = cards.find((i) => i.id === from);
      if (!current) return false;
      const childrenOf = (id: string): GraphItem[] => cards.filter((i) => i.parentId === id);
      let next: GraphItem | undefined;
      if (key === "ArrowLeft") {
        next = cards.find((i) => i.id === current.parentId);
      } else if (key === "ArrowRight") {
        const kids = childrenOf(current.id);
        const talk = current.kind === "discussion" || current.kind === "message";
        // The child last visited, else the newest answer of a conversation, else the first of the
        // sub-elements in the middle (the sources and the discussions are unfolded by S and D).
        const middle = kids.filter((k) => k.kind !== "group" && k.kind !== "library");
        next =
          kids.find((k) => k.id === visited.get(current.id)) ??
          (talk ? kids.at(-1) : (middle[0] ?? kids[0]));
      } else if (current.parentId !== null) {
        const siblings = childrenOf(current.parentId);
        next = siblings[siblings.indexOf(current) + (key === "ArrowUp" ? -1 : 1)];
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
   * it as she writes it, the view following it; then it is saved, and becomes the active card.
   */
  const answerTo = useCallback(
    async (
      saved: { path: string; doc: DiscussionDocument },
      parent: string,
      nodeId: string | undefined,
    ) => {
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
      const draftId = messageGraphId(saved.path, draft.id);
      setAnswering({ conversation: saved.path, kind, data: draft, pending: true });
      activate(draftId);
      follow.current = { id: draftId, duration: MOVE_MS, until: null, sticky: true };
      try {
        const reply = await answer({
          derived: current,
          node: nodeId ? current.tree.nodes.get(nodeId) : undefined,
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
      activate(messageGraphId(saved.path, parent));
    },
    [activate],
  );

  /**
   * A message: a new conversation about a page (`node`), under it; or a message in a
   * conversation, under `parent` (none: its latest message). Saved (one file), made the active
   * card; then Eugenia answers it, under it (with an AI).
   */
  const say = useCallback(
    (text: string, on: { node?: string; conversation?: string; parent?: string }) => {
      void (async () => {
        const ws = useWiki.getState().workspace;
        const current = useWiki.getState().derived;
        if (!ws || !current) return;
        let saved: { path: string; doc: DiscussionDocument };
        try {
          const doc = on.conversation
            ? await readDiscussion(ws, on.conversation)
            : newConversation(text, on.node ? { about: on.node } : {});
          const parent = on.conversation
            ? (on.parent ?? latestOf(threadOf(doc))?.id ?? null)
            : null;
          saved = await saveMessages({ path: on.conversation ?? null, doc }, [
            newMessage("user", text, { parent }),
          ]);
        } catch (error) {
          toast(errorMessage(error), "error");
          return;
        }
        const asked = threadOf(saved.doc).at(-1)!;
        activate(messageGraphId(saved.path, asked.id));
        const about = saved.doc.fields.about ?? saved.doc.fields.scope_node ?? on.node;
        if (hasAI(useSettings.getState().settings)) await answerTo(saved, asked.id, about);
      })();
    },
    [activate, answerTo],
  );

  /** Another answer of Eugenia to a message of the user, beside the others. */
  const answerAgain = useCallback(
    (item: GraphItem) => {
      const m = item.message;
      const ws = useWiki.getState().workspace;
      if (!m || !ws) return;
      void (async () => {
        try {
          const doc = await readDiscussion(ws, m.conversation);
          await answerTo(
            { path: m.conversation, doc },
            m.data.id,
            doc.fields.about ?? doc.fields.scope_node,
          );
        } catch (error) {
          toast(errorMessage(error), "error");
        }
      })();
    },
    [answerTo],
  );

  // Leaving the graph stops Eugenia.
  useEffect(() => () => answerControl.current?.abort(), []);

  /** Adds a file to the library: a source, saved, then indexed; its card becomes active. */
  const addFile = useCallback(
    (file: File, category: string | undefined) => {
      if (!importKind(file)) {
        toast(`"${file.name}": only recordings, PDFs and texts can be added.`, "error");
        return;
      }
      setImporting({ name: file.name, step: "reading" });
      importSourceFile(file, {
        ...(category ? { category } : {}),
        onStep: (step, detail) =>
          setImporting({ name: file.name, step, ...(detail ? { detail } : {}) }),
      })
        .then((id) => {
          const title = useWiki.getState().derived?.tree.nodes.get(id)?.title ?? file.name;
          toast(`"${title}" is in your library.`, "success");
          reveal(id);
        })
        .catch((error: unknown) => toast(errorMessage(error), "error"))
        .finally(() => setImporting(null));
    },
    [reveal],
  );
  const importFile = useCallback((category?: string) => {
    importCategory.current = category;
    fileInput.current?.click();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const space = event.key === " ";
      const m = event.key === "m" || event.key === "M";
      const enter = event.key === "Enter";
      // (`/` takes Shift on some keyboards.)
      const slash = event.key === "/";
      const group: GroupKind | null =
        event.key === "s" || event.key === "S"
          ? "sources"
          : event.key === "d" || event.key === "D"
            ? "discussions"
            : null;
      if (
        (!space && !m && !enter && !slash && !group && !ARROWS.has(event.key)) ||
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
      if (group) {
        // The sources (the library, under the root) or the discussions of the active card,
        // unfolded.
        const { items: cards, activeId: current } = latest.current;
        const target = cards.find(
          (i) =>
            i.parentId === current &&
            (i.group?.kind === group || (group === "sources" && i.kind === "library")),
        );
        if (target) {
          activate(target.id);
          event.preventDefault();
        }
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
        const { items: cards, activeId: current } = latest.current;
        openPage(card && cards.some((i) => i.id === card) ? card : current);
        event.preventDefault();
        return;
      }
      if (move(event.key)) event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [move, openPage, activate]);

  const mastery = useMemo(
    () => withSourceMastery(branchMasteryMap(tree, derived.mastery), derived, derived.mastery),
    [tree, derived, derived.mastery],
  );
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
      reveal,
      input,
      discuss: (nodeId, text) => say(text, { node: nodeId }),
      reply: (conversation, text, parent) =>
        say(text, { conversation, ...(parent ? { parent } : {}) }),
      answerAgain,
      stopAnswer: () => answerControl.current?.abort(),
      answering: answering !== null,
      libraryQuery,
      setLibraryQuery,
      move: setMoving,
      remove: (id: string) => {
        const { items: cards, activeId: current } = latest.current;
        const card = cards.find((i) => i.id === current);
        setDeleting({ id, parent: card?.ref === id ? card.parentId : null });
      },
      importFile,
      importing,
    }),
    [
      owner,
      editable,
      focus.id,
      derived.config.mastery.reminder_threshold,
      mastery,
      openPage,
      showActivity,
      reveal,
      say,
      answerAgain,
      answering,
      libraryQuery,
      importFile,
      importing,
    ],
  );

  const movingNode = moving ? tree.nodes.get(moving) : undefined;
  const deletingNode = deleting ? tree.nodes.get(deleting.id) : undefined;
  /** The category a file dropped on the graph is filed in: the active one, if it is one. */
  const dropCategory = (): string | undefined => {
    const node = byId.get(activeId)?.node;
    return node && isCategory(node) && node.id !== tree.rootId ? node.id : undefined;
  };

  return (
    <div
      className="graph-screen"
      ref={screen}
      onDragOver={(e) => {
        if (editable && e.dataTransfer.types.includes("Files")) e.preventDefault();
      }}
      onDrop={(e) => {
        const file = e.dataTransfer.files[0];
        if (!editable || !file) return;
        e.preventDefault();
        addFile(file, dropCategory());
      }}
    >
      <header className="graph-screen__head">
        <div className="graph-screen__title">
          <h1>{focus.title}</h1>
        </div>
        <div className="toolbar graph-screen__tools">
          <button
            type="button"
            className="oe-button oe-button--ghost oe-button--sm"
            title="Everything else the app does (M)"
            onClick={() => setMenu(true)}
          >
            <LayoutGrid aria-hidden="true" /> <span className="graph-screen__label">Menu</span>
          </button>
        </div>
        <p className="graph-hint">
          <Keyboard aria-hidden="true" /> <kbd className="kbd">←</kbd> parent ·{" "}
          <kbd className="kbd">→</kbd> children · <kbd className="kbd">↑</kbd>{" "}
          <kbd className="kbd">↓</kbd> siblings · <kbd className="kbd">S</kbd> sources ·{" "}
          <kbd className="kbd">D</kbd> discussions · <kbd className="kbd">↵</kbd> write ·{" "}
          <kbd className="kbd">/</kbd> commands · <kbd className="kbd">Space</kbd> page ·{" "}
          <kbd className="kbd">M</kbd> menu
        </p>
      </header>
      <GraphContext.Provider value={context}>
        <div className="graph-canvas">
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
            </Panel>
          </ReactFlow>
        </div>
        <input
          ref={fileInput}
          type="file"
          hidden
          accept={IMPORT_ACCEPT}
          aria-label="A file to add to the library"
          data-testid="library-file"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) addFile(file, importCategory.current);
          }}
        />
        <Modal title="Menu" open={menu} onClose={() => setMenu(false)}>
          <WikiMenu onClose={() => setMenu(false)} />
        </Modal>
        {movingNode && (
          <NodePicker
            open
            title={
              movingNode.type === "source"
                ? `File "${movingNode.title}" in…`
                : `Move "${movingNode.title}" under…`
            }
            tree={tree}
            filter={(n) =>
              movingNode.type === "source"
                ? isCategory(n) && n.id !== (movingNode.filedIn ?? tree.rootId)
                : n.id !== movingNode.id &&
                  !n.path.startsWith(`${movingNode.path}/`) &&
                  n.id !== movingNode.parentId &&
                  placementProblem(tree, movingNode, n.id) === null
            }
            onClose={() => setMoving(null)}
            onSelect={(target) => {
              setMoving(null);
              const done =
                movingNode.type === "source"
                  ? fileSource(movingNode, target)
                  : moveWithConfirmation(movingNode.id, target.id);
              done.catch((error: unknown) => toast(errorMessage(error), "error"));
            }}
          />
        )}
        {deletingNode && (
          <DeleteDialog
            node={deletingNode}
            open
            stay
            onClose={() => setDeleting(null)}
            onDeleted={() => {
              if (deleting?.parent) activate(deleting.parent);
            }}
          />
        )}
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

export function GraphView({ state }: { state: GraphState }) {
  return (
    <ReactFlowProvider>
      <Graph state={state} />
    </ReactFlowProvider>
  );
}
