/**
 * Unified graph (§9.2, view 7): the whole common hierarchy — categories, knowledge items and
 * their flashcards, the sources filed in the categories and the parts of their index, the
 * discussions placed under the pages — as one tree, drawn with xyflow. Around the active card,
 * only its branch from the root, its siblings and its children are shown, and the active card is
 * brought to the center of the screen at its real size. Only the links of this tree are drawn.
 * The layout is computed, never dragged: a tree from left to right, the branch of the active card
 * on one straight line, each column stacked on its own (the siblings of the active card stay right
 * above and below it, however many children it has). The arrow keys move along the hierarchy.
 * The active card shows its content; the space bar (or a double click, or its button) opens its
 * page in a window, with every action on it, and the menu (M) gathers everything else the app
 * does. The activities (editor, quiz, discussion, extraction, library, settings…) open in that
 * window too, and a link to an element moves the graph to it: the graph alone is enough to do
 * everything. The active card and the activity open are in the address (`at`, `open`): a link to
 * them can be shared, and the Back button of the browser closes the window. Coming back to the
 * graph, the active card is the one left.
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
import { ArrowUpLeft, Keyboard, LayoutGrid, Map as MapIcon, Minus, Plus, Scan } from "lucide-react";
import {
  hierarchyAncestors,
  readSourceIndex,
  sourceIndexPages,
  type SourceIndexNode,
} from "@openeugenia/core";
import {
  GraphCard,
  GraphContext,
  KIND_LABELS,
  type GraphCardNode,
  type GraphContextValue,
} from "../components/GraphCard.tsx";
import { Loading } from "../components/common.tsx";
import { ErrorBoundary } from "../components/ErrorBoundary.tsx";
import { Modal } from "../components/Modal.tsx";
import { WikiMenu } from "../components/WikiMenu.tsx";
import {
  alignedBranch,
  discussionGraphId,
  focusGraph,
  graphPath,
  layoutTree,
  pageRoute,
  recordTrail,
  sectionGraphId,
  type GraphItem,
  type GraphKind,
  type Point,
  type Size,
} from "../lib/graph.ts";
import { plural } from "../lib/format.ts";
import { useCanEdit, useDerived, useIsOwner } from "../lib/hooks.ts";
import { branchMasteryMap } from "../lib/mastery.ts";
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
import { errorMessage, toast } from "../store/ui.ts";
import { useWiki } from "../store/wiki.ts";
import { WikiRoute } from "./WikiRoute.tsx";

const NODE_TYPES: NodeTypes = { item: GraphCard };

/** Colors of the kinds in the overview (the same as the cards). */
const MINIMAP_COLORS: Record<GraphKind, string> = {
  category: "var(--viz-series-1)",
  knowledge: "var(--viz-series-2)",
  flashcard: "var(--viz-series-3)",
  source: "var(--viz-series-4)",
  section: "color-mix(in srgb, var(--viz-series-4) 60%, var(--viz-muted))",
  discussion: "var(--viz-muted)",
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
    "Press enter to select a card, space to open its page, with all its actions. The arrow keys move through the hierarchy: left to the parent, right to the children, up and down to the siblings. M opens the menu of the wiki.",
};

const ARROWS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]);

const ORIGIN: Point = { x: 0, y: 0 };
const MIN_ZOOM = 0.1;
/** Duration of the moves of the cards when the layout changes. */
const MOVE_MS = 260;

/** Size of a card before it is measured. */
function estimate(item: GraphItem, selected: boolean): Size {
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

/**
 * Number of windows (pages, activities) opened from the graph up to this entry of the history
 * (0: none).
 */
function windowDepth(): number {
  const state: unknown = history.state;
  const depth =
    state && typeof state === "object"
      ? (state as { graphWindows?: unknown }).graphWindows
      : undefined;
  return typeof depth === "number" && depth > 0 ? depth : 0;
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
  const { at, open } = state;
  const derived = useDerived();
  const owner = useIsOwner();
  const editable = useCanEdit();
  const workspace = useWiki((s) => s.workspace)!;
  const { tree } = derived;
  const focus = tree.nodes.get(focusId ?? tree.rootId) ?? tree.nodes.get(tree.rootId)!;
  const { setCenter, setViewport, zoomIn, zoomOut } = useReactFlow();
  const store = useStoreApi();
  const screen = useRef<HTMLDivElement>(null);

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
  const follow = useRef<{ id?: string; duration: number; until: number | null } | null>(null);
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
  const { activeId } = graph;
  const selected = unselected === activeId ? null : activeId;
  const byId = useMemo(() => new Map(graph.items.map((i) => [i.id, i])), [graph.items]);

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

  const onBranch = useMemo(() => new Set(graph.branch), [graph.branch]);
  const line = useMemo(
    () => alignedBranch(graph.items, activeId, trail),
    [graph.items, activeId, trail],
  );

  const sizeOf = useCallback(
    (id: string): Size => sizes.get(id) ?? estimate(byId.get(id)!, id === selected),
    [byId, sizes, selected],
  );
  // Where the cards go, and where they are shown while they move there.
  const positions = useMemo(
    () => layoutTree(graph.items, sizeOf, { line }),
    [graph.items, sizeOf, line],
  );
  const shown = useMovingPositions(positions, snap);

  const nodes = useMemo<GraphCardNode[]>(
    () =>
      graph.items.map((item) => {
        const size = sizes.get(item.id);
        const branch = onBranch.has(item.id);
        const hidden = !branch && item.childCount > 0;
        return {
          id: item.id,
          type: "item",
          position: shown.get(item.id) ?? positions.get(item.id) ?? ORIGIN,
          data: { item, branch },
          selected: item.id === selected,
          draggable: false,
          connectable: false,
          deletable: false,
          ariaLabel: `${KIND_LABELS[item.kind]}: ${item.title}${
            hidden ? `, ${plural(item.childCount, "child", "children")}` : ""
          }`,
          ...(size ? { measured: size } : {}),
        };
      }),
    [graph.items, shown, positions, onBranch, selected, sizes],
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

  const latest = useRef({
    positions,
    sizes,
    items: graph.items,
    activeId,
    selected,
    trail,
    activity,
  });
  latest.current = {
    positions,
    sizes,
    items: graph.items,
    activeId,
    selected,
    trail,
    activity,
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
    setTrail((prev) => recordTrail(prev, graph.branch));
    follow.current = { duration: snap.current ? 0 : MOVE_MS, until: null };
    saveActive(workspace.key, focus.id, activeId);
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
      else navigate(target, { state: { graphWindows: windowDepth() + 1 } });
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
      navigate(graphRoute({ at: id, open: address(route) }), {
        state: { graphWindows: windowDepth() + 1 },
      });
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
      const full = current ? graphPath(current, id) : null;
      if (!full) return false;
      setMenu(false);
      if (!full.includes(focus.id)) {
        navigate({ name: "root", at: id });
        return true;
      }
      const { activity: opened, activeId: shown } = latest.current;
      const depth = windowDepth();
      if (opened && depth > 0) {
        pending.current = id;
        history.go(-depth);
      } else if (opened || id !== shown) {
        navigate(graphRoute({ at: id }));
      }
      return true;
    },
    [focus.id, graphRoute],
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
    if (f.until !== null && Date.now() > f.until) {
      follow.current = null;
      return;
    }
    const id = f.id ?? activeId;
    if (!sizes.has(id) || !positions.has(id)) return;
    const duration = f.duration;
    f.duration = 200;
    f.until ??= Date.now() + 1200;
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
   * visited, else the first one), up and down to its siblings.
   */
  const move = useCallback(
    (key: string): boolean => {
      const { items, activeId: from, selected: chosen, trail: visited } = latest.current;
      const current = items.find((i) => i.id === from);
      if (!current) return false;
      const childrenOf = (id: string): GraphItem[] => items.filter((i) => i.parentId === id);
      let next: GraphItem | undefined;
      if (key === "ArrowLeft") {
        next = items.find((i) => i.id === current.parentId);
      } else if (key === "ArrowRight") {
        const kids = childrenOf(current.id);
        next = kids.find((k) => k.id === visited.get(current.id)) ?? kids[0];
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

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const space = event.key === " ";
      const m = event.key === "m" || event.key === "M";
      if ((!space && !m && !ARROWS.has(event.key)) || event.defaultPrevented) return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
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
  }, [move, openPage]);

  const mastery = useMemo(() => branchMasteryMap(tree, derived.mastery), [tree, derived.mastery]);
  const context = useMemo<GraphContextValue>(
    () => ({
      owner,
      editable,
      focusId: focus.id,
      threshold: derived.config.mastery.reminder_threshold,
      mastery,
      openPage,
    }),
    [owner, editable, focus.id, derived.config.mastery.reminder_threshold, mastery, openPage],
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
          <p className="graph-hint">
            <Keyboard aria-hidden="true" /> <kbd className="kbd">←</kbd> parent ·{" "}
            <kbd className="kbd">→</kbd> children · <kbd className="kbd">↑</kbd>{" "}
            <kbd className="kbd">↓</kbd> siblings · <kbd className="kbd">Space</kbd> page ·{" "}
            <kbd className="kbd">M</kbd> menu
          </p>
        </div>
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
