/**
 * The interface of a wiki: a single graph from which everything is done. It is the one of MooD
 * (see “The interface” in its README), with the cards and the commands of Eugenia; the pages of
 * the app (the editor, a quiz, the library, the settings…) open in a window over it.
 */
import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { changesOf, isCategory, type WikiNode } from "@openeugenia/core";
import { Message, type Node } from "@openeugenia/mood";
import { MoodGraph, type Card, type Graph, type Step } from "@openeugenia/mood/react";
import "@openeugenia/mood/react/graph.css";
import { cardParts } from "../components/cards.tsx";
import { Loading } from "../components/common.tsx";
import { ErrorBoundary } from "../components/ErrorBoundary.tsx";
import { Modal } from "../components/Modal.tsx";
import { DeleteDialog } from "../components/NodeActions.tsx";
import { WikiMenu } from "../components/WikiMenu.tsx";
import type { GraphApp, Grading, Importing } from "../lib/cards.ts";
import { discussionOf, nodeOfRoute, pageOf, routeOfNode, WikiGraph } from "../lib/graph.ts";
import { handOff } from "../lib/handoff.ts";
import { useCanEdit, useDerived, useIsOwner } from "../lib/hooks.ts";
import { IMPORT_ACCEPT, importKind, importSourceFile } from "../lib/importing.ts";
import { branchMasteryMap, withSourceMastery } from "../lib/mastery.ts";
import {
  address as addressOfRoute,
  graphActivity,
  hostNavigation,
  href,
  linkRoute,
  navigate,
  type GraphState,
  type NavigateOptions,
  type Route,
} from "../lib/router.ts";
import { hasAI } from "../lib/settings.ts";
import type { Derived } from "../lib/workspace.ts";
import { useSettings } from "../store/settings.ts";
import { errorMessage, toast, useUI } from "../store/ui.ts";
import { useWiki } from "../store/wiki.ts";
import { WikiRoute } from "./WikiRoute.tsx";

// ---------------------------------------------------------------------------
// The card left active, to come back to it
// ---------------------------------------------------------------------------

const savedKey = (workspace: string): string => `eugenia:graph-active:${workspace}`;

function saveActive(workspace: string, card: string): void {
  try {
    localStorage.setItem(savedKey(workspace), card);
  } catch {
    // storage unavailable
  }
}

function savedActive(workspace: string): string | undefined {
  try {
    return localStorage.getItem(savedKey(workspace)) ?? undefined;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// The windows over the graph
// ---------------------------------------------------------------------------

/**
 * Number of windows opened from the graph up to this entry of the history (0: none), kept in the
 * entry itself.
 */
function windowDepth(): number {
  const state: unknown = history.state;
  if (!state || typeof state !== "object") return 0;
  const { graphWindows } = state as Record<string, unknown>;
  return typeof graphWindows === "number" && graphWindows > 0 ? graphWindows : 0;
}

/** The pages where the user writes: Escape does not close their window. */
const WORK = new Set<Route["name"]>([
  "edit",
  "new",
  "extract",
  "quiz",
  "discussion",
  "ask",
  "settings",
]);

const LABELS: Partial<Record<Route["name"], string>> = {
  node: "Page",
  edit: "Edit",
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
  import: "Import from another wiki",
};

/** Title of a window: what it is, and about what. */
function titleOf(route: Route, { tree }: Derived): string {
  const named = (label: string, id: string | undefined): string => {
    const title = id === undefined ? undefined : tree.nodes.get(id)?.title;
    return title ? `${label} · ${title}` : label;
  };
  switch (route.name) {
    case "new":
      return named(`New ${route.type}`, route.category ?? route.parentId);
    case "discussion":
      return named(route.kind === "note" ? "Quick note" : "Discussion", route.about);
    case "import":
      return LABELS.import!;
    default:
      return named(LABELS[route.name] ?? "Eugenia", "id" in route ? route.id : undefined);
  }
}

const routeOf = ({ at, open }: GraphState): Route => ({
  name: "root",
  ...(at ? { at } : {}),
  ...(open ? { open } : {}),
});

// ---------------------------------------------------------------------------

export function GraphView({ state }: { state: GraphState }) {
  const workspace = useWiki((s) => s.workspace)!;
  return <WikiGraphView key={workspace.key} state={state} />;
}

function WikiGraphView({ state: { at, open } }: { state: GraphState }) {
  const derived = useDerived();
  const owner = useIsOwner();
  const editable = useCanEdit();
  const ai = useSettings((s) => hasAI(s.settings));
  const workspace = useWiki((s) => s.workspace)!;
  const { repository, key: wiki } = workspace;
  const { tree } = derived;
  const home = repository.at(tree.config.root);

  const [libraryQuery, searchLibrary] = useState("");
  const [grading, setGrading] = useState<Grading | null>(null);
  const [importing, setImporting] = useState<Importing | null>(null);
  const [deleting, setDeleting] = useState<WikiNode | null>(null);
  const makeGraph = useCallback(
    (from: typeof repository) => new WikiGraph(from, libraryQuery),
    [libraryQuery],
  );

  // -------------------------------------------------------------------------
  // The address: the active card (`at`), and the page open over the graph (`open`)
  // -------------------------------------------------------------------------

  const screen = useRef<HTMLDivElement>(null);
  // While the history goes back over windows to follow a link, the card it leads to.
  const pending = useRef<string | null>(null);
  const saved = at ? undefined : savedActive(wiki);
  const address =
    pending.current ?? at ?? saved ?? (home ? new WikiGraph(repository).addressOf(home) : "");
  const activity = useMemo(() => graphActivity(routeOf(open ? { open } : {})), [open]);
  const latest = useRef({ address, activity, open, makeGraph });
  latest.current = { address, activity, open, makeGraph };

  /** The active card, as it is now. */
  const activeCard = useCallback(
    (): Card | undefined =>
      latest.current.makeGraph(repository).branch(latest.current.address)?.at(-1),
    [repository],
  );

  /** Opens a page of the app over the graph: a step of the history (the Back button closes it). */
  const openOver = useCallback((route: Route, options: NavigateOptions = {}, card?: string) => {
    const target = routeOf({
      at: card ?? latest.current.address,
      open: addressOfRoute(route),
    });
    if (options.replace) navigate(target, { replace: true });
    else navigate(target, { state: { graphWindows: windowDepth() + 1 } });
  }, []);

  /** Back to the graph alone: over the windows opened from it, or without that of a shared link. */
  const closeWindows = useCallback(() => {
    const depth = windowDepth();
    if (depth > 0) history.go(-depth);
    else navigate(routeOf({ at: latest.current.address }), { replace: true });
  }, []);

  /** Goes to a card without its windows: a step of the history. */
  const goTo = useCallback((card: string) => {
    const depth = windowDepth();
    if (latest.current.activity && depth > 0) {
      pending.current = card;
      history.go(-depth);
    } else if (latest.current.activity || card !== latest.current.address)
      navigate(routeOf({ at: card }));
  }, []);
  // Back over the windows to follow a link: then the step to the card it leads to.
  useEffect(() => {
    const card = pending.current;
    if (card === null || open) return;
    pending.current = null;
    if (card !== at) navigate(routeOf({ at: card }));
  }, [at, open]);

  /** The user moves in the graph, or opens something from it (see `Step`). */
  const onNavigate = useCallback(
    (next: string, step: Step) => {
      const [card = ""] = next.split("?");
      const { makeGraph, open: opened } = latest.current;
      if (step === "open") {
        const node = makeGraph(repository).branch(card)?.at(-1)?.node;
        const { derived } = useWiki.getState();
        const route = node && derived && routeOfNode(derived.tree, node);
        if (route) openOver(route, {}, card);
      } else if (step === "follow") goTo(card);
      else navigate(routeOf({ at: card, ...(opened ? { open: opened } : {}) }), { replace: true });
    },
    [repository, openOver, goTo],
  );

  // The card left last time is in the address too.
  useEffect(() => {
    if (!at && saved) onNavigate(saved, "switch");
  }, [at, saved, onNavigate]);
  useEffect(() => {
    // (A text being written has no place once it is saved.)
    if (at && !at.endsWith("+draft")) saveActive(wiki, at);
  }, [at, wiki]);

  // Behind a window (opened from the graph, or by a shared link), the graph shows what it is about.
  useEffect(() => {
    const node = activity && nodeOfRoute({ repository, tree }, activity);
    if (!node) return;
    const shown = activeCard()?.node;
    if (shown === node || (shown instanceof Message && discussionOf(shown) === node)) return;
    onNavigate(latest.current.makeGraph(repository).addressOf(node), "switch");
    // Each time another page opens, not when the graph moves under it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activity]);

  /**
   * The navigations of the app, from the graph and its windows (a link, the end of an editor): a
   * page is shown in the graph, the rest in a window over it; another wiki leaves it.
   */
  const host = useCallback(
    (route: Route, options: NavigateOptions): boolean => {
      if (route.name === "root" || route.name === "new-wiki" || route.name === "not-found")
        return false;
      const { derived } = useWiki.getState();
      const node =
        route.name === "node" && derived && nodeOfRoute({ repository, tree: derived.tree }, route);
      if (node) goTo(latest.current.makeGraph(repository).addressOf(node));
      else openOver(route, options);
      return true;
    },
    [repository, goTo, openOver],
  );
  useEffect(() => hostNavigation(host), [host]);
  // The links of the graph and of its windows, before the app follows them (see `startRouting`):
  // those of the side tree and of the app bar lead to pages.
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

  // -------------------------------------------------------------------------
  // What the cards do
  // -------------------------------------------------------------------------

  const show = useCallback(
    (node: Node) => {
      const graph = latest.current.makeGraph(repository);
      onNavigate(graph.addressNear(node, latest.current.address), "move");
    },
    [repository, onNavigate],
  );

  /** Adds a file to the library: a reference, saved, then indexed; its card becomes active. */
  const addFile = useCallback(
    async (file: File, category: string | undefined): Promise<void> => {
      if (!importKind(file))
        return toast(`"${file.name}": only recordings, PDFs and texts can be added.`, "error");
      setImporting({ name: file.name, step: "reading" });
      try {
        const id = await importSourceFile(file, {
          ...(category ? { category } : {}),
          onStep: (step, detail) =>
            setImporting({ name: file.name, step, ...(detail ? { detail } : {}) }),
        });
        const added = repository.get(id);
        toast(`"${added?.title ?? file.name}" is in your library.`, "success");
        if (added) goTo(latest.current.makeGraph(repository).addressOf(added));
      } catch (error) {
        toast(errorMessage(error), "error");
      } finally {
        setImporting(null);
      }
    },
    [repository, goTo],
  );
  const fileInput = useRef<HTMLInputElement>(null);
  const importCategory = useRef<string | undefined>(undefined);

  const mastery = useMemo(
    () => withSourceMastery(branchMasteryMap(tree, derived.mastery), derived, derived.mastery),
    [tree, derived],
  );
  const customize = useMemo(() => {
    const app: GraphApp = {
      derived,
      repository,
      owner,
      editable,
      ai,
      mastery,
      threshold: derived.config.mastery.reminder_threshold,
      libraryQuery,
      searchLibrary,
      importing,
      importFile: (category) => {
        importCategory.current = category;
        fileInput.current?.click();
      },
      grading,
      setGrading,
      open: (route, handoff) => {
        if (handoff) handOff(route, handoff);
        openOver(route);
      },
      show,
      remove: setDeleting,
    };
    return (card: Card, active: boolean, graph: Graph) => cardParts(app, card, active, graph);
  }, [
    derived,
    repository,
    owner,
    editable,
    ai,
    mastery,
    libraryQuery,
    importing,
    grading,
    openOver,
    show,
  ]);
  /** The changes made by MooD wait to be saved, like those of the app. */
  const apply = useCallback(
    async (change: () => unknown, description: string): Promise<void> => {
      const changes = await changesOf(repository, change);
      if (changes.length > 0) await useWiki.getState().stage(changes, description);
    },
    [repository],
  );

  const asking = useUI((s) => s.dialogs.length > 0);
  const covered = activity !== null || deleting !== null || asking;
  const renderMenu = (close: () => void) => (
    <div onClick={(event: ReactMouseEvent) => closesMenu(event) && close()}>
      <WikiMenu onClose={close} />
    </div>
  );
  return (
    <div
      className="graph-screen"
      ref={screen}
      onDragOver={(event) => {
        if (editable && event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={(event) => {
        const file = event.dataTransfer.files[0];
        if (!editable || !file) return;
        event.preventDefault();
        // In the active category, if it is one.
        const card = activeCard();
        const page = card && pageOf(tree, card.node);
        const filed = page && isCategory(page) && page.space === "wiki" && page.id !== tree.rootId;
        void addFile(file, filed ? page.id : undefined);
      }}
    >
      <h1 className="sr-only">{derived.config.title}</h1>
      <MoodGraph
        repository={repository}
        name={`Graph of ${derived.config.title}`}
        {...(home ? { home } : {})}
        editable={editable}
        address={address}
        onNavigate={onNavigate}
        makeGraph={makeGraph}
        customize={customize}
        apply={apply}
        covered={covered}
        renderMenu={renderMenu}
      />
      <input
        ref={fileInput}
        type="file"
        hidden
        accept={IMPORT_ACCEPT}
        aria-label="A file to add to the library"
        data-testid="library-file"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void addFile(file, importCategory.current);
        }}
      />
      {deleting && <DeleteDialog node={deleting} open stay onClose={() => setDeleting(null)} />}
      <Modal
        title={activity ? titleOf(activity, derived) : ""}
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
    </div>
  );
}

/** A link of the menu leads somewhere else. */
const closesMenu = ({ target }: ReactMouseEvent): boolean =>
  target instanceof Element && target.closest("a[href]") !== null;
