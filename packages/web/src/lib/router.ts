/**
 * Routing by the parameters of the address, compatible with GitHub Pages (§9.1): the open
 * repository is in `repo` (`?repo=owner/name`), the view in `view` — its path, `/n/<id>/edit`,
 * `/library`… — and the parameters of the view beside them (`?repo=alice/wiki&view=/library&kind=book`).
 * Without `view`, the unified graph of the whole wiki. An address of an earlier version, after a
 * `#` (`?repo=alice/wiki#/n/<id>`), is still read: it is rewritten at once.
 */
import { useSyncExternalStore } from "react";
import {
  DISCUSSION_KINDS,
  PAGE_TYPES,
  REFERENCE_KINDS,
  type DiscussionKind,
  type PageType,
  type ReferenceKind,
} from "@openeugenia/core";
import { parseRepo, repoLabel, type RepoRef } from "./repo.ts";

export type Route =
  /**
   * The unified graph of the whole wiki. `at`: the address of its active card (see `Graph` of
   * MooD: the identifier of a node, or `A/references/B` for B seen from the references of A);
   * `open`: the activity open in a window over the graph — the page of a card, the editor, the
   * library… — as its address in the app (`/n/<id>`, `/n/<id>/edit`, `/search?q=…`).
   */
  | ({ name: "root" } & GraphState)
  /** Page; for a reference, `section` points to a section of its index (`2.1`). */
  | { name: "node"; id: string; section?: string }
  | { name: "edit"; id: string }
  /** New page; a new reference is filed in `category`. */
  | { name: "new"; parentId: string; type: PageType; category?: string }
  /**
   * Extraction from a page (source, category…), a discussion, or a new text; `index`: from the
   * knowledge proposed by the index of a reference (`.` for the whole index, or a section).
   */
  | { name: "extract"; id?: string; discussion?: string; index?: string }
  /**
   * Quiz of a page: the flashcards of a branch of the wiki, or of the knowledge drawn from a
   * reference (`section`: from that part of its index).
   */
  | { name: "quiz"; id: string; section?: string }
  /**
   * Discussion: existing (`path`), or new, from a page (`about`) or not; `kind: "note"` for a
   * quick note.
   */
  | { name: "discussion"; path?: string; about?: string; kind?: "note" }
  /** Discussions; `category`: those placed in a branch of the wiki. */
  | { name: "discussions"; kind?: DiscussionKind; q?: string; category?: string }
  /** Library; `category`: the references filed in a category (`unfiled`: at the root). */
  | { name: "library"; kind?: ReferenceKind; q?: string; category?: string }
  | { name: "ask"; id?: string }
  | { name: "dashboard" }
  | { name: "search"; q?: string }
  | { name: "settings" }
  | { name: "changes" }
  | { name: "summaries"; id?: string }
  /** Eugenia's tasks in the background: indexes of the references, descriptions to re-evaluate. */
  | { name: "tasks" }
  /**
   * Import of pages from the public wiki `from` (`owner/name`): the page `id` of that wiki, to put
   * `into` a category of this one. Without them, the user chooses.
   */
  | { name: "import"; from?: string; id?: string; into?: string }
  | { name: "new-wiki" }
  | { name: "not-found" };

/** What the address of the unified graph carries besides its root (see `Route`). */
export interface GraphState {
  at?: string;
  open?: string;
}

/** The route of an address in the app: a path and its parameters (`/n/<id>/edit`, `/search?q=…`). */
export function parseAddress(address: string): Route {
  const raw = address.replace(/^#/, "") || "/";
  const mark = raw.indexOf("?");
  const path = mark >= 0 ? raw.slice(0, mark) : raw;
  return routeOf(path, new URLSearchParams(mark >= 0 ? raw.slice(mark + 1) : ""));
}

/** The route of the parameters of an app URL (`?repo=…&view=…&…`); `repo` is left aside. */
export function parseUrl(search: string): Route {
  const query = new URLSearchParams(search);
  const path = query.get("view") ?? "/";
  query.delete("view");
  query.delete("repo");
  return routeOf(path, query);
}

function routeOf(path: string, query: URLSearchParams): Route {
  let segments: string[];
  try {
    segments = path.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return { name: "not-found" };
  }
  const [first, second, third] = segments;
  const optional = <K extends string>(key: K, value: string | null): Partial<Record<K, string>> =>
    value ? ({ [key]: value } as Record<K, string>) : {};
  switch (first) {
    case undefined:
      return { name: "root", ...graphState(query) };
    case "n":
      if (!second) return { name: "root" };
      switch (third) {
        case undefined:
          return { name: "node", id: second, ...optional("section", query.get("s")) };
        case "edit":
          return { name: "edit", id: second };
        case "new": {
          const type = query.get("type") as PageType | null;
          return {
            name: "new",
            parentId: second,
            type: type && PAGE_TYPES.includes(type) ? type : "category",
            ...optional("category", query.get("category")),
          };
        }
        case "extract":
          return {
            name: "extract",
            id: second,
            ...optional("discussion", query.get("discussion")),
            ...optional("index", query.get("index")),
          };
        case "quiz":
          return { name: "quiz", id: second, ...optional("section", query.get("s")) };
        case "discuss":
          return { name: "discussion", about: second };
        case "note":
          return { name: "discussion", about: second, kind: "note" };
        case "ask":
          return { name: "ask", id: second };
        default:
          return { name: "not-found" };
      }
    case "d":
      if (second === "note") return { name: "discussion", kind: "note" };
      if (second === "new") return { name: "discussion" };
      return query.get("f") ? { name: "discussion", path: query.get("f")! } : { name: "not-found" };
    case "discussions": {
      const kind = query.get("kind") as DiscussionKind | null;
      return {
        name: "discussions",
        ...(kind && DISCUSSION_KINDS.includes(kind) ? { kind } : {}),
        ...optional("q", query.get("q")),
        ...optional("category", query.get("category")),
      };
    }
    case "library": {
      const kind = query.get("kind") as ReferenceKind | null;
      return {
        name: "library",
        ...(kind && REFERENCE_KINDS.includes(kind) ? { kind } : {}),
        ...optional("q", query.get("q")),
        ...optional("category", query.get("category")),
      };
    }
    case "extract":
      return { name: "extract", ...optional("discussion", query.get("discussion")) };
    case "graph": {
      // (A graph of a branch, of an earlier version: the graph, that branch active.)
      const state = graphState(query);
      const root = query.get("root");
      return { name: "root", ...state, ...(root && !state.at ? { at: root } : {}) };
    }
    case "dashboard":
      return { name: "dashboard" };
    case "search":
      return { name: "search", ...optional("q", query.get("q")) };
    case "settings":
      return { name: "settings" };
    case "changes":
      return { name: "changes" };
    case "summaries":
      return { name: "summaries", ...optional("id", query.get("root")) };
    case "tasks":
      return { name: "tasks" };
    case "import":
      return {
        name: "import",
        ...optional("from", query.get("from")),
        ...optional("id", query.get("id")),
        ...optional("into", query.get("into")),
      };
    case "ask":
      return { name: "ask" };
    case "new-wiki":
      return { name: "new-wiki" };
    default:
      return { name: "not-found" };
  }
}

const enc = encodeURIComponent;

function queryString(params: Record<string, string | undefined>): string {
  const entries = Object.entries(params).filter(([, v]) => v);
  return entries.length > 0 ? `?${entries.map(([k, v]) => `${k}=${enc(v!)}`).join("&")}` : "";
}

function graphState(query: URLSearchParams): GraphState {
  const at = query.get("at");
  const open = query.get("open");
  return { ...(at ? { at } : {}), ...(open ? { open } : {}) };
}

/** A value of an address, its slashes and colons kept readable. */
function readable(value: string): string {
  return enc(value).replace(/%2F/gi, "/").replace(/%3A/gi, ":");
}

/** The parameters of the address of the graph (none: an empty list). */
function graphQuery(state: GraphState): string[] {
  return [
    state.at ? `at=${readable(state.at)}` : "",
    state.open ? `open=${readable(state.open)}` : "",
  ].filter(Boolean);
}

/** The address of a route in the app: its path, then its parameters (`/n/<id>?s=…`). */
export function address(route: Route): string {
  switch (route.name) {
    case "root": {
      const query = graphQuery(route);
      return query.length > 0 ? `/?${query.join("&")}` : "/";
    }
    case "not-found":
      return "/";
    case "node":
      return `/n/${enc(route.id)}${queryString({ s: route.section })}`;
    case "edit":
      return `/n/${enc(route.id)}/edit`;
    case "new":
      return `/n/${enc(route.parentId)}/new?type=${route.type}${route.category ? `&category=${enc(route.category)}` : ""}`;
    case "extract": {
      const query = queryString({ discussion: route.discussion, index: route.index });
      return route.id ? `/n/${enc(route.id)}/extract${query}` : `/extract${query}`;
    }
    case "quiz":
      return `/n/${enc(route.id)}/quiz${queryString({ s: route.section })}`;
    case "discussion":
      if (route.path) return `/d?f=${enc(route.path)}`;
      if (route.about)
        return `/n/${enc(route.about)}/${route.kind === "note" ? "note" : "discuss"}`;
      return route.kind === "note" ? "/d/note" : "/d/new";
    case "discussions":
      return `/discussions${queryString({ kind: route.kind, q: route.q, category: route.category })}`;
    case "library":
      return `/library${queryString({ kind: route.kind, q: route.q, category: route.category })}`;
    case "ask":
      return route.id ? `/n/${enc(route.id)}/ask` : "/ask";
    case "dashboard":
      return "/dashboard";
    case "search":
      return route.q ? `/search?q=${enc(route.q)}` : "/search";
    case "settings":
      return "/settings";
    case "changes":
      return "/changes";
    case "summaries":
      return route.id ? `/summaries?root=${enc(route.id)}` : "/summaries";
    case "tasks":
      return "/tasks";
    case "import":
      return `/import${queryString({ from: route.from, id: route.id, into: route.into })}`;
    case "new-wiki":
      return "/new-wiki";
  }
}

/**
 * The URL of a route in a repository, as its parameters (`?repo=alice/wiki&view=/n/<id>`): the
 * repository, the path of the view (none for the graph of the whole wiki), its own parameters.
 */
export function urlOf(repo: RepoRef | null, route: Route): string {
  const target = address(route);
  const mark = target.indexOf("?");
  const path = mark >= 0 ? target.slice(0, mark) : target;
  const params = [
    repo ? `repo=${repoLabel(repo)}` : "",
    path !== "/" ? `view=${readable(path)}` : "",
    mark >= 0 ? target.slice(mark + 1) : "",
  ].filter(Boolean);
  if (params.length > 0) return `?${params.join("&")}`;
  return typeof location === "undefined" ? "./" : location.pathname;
}

/** The URL of a route in the open wiki (a link of the app). */
export function href(route: Route): string {
  return urlOf(currentRepo(), route);
}

/** The activity open in a window over the graph (its `open` parameter), if there is one. */
export function graphActivity(route: Route): Route | null {
  if (route.name !== "root" || !route.open) return null;
  const activity = parseAddress(route.open);
  switch (activity.name) {
    case "root":
    case "new-wiki":
    case "not-found":
      return null;
    default:
      return activity;
  }
}

/**
 * What a route is about: the page shown, edited, quizzed…; in the graph, that of the activity open
 * over it, else the node of its active card (a page, but also a section, a discussion, a message).
 */
export function routeNodeId(route: Route): string | undefined {
  switch (route.name) {
    case "root":
      return routeNodeIdOf(graphActivity(route)) ?? nodeAt(route.at);
    case "node":
    case "edit":
    case "extract":
    case "quiz":
    case "ask":
    case "summaries":
      return route.id;
    case "new":
      return route.parentId;
    case "discussion":
      return route.about;
    case "import":
      return route.into;
    default:
      return undefined;
  }
}

function routeNodeIdOf(route: Route | null): string | undefined {
  return route ? routeNodeId(route) : undefined;
}

/** The node of a card of the graph, or the one that a group or a proposal is under. */
function nodeAt(at: string | undefined): string | undefined {
  const steps = at?.split("/").filter((step) => step !== "" && !step.startsWith("+")) ?? [];
  const id = steps.findLast((step) => !["references", "discussions", "shown"].includes(step));
  try {
    return id && decodeURIComponent(id);
  } catch {
    return undefined; // written by hand
  }
}

/** Takes over an in-app navigation (true), or lets it happen (false). */
export type NavigationHost = (route: Route, options: NavigateOptions) => boolean;

/**
 * `replace`: instead of a new entry of the history; `state`: the state of the new entry (or of
 * the replaced one).
 */
export interface NavigateOptions {
  replace?: boolean;
  state?: unknown;
}

let host: NavigationHost | null = null;

/**
 * While set, in-app navigations are offered to `next` first: the unified graph shows them over
 * itself instead of leaving it (an activity in a window, a page moved to in the graph). Returns
 * what removes it.
 */
export function hostNavigation(next: NavigationHost): () => void {
  host = next;
  return () => {
    if (host === next) host = null;
  };
}

/** Goes to a URL of the app (its parameters), in a new entry of the history or in place. */
function go(url: string, options: NavigateOptions = {}): void {
  const target = new URL(url, location.href);
  if (!options.replace && !("state" in options) && target.href === location.href) return;
  const state = "state" in options ? options.state : options.replace ? history.state : null;
  if (options.replace) history.replaceState(state, "", target.href);
  else history.pushState(state, "", target.href);
  window.dispatchEvent(new PopStateEvent("popstate", { state }));
}

export function navigate(route: Route, options: NavigateOptions = {}): void {
  if (host && host(route, options)) return;
  go(href(route), options);
}

/**
 * The route of a link in the open wiki (the same page of the app, the same repository), else
 * null: another wiki, another site, an anchor in the page. A link of an earlier version
 * (`#/n/<id>`) is read too.
 */
export function linkRoute(link: string): Route | null {
  if (typeof location === "undefined") return null;
  let url: URL;
  try {
    url = new URL(link, location.href);
  } catch {
    return null;
  }
  if (url.origin !== location.origin || url.pathname !== location.pathname) return null;
  const legacy = url.hash.startsWith("#/");
  if (url.hash && !legacy) return null;
  const repo = (search: string): string | null => new URLSearchParams(search).get("repo");
  if (repo(url.search) !== repo(location.search)) return null;
  return legacy ? parseAddress(url.hash) : parseUrl(url.search);
}

/**
 * Links of the app followed without reloading it: a new entry of the history. A link to another
 * wiki of the app opens it.
 */
function followLinks(event: MouseEvent): void {
  if (event.defaultPrevented || event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
  if (!(link instanceof HTMLAnchorElement) || link.target || link.hasAttribute("download")) return;
  const raw = link.getAttribute("href") ?? "";
  if (raw === "" || (raw.startsWith("#") && !raw.startsWith("#/"))) return;
  const url = new URL(link.href);
  if (url.origin !== location.origin || url.pathname !== location.pathname) return;
  event.preventDefault();
  go(url.hash.startsWith("#/") ? upgraded(url) : url.href);
}

/** The URL of the app for an address of an earlier version (`?repo=…#/n/<id>`). */
function upgraded(url: URL): string {
  const repo = parseRepo(new URLSearchParams(url.search).get("repo"));
  return new URL(urlOf(repo, parseAddress(url.hash)), url).href;
}

/**
 * An address of an earlier version replaced by its URL in place: after a `#`, or the graph of a
 * branch (`view=/graph&root=<id>`, now the graph, that branch active).
 */
function upgradeAddress(): void {
  let url: string;
  if (location.hash.startsWith("#/")) {
    url = upgraded(new URL(location.href));
  } else if (new URLSearchParams(location.search).get("view")?.startsWith("/graph")) {
    const repo = parseRepo(new URLSearchParams(location.search).get("repo"));
    url = new URL(urlOf(repo, parseUrl(location.search)), location.href).href;
  } else {
    return;
  }
  history.replaceState(history.state, "", url);
  window.dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
}

/**
 * Starts the routing of the app: the address of an earlier version rewritten, the links of the
 * app followed in place.
 */
export function startRouting(): void {
  upgradeAddress();
  window.addEventListener("hashchange", upgradeAddress);
  document.addEventListener("click", followLinks);
}

function subscribe(callback: () => void): () => void {
  window.addEventListener("popstate", callback);
  return () => window.removeEventListener("popstate", callback);
}

export function useSearch(): string {
  return useSyncExternalStore(subscribe, () => location.search);
}

export function useRoute(): Route {
  return parseUrl(useSearch());
}

export function currentRepo(): RepoRef | null {
  if (typeof location === "undefined") return null;
  return parseRepo(new URLSearchParams(location.search).get("repo"));
}

export function useRepoParam(): RepoRef | null {
  const search = useSearch();
  return parseRepo(new URLSearchParams(search).get("repo"));
}

/** Opens a repository (none: the home page of the app), on a route of it (its graph). */
export function openRepo(ref: RepoRef | null, route: Route = { name: "root" }): void {
  go(urlOf(ref, route));
}
