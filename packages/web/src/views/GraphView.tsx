/**
 * Unified graph (§9.2, view 7): the whole common hierarchy — categories, knowledge items and
 * their flashcards, the sources filed in the categories and the parts of their index, the
 * discussions placed under the pages — as one tree, drawn with xyflow. Around the active card,
 * only its branch from the root, its siblings and its children are shown, and the active card is
 * brought to the center of the screen at its real size. Only the links of this tree are drawn.
 * The layout is computed, never dragged: a tree from left to right, or concentric circles around
 * the root (one circle per depth); in both, the branch of the active card lies on one straight
 * line. The arrow keys move along the hierarchy. The active card shows its content; the space bar
 * (or a double click, or its button) opens it in a window with every action on it, and the menu
 * (M) gathers everything else the app does: the graph alone is enough to reach all of it. Coming
 * back to the graph, the active card is the one left.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  Background,
  BackgroundVariant,
  BaseEdge,
  getViewportForBounds,
  MiniMap,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useInternalNode,
  useReactFlow,
  useStoreApi,
  ViewportPortal,
  type AriaLabelConfig,
  type Edge,
  type EdgeProps,
  type EdgeTypes,
  type InternalNode,
  type NodeChange,
  type NodeTypes,
} from "@xyflow/react";
import "@xyflow/react/dist/base.css";
import {
  ArrowUpLeft,
  Keyboard,
  LayoutGrid,
  Map as MapIcon,
  Minus,
  Network,
  Orbit,
  Plus,
  Scan,
  type LucideIcon,
} from "lucide-react";
import {
  hierarchyAncestors,
  isCategory,
  placementProblem,
  readSourceIndex,
  sourceIndexPages,
  type SourceIndexNode,
} from "@openeugenia/core";
import {
  GraphCard,
  GraphContext,
  GraphDetails,
  KIND_LABELS,
  type GraphCardNode,
  type GraphContextValue,
  type GraphDialog,
} from "../components/GraphCard.tsx";
import {
  DeleteDialog,
  moveWithConfirmation,
  VisibilityDialog,
} from "../components/NodeActions.tsx";
import { Modal } from "../components/Modal.tsx";
import { WikiMenu } from "../components/WikiMenu.tsx";
import { NodePicker } from "../components/NodePicker.tsx";
import { fileSource } from "../components/SourcePanels.tsx";
import {
  alignedBranch,
  branchTo,
  focusGraph,
  layoutRadial,
  layoutTree,
  recordTrail,
  type GraphItem,
  type GraphKind,
  type Point,
  type RadialLayout,
  type Size,
} from "../lib/graph.ts";
import { plural } from "../lib/format.ts";
import { useCanEdit, useDerived, useIsOwner } from "../lib/hooks.ts";
import { branchMasteryMap } from "../lib/mastery.ts";
import { href } from "../lib/router.ts";
import { errorMessage, toast } from "../store/ui.ts";
import { useWiki } from "../store/wiki.ts";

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
    "Press enter to select a card, space to open it with all its actions. The arrow keys move through the hierarchy: left to the parent, right to the children, up and down to the siblings. M opens the menu of the wiki.",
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

type GraphLayout = "tree" | "radial";

const LAYOUTS: { id: GraphLayout; label: string; title: string; icon: LucideIcon }[] = [
  { id: "tree", label: "Tree", title: "Tree, from left to right", icon: Network },
  {
    id: "radial",
    label: "Concentric",
    title: "Concentric circles around the root, one per level",
    icon: Orbit,
  },
];

const OVERVIEW_KEY = "eugenia:graph-overview";
const LAYOUT_KEY = "eugenia:graph-layout";

/** Where the active card of a graph is kept, to come back to it. */
function activeKey(workspace: string, focusId: string): string {
  return `eugenia:graph-active:${workspace}:${focusId}`;
}

/** The branch of the active card left in this graph (root first), else the root alone. */
function loadPath(workspace: string, focusId: string): string[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(activeKey(workspace, focusId)) ?? "[]");
    if (
      Array.isArray(list) &&
      list[0] === focusId &&
      list.every((v): v is string => typeof v === "string")
    ) {
      return list;
    }
  } catch {
    // storage unavailable or unreadable
  }
  return [focusId];
}

function loadOverview(): boolean {
  try {
    return localStorage.getItem(OVERVIEW_KEY) === "shown";
  } catch {
    return false;
  }
}

function loadLayout(): GraphLayout {
  try {
    return localStorage.getItem(LAYOUT_KEY) === "radial" ? "radial" : "tree";
  } catch {
    return "tree";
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

function middle(node: InternalNode): Point {
  return {
    x: node.internals.positionAbsolute.x + (node.measured.width ?? 0) / 2,
    y: node.internals.positionAbsolute.y + (node.measured.height ?? 0) / 2,
  };
}

/** Concentric layout: a straight link between the centers of two cards, drawn under them. */
function CenterEdge({ id, source, target }: EdgeProps) {
  const from = useInternalNode(source);
  const to = useInternalNode(target);
  if (!from || !to) return null;
  const a = middle(from);
  const b = middle(to);
  return <BaseEdge id={id} path={`M ${a.x},${a.y} L ${b.x},${b.y}`} interactionWidth={0} />;
}

const EDGE_TYPES: EdgeTypes = { center: CenterEdge };

/** Concentric layout: the circle of each level, under the cards. */
function Rings({ radii, center }: { radii: readonly number[]; center: Point }) {
  const outer = Math.max(0, ...radii);
  if (outer === 0) return null;
  return (
    <svg
      className="graph-rings"
      aria-hidden="true"
      width={outer * 2}
      height={outer * 2}
      style={{ left: center.x - outer, top: center.y - outer }}
    >
      {radii.map((r, depth) => r > 0 && <circle key={depth} cx={outer} cy={outer} r={r} />)}
    </svg>
  );
}

function Graph({ focusId }: { focusId: string | undefined }) {
  const derived = useDerived();
  const owner = useIsOwner();
  const editable = useCanEdit();
  const workspace = useWiki((s) => s.workspace)!;
  const { tree } = derived;
  const focus = tree.nodes.get(focusId ?? tree.rootId) ?? tree.nodes.get(tree.rootId)!;
  const { setCenter, setViewport, zoomIn, zoomOut } = useReactFlow();
  const store = useStoreApi();
  const screen = useRef<HTMLDivElement>(null);

  // The branch of the active card from the root (the active card last): what is shown.
  const [path, setPath] = useState<readonly string[]>(() => loadPath(workspace.key, focus.id));
  const [selected, setSelected] = useState<string | null>(() => path.at(-1) ?? focus.id);
  // Child last visited from each card (parent → child): the right arrow goes back to it.
  const [trail, setTrail] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [layout, setLayout] = useState<GraphLayout>(loadLayout);
  const [sizes, setSizes] = useState<Map<string, Size>>(new Map());
  const [indexes, setIndexes] = useState<Map<string, LoadedIndex>>(new Map());
  const [dialog, setDialog] = useState<GraphDialog | null>(null);
  // Card opened in a window with its actions (space bar), menu of the wiki (M).
  const [details, setDetails] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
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
  useEffect(() => {
    try {
      localStorage.setItem(LAYOUT_KEY, layout);
    } catch {
      // storage unavailable
    }
  }, [layout]);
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

  const graph = useMemo(
    () => focusGraph(derived, focus.id, path, indexMap),
    [derived, focus.id, path, indexMap],
  );
  const { activeId } = graph;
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
  const laid = useMemo<RadialLayout>(
    () =>
      layout === "radial"
        ? layoutRadial(graph.items, sizeOf, { line })
        : { positions: layoutTree(graph.items, sizeOf, { line }), radii: [] },
    [layout, graph.items, sizeOf, line],
  );
  // Where the cards go, and where they are shown while they move there.
  const positions = laid.positions;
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
        type: layout === "radial" ? "center" : "smoothstep",
        selectable: false,
        focusable: false,
        className: `graph-edge graph-edge--${byId.get(e.target)?.kind ?? "category"}${
          onBranch.has(e.target) ? " is-branch" : ""
        }`,
      })),
    [graph.edges, byId, layout, onBranch],
  );

  const latest = useRef({ positions, sizes, items: graph.items, activeId, selected, trail });
  latest.current = { positions, sizes, items: graph.items, activeId, selected, trail };

  /** Makes a card the active one: selected, its branch, siblings and children shown, centered. */
  const activate = useCallback((id: string) => {
    const branch = branchTo(latest.current.items, id);
    if (branch.length === 0) return;
    setPath(branch);
    setSelected(id);
    setTrail((prev) => recordTrail(prev, branch));
    follow.current = { id, duration: MOVE_MS, until: null };
  }, []);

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
        setSelected(null);
      }
    },
    [activate],
  );

  // Another graph: its active card left last time (the root at first).
  useEffect(() => {
    const saved = loadPath(workspace.key, focus.id);
    snap.current = true;
    follow.current = { duration: 0, until: null };
    setPath(saved);
    setSelected(saved.at(-1) ?? focus.id);
    setDetails(null);
    setMenu(false);
  }, [focus.id, workspace.key]);
  useEffect(() => {
    if (path[0] !== focus.id) return;
    try {
      localStorage.setItem(activeKey(workspace.key, focus.id), JSON.stringify(path));
    } catch {
      // storage unavailable
    }
  }, [path, focus.id, workspace.key]);

  // A card gone (moved, deleted) closes its window.
  useEffect(() => {
    if (details !== null && !byId.has(details)) setDetails(null);
  }, [details, byId]);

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
  const navigate = useCallback(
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
        setDetails(card && items.some((i) => i.id === card) ? card : current);
        event.preventDefault();
        return;
      }
      if (navigate(event.key)) event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [navigate]);

  const changeLayout = (next: GraphLayout): void => {
    if (next === layout) return;
    setLayout(next);
    follow.current = { id: activeId, duration: MOVE_MS, until: null };
  };

  const mastery = useMemo(() => branchMasteryMap(tree, derived.mastery), [tree, derived.mastery]);
  const context = useMemo<GraphContextValue>(
    () => ({
      owner,
      editable,
      focusId: focus.id,
      threshold: derived.config.mastery.reminder_threshold,
      mastery,
      openDialog: (next) => {
        setDetails(null);
        setDialog(next);
      },
      openDetails: setDetails,
    }),
    [owner, editable, focus.id, derived.config.mastery.reminder_threshold, mastery],
  );

  const chain = focus.id === tree.rootId ? [] : hierarchyAncestors(tree, focus);
  const parent = chain.at(-1);
  const shownKinds = new Set(graph.items.map((i) => i.kind));
  const detailsItem = details === null ? undefined : byId.get(details);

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
          <div className="graph-layouts" role="group" aria-label="Layout">
            {LAYOUTS.map(({ id, label, title, icon: Icon }) => (
              <button
                key={id}
                type="button"
                className="oe-button oe-button--ghost oe-button--sm"
                aria-pressed={layout === id}
                title={title}
                onClick={() => changeLayout(id)}
              >
                <Icon aria-hidden="true" /> <span className="graph-screen__label">{label}</span>
              </button>
            ))}
          </div>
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
            <kbd className="kbd">↓</kbd> siblings · <kbd className="kbd">Space</kbd> actions ·{" "}
            <kbd className="kbd">M</kbd> menu
          </p>
        </div>
      </header>
      <GraphContext.Provider value={context}>
        <div className={`graph-canvas graph-canvas--${layout}`}>
          <ReactFlow<GraphCardNode>
            nodes={nodes}
            edges={edges}
            nodeTypes={NODE_TYPES}
            edgeTypes={EDGE_TYPES}
            onNodesChange={onNodesChange}
            onNodeDoubleClick={(_, node) => setDetails(node.id)}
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
            {layout === "radial" && (
              <ViewportPortal>
                <Rings radii={laid.radii} center={ORIGIN} />
              </ViewportPortal>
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
        <Modal
          title={detailsItem?.title ?? ""}
          open={detailsItem !== undefined}
          onClose={() => setDetails(null)}
        >
          {detailsItem && <GraphDetails item={detailsItem} />}
        </Modal>
        <Modal title="Menu" open={menu} onClose={() => setMenu(false)}>
          <WikiMenu onClose={() => setMenu(false)} />
        </Modal>
      </GraphContext.Provider>

      {dialog?.kind === "visibility" && (
        <VisibilityDialog node={dialog.node} open onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === "delete" && (
        <DeleteDialog node={dialog.node} open stay onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === "move" && (
        <NodePicker
          open
          title={`Move "${dialog.node.title}" under…`}
          tree={tree}
          filter={(n) =>
            n.id !== dialog.node.id &&
            !n.path.startsWith(`${dialog.node.path}/`) &&
            n.id !== dialog.node.parentId &&
            placementProblem(tree, dialog.node, n.id) === null
          }
          onClose={() => setDialog(null)}
          onSelect={(target) => {
            const node = dialog.node;
            setDialog(null);
            void moveWithConfirmation(node.id, target.id);
          }}
        />
      )}
      {dialog?.kind === "file" && (
        <NodePicker
          open
          title={`File "${dialog.node.title}" in…`}
          hint="The category of the wiki this source deals with: it then appears in this category, and questions about it search it."
          tree={tree}
          filter={(n) => isCategory(n) && n.id !== dialog.node.filedIn}
          onClose={() => setDialog(null)}
          onSelect={(target) => {
            const node = dialog.node;
            setDialog(null);
            fileSource(node, target).catch((error: unknown) => toast(errorMessage(error), "error"));
          }}
        />
      )}
    </div>
  );
}

export function GraphView({ id }: { id?: string }) {
  return (
    <ReactFlowProvider>
      <Graph focusId={id} />
    </ReactFlowProvider>
  );
}
