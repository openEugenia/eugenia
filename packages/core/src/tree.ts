/**
 * The pages of a wiki, as the app shows them. The repository has three spaces: the wiki
 * (categories, atomic knowledge and its flashcards), the library (sources, flat) and the
 * discussions. This tree is computed from the MooD repository, each time it changes.
 */
import { Reference, Section, type Node, type Repository } from "@openeugenia/mood";
import type { WikiConfig } from "./config.ts";
import { Flashcard, Knowledge } from "./classes.ts";
import { readFields, shortDescription, type PageFields } from "./pages.ts";
import { basename, dirname, isReservedName, isUnder, joinPath } from "./text.ts";
import type { PageType, Problem, RepoFile, ReferenceKind, Space, Visibility } from "./types.ts";

export interface WikiNode {
  id: string;
  /** Folder of the page. */
  path: string;
  /** Path of its `index.md`. */
  indexPath: string;
  /** Folder name. */
  name: string;
  /** Space of the page: wiki or library. */
  space: Space;
  type: PageType;
  title: string;
  /** Visibility written in the page itself. */
  declaredVisibility?: Visibility;
  /** Effective visibility (inherited from the parent if absent). */
  visibility: Visibility;
  /** True if the page and all its ancestors are public. */
  isPublic: boolean;
  order?: number;
  tags: string[];
  created?: string;
  updated?: string;
  /** Reference or discussion the knowledge was extracted from. */
  extractedFrom?: string;
  description?: string;
  parentId: string | null;
  childIds: string[];
  depth: number;
  /** Blob SHA of `index.md`. */
  sha?: string;
  /** Root of a space that has no `index.md` yet. */
  virtual: boolean;
  summaries: { private?: RepoFile; public?: RepoFile };
  /** Embedding of the page for semantic search (`_embedding.json`), never published. */
  embedding?: RepoFile;
  /** Reference: files of its index, in its `_index/` folder. */
  sourceIndex?: SourceIndexFiles;
  /** Attached files (PDF, images…), including in subfolders that are not pages. */
  attachments: RepoFile[];
  /** Reference: kind, authors, URL, publication date and personal file. */
  referenceKind?: ReferenceKind;
  authors: string[];
  url?: string;
  published?: string;
  file?: string;
  /** Reference: category declared in its frontmatter (identifier of a wiki category). */
  category?: string;
  /**
   * Reference: category it is filed in, in the common hierarchy of the wiki, the library and the
   * discussions: the declared category if it exists, otherwise the root of the wiki.
   */
  filedIn?: string;
  /** Knowledge: identifiers of the cited library references. */
  refs: string[];
  /** Knowledge: at least one reference is given (otherwise "needs a reference"). */
  sourced: boolean;
}

export interface WikiTree {
  config: WikiConfig;
  /** Root of the wiki. */
  rootId: string;
  /** Root of the library (the references folder, usually virtual). */
  libraryId: string;
  nodes: Map<string, WikiNode>;
  /** Folder → page. */
  byPath: Map<string, WikiNode>;
  /** The `index.md` of each discussion, from newest to oldest (its folder starts with a date). */
  discussions: RepoFile[];
  /** Reference of each section of an index, by identifier of the section, with its place in it. */
  sections: Map<string, { sourceId: string; key: string }>;
  problems: Problem[];
}

export interface TreeInput {
  config: WikiConfig;
  files: ReadonlyMap<string, RepoFile>;
  repository: Repository;
}

export const SUMMARY_FILE = "_summary.md";
export const PUBLIC_SUMMARY_FILE = "_summary.public.md";
export const EMBEDDING_FILE = "_embedding.json";
/** Folder of the index of a reference: a tree of sections describing its content. */
export const SOURCE_INDEX_DIR = "_index";

/** Files of the index of a reference. */
export interface SourceIndexFiles {
  /** `_index/index.md`: what the reference says as a whole, the model and what it read. */
  root?: RepoFile;
  /** The root and its sections. */
  pages: RepoFile[];
}

export const LIBRARY_TITLE = "Library";

const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });

export function compareNodes(a: WikiNode, b: WikiNode): number {
  const oa = a.order ?? Number.POSITIVE_INFINITY;
  const ob = b.order ?? Number.POSITIVE_INFINITY;
  if (oa !== ob) return oa < ob ? -1 : 1;
  return collator.compare(a.title, b.title) || collator.compare(a.name, b.name);
}

/** Space of a repository path, or `null` if it belongs to neither the wiki nor the library. */
export function spaceOf(config: WikiConfig, path: string): Space | null {
  if (isUnder(config.library, path)) return "library";
  if (isUnder(config.discussions, path)) return null;
  return isUnder(config.root, path) ? "wiki" : null;
}

/** Root of a space. */
export function spaceRootPath(config: WikiConfig, space: Space): string {
  return space === "library" ? config.library : config.root;
}

/** Paths whose Markdown content may contain links to pages. */
export function isContentPath(config: WikiConfig, path: string): boolean {
  return spaceOf(config, path) !== null || isUnder(config.discussions, path);
}

/** True for the `index.md` of a discussion: `<discussions>/<name>/index.md`. */
export function isDiscussionPath(config: Pick<WikiConfig, "discussions">, path: string): boolean {
  const dir = dirname(path);
  return basename(path) === "index.md" && dirname(dir) === config.discussions;
}

/** Fields of the pages: reading the Markdown of every page is only done when it changes. */
const known = new WeakMap<Node, { read: string; fields: PageFields; description?: string }>();

function readPage(node: Node, type: PageType): { fields: PageFields; description?: string } {
  const read = node.toString();
  const before = known.get(node);
  if (before?.read === read) return before;
  const description = shortDescription(type, node.content);
  const page = {
    read,
    fields: readFields(node.frontmatter),
    ...(description ? { description } : {}),
  };
  known.set(node, page);
  return page;
}

function typeOf(node: Node, space: Space, isRoot: boolean): PageType {
  if (isRoot) return "category";
  if (space === "library") return "reference";
  if (node instanceof Flashcard) return "flashcard";
  return node instanceof Knowledge ? "knowledge" : "category";
}

/** The page that stands for the root of a space without an `index.md`. */
function virtualRoot(config: WikiConfig, space: Space): WikiNode {
  const path = spaceRootPath(config, space);
  return {
    id: `virtual:${path}`,
    path,
    indexPath: joinPath(path, "index.md"),
    name: basename(path),
    space,
    type: "category",
    title: space === "wiki" ? config.title : LIBRARY_TITLE,
    visibility: config.default_visibility,
    isPublic: space === "library" || config.default_visibility === "public",
    tags: [],
    parentId: null,
    childIds: [],
    depth: 0,
    virtual: true,
    summaries: {},
    attachments: [],
    authors: [],
    refs: [],
    sourced: false,
  };
}

export function buildTree({ config, files, repository }: TreeInput): WikiTree {
  const problems: Problem[] = [];
  const nodes = new Map<string, WikiNode>();
  const byPath = new Map<string, WikiNode>();
  const sections = new Map<string, { sourceId: string; key: string }>();
  const add = (page: WikiNode): void => {
    nodes.set(page.id, page);
    byPath.set(page.path, page);
  };
  for (const space of ["wiki", "library"] as const)
    if (!repository.at(spaceRootPath(config, space))) add(virtualRoot(config, space));

  // The nodes come parents first.
  for (const node of repository.tree()) {
    const space = spaceOf(config, node.path);
    if (!space || node instanceof Section) continue;
    const rootPath = spaceRootPath(config, space);
    const isRoot = node.path === rootPath;
    const type = typeOf(node, space, isRoot);
    const { fields, description } = readPage(node, type);
    const indexPath = joinPath(node.path, "index.md");
    const id =
      fields.id === ""
        ? `path:${node.path}`
        : nodes.has(fields.id)
          ? `duplicate:${node.path}`
          : fields.id;
    const parent = isRoot
      ? undefined
      : (byPath.get(node.parent?.path ?? rootPath) ?? byPath.get(rootPath));
    const visibility = node.visibility;
    const page: WikiNode = {
      id,
      path: node.path,
      indexPath,
      name: basename(node.path),
      space,
      type,
      title: fields.title || (isRoot ? virtualRoot(config, space).title : node.title),
      visibility,
      // The root of the library is only a container: each reference has its own visibility.
      isPublic:
        (isRoot && space === "library") || (visibility === "public" && (parent?.isPublic ?? true)),
      tags: fields.tags ?? [],
      parentId: parent?.id ?? null,
      childIds: [],
      depth: parent ? parent.depth + 1 : 0,
      virtual: false,
      summaries: {},
      attachments: [],
      authors: fields.authors ?? [],
      refs: [...new Set((fields.sources ?? []).flatMap((s) => s.ref ?? []))],
      sourced: fields.sources !== undefined,
    };
    const sha = files.get(indexPath)?.sha;
    if (sha) page.sha = sha;
    if (fields.visibility) page.declaredVisibility = fields.visibility;
    if (fields.order !== undefined) page.order = fields.order;
    if (fields.created) page.created = fields.created;
    if (fields.updated) page.updated = fields.updated;
    if (fields.extracted_from) page.extractedFrom = fields.extracted_from;
    if (description) page.description = description;
    if (type === "reference") {
      if (fields.category) page.category = fields.category;
      if (fields.kind) page.referenceKind = fields.kind;
      if (fields.url) page.url = fields.url;
      if (fields.published) page.published = fields.published;
      if (fields.file) page.file = fields.file;
    }
    add(page);
    parent?.childIds.push(id);
    if (fields.visibility === "public" && !page.isPublic)
      problems.push({
        level: "error",
        code: "public-under-private",
        message: `"${page.title}" is public but one of its ancestors is private.`,
        path: indexPath,
        nodeId: id,
      });
  }
  for (const page of nodes.values())
    page.childIds.sort((a, b) => compareNodes(nodes.get(a)!, nodes.get(b)!));

  // Files that come with the pages: descriptions, embeddings, indexes, attachments.
  for (const file of files.values()) {
    if (!spaceOf(config, file.path)) continue;
    const parts = file.path.split("/");
    const reservedAt = parts.findIndex(isReservedName);
    if (reservedAt < 0) {
      const dir = dirname(file.path);
      if (basename(file.path) === "index.md" && byPath.has(dir)) continue;
      pageAbove(byPath, dir)?.attachments.push(file);
      continue;
    }
    const page = byPath.get(parts.slice(0, reservedAt).join("/"));
    if (!page) continue;
    const name = parts.slice(reservedAt).join("/");
    if (name === SUMMARY_FILE) page.summaries.private = file;
    else if (name === PUBLIC_SUMMARY_FILE) page.summaries.public = file;
    else if (name === EMBEDDING_FILE) page.embedding = file;
    else if (name.startsWith(`${SOURCE_INDEX_DIR}/`) && name.endsWith("/index.md")) {
      const index = (page.sourceIndex ??= { pages: [] });
      index.pages.push(file);
      if (name === `${SOURCE_INDEX_DIR}/index.md`) index.root = file;
    }
  }
  for (const page of nodes.values()) page.attachments.sort((a, b) => a.path.localeCompare(b.path));

  for (const node of repository.find(Section)) {
    const reference = node.ancestors().find((a) => a instanceof Reference);
    const source = reference && byPath.get(reference.path);
    if (source && node.id) sections.set(node.id, { sourceId: source.id, key: sectionKey(node) });
  }

  // Common hierarchy: each reference is filed in a category of the wiki (the root by default).
  const root = byPath.get(config.root)!;
  for (const page of nodes.values()) {
    if (page.type !== "reference") continue;
    const declared = page.category ? nodes.get(page.category) : undefined;
    page.filedIn = declared && isCategory(declared) ? declared.id : root.id;
  }

  const discussions = repository.discussions
    .flatMap((node) => files.get(joinPath(node.path, "index.md")) ?? [])
    .sort((a, b) => b.path.localeCompare(a.path));

  return {
    config,
    rootId: root.id,
    libraryId: byPath.get(config.library)!.id,
    nodes,
    byPath,
    discussions,
    sections,
    problems,
  };
}

function pageAbove(byPath: ReadonlyMap<string, WikiNode>, dir: string): WikiNode | undefined {
  for (let at = dir; at !== ""; at = dirname(at)) {
    const page = byPath.get(at);
    if (page) return page;
  }
  return byPath.get("");
}

/** Place of a section in the index of its reference: `origins/lilitu`. */
export function sectionKey(section: Node): string {
  const reference = section.ancestors().find((a) => a instanceof Reference);
  const below = reference ? section.path.slice(reference.path.length + 1) : section.path;
  return below.startsWith(`${SOURCE_INDEX_DIR}/`)
    ? below.slice(SOURCE_INDEX_DIR.length + 1)
    : below;
}

/** The node of a page, or of a file of the wiki. */
export function moodNode(
  view: { repository: Repository },
  page: Pick<WikiNode, "path">,
): Node | undefined {
  return view.repository.at(page.path);
}

/** The page of an identifier; the reference, for a section of its index. */
export function pageById(tree: WikiTree, id: string | undefined): WikiNode | undefined {
  return id === undefined ? undefined : tree.nodes.get(tree.sections.get(id)?.sourceId ?? id);
}

export function getNode(tree: WikiTree, id: string): WikiNode {
  const node = tree.nodes.get(id);
  if (!node) throw new Error(`Node not found: ${id}`);
  return node;
}

export function children(tree: WikiTree, id: string): WikiNode[] {
  return (tree.nodes.get(id)?.childIds ?? []).map((c) => tree.nodes.get(c)!);
}

/** Ancestors from the root down to the parent (the node itself is excluded). */
export function ancestors(tree: WikiTree, id: string): WikiNode[] {
  const out: WikiNode[] = [];
  let node = tree.nodes.get(id);
  while (node?.parentId) {
    node = tree.nodes.get(node.parentId);
    if (node) out.unshift(node);
  }
  return out;
}

/** Descendants, depth-first (pre-order), without the node itself. */
export function descendants(tree: WikiTree, id: string): WikiNode[] {
  const out: WikiNode[] = [];
  const visit = (nodeId: string): void => {
    for (const childId of tree.nodes.get(nodeId)?.childIds ?? []) {
      out.push(tree.nodes.get(childId)!);
      visit(childId);
    }
  };
  visit(id);
  return out;
}

export function isAncestorOf(tree: WikiTree, ancestorId: string, id: string): boolean {
  return ancestors(tree, id).some((n) => n.id === ancestorId);
}

/** Flashcards of the branch (the node and its descendants). */
export function flashcardsUnder(tree: WikiTree, id: string): WikiNode[] {
  const self = tree.nodes.get(id);
  return [...(self ? [self] : []), ...descendants(tree, id)].filter((n) => n.type === "flashcard");
}

/** Atomic knowledge of the branch (the node and its descendants). */
export function knowledgeUnder(tree: WikiTree, id: string): WikiNode[] {
  const self = tree.nodes.get(id);
  return [...(self ? [self] : []), ...descendants(tree, id)].filter((n) => n.type === "knowledge");
}

/** Wiki category (sub-wiki): the only type that holds categories and knowledge. */
export function isCategory(node: Pick<WikiNode, "space" | "type">): boolean {
  return node.space === "wiki" && node.type === "category";
}

/** Library references. */
export function libraryReferences(tree: WikiTree): WikiNode[] {
  return [...tree.nodes.values()].filter((n) => n.type === "reference");
}

/**
 * Category a page belongs to in the common hierarchy: the category a reference is filed in, the
 * parent of the other pages.
 */
export function hierarchyParentId(tree: WikiTree, node: WikiNode): string | null {
  if (node.type === "reference") return node.virtual ? null : (node.filedIn ?? tree.rootId);
  return node.parentId;
}

/**
 * Ancestors in the common hierarchy, from the root of the wiki: for a reference, the category it
 * is filed in and its ancestors.
 */
export function hierarchyAncestors(tree: WikiTree, node: WikiNode): WikiNode[] {
  if (node.type !== "reference") return ancestors(tree, node.id);
  const category = node.filedIn ? tree.nodes.get(node.filedIn) : undefined;
  return category ? [...ancestors(tree, category.id), category] : [];
}

/** References filed directly in a category, by title. */
export function sourcesIn(tree: WikiTree, categoryId: string): WikiNode[] {
  return libraryReferences(tree)
    .filter((s) => s.filedIn === categoryId)
    .sort(compareNodes);
}

/**
 * True if a page belongs to the branch of `scopeId` in the common hierarchy (a reference filed in
 * the branch counts).
 */
export function isInBranch(tree: WikiTree, scopeId: string, node: WikiNode): boolean {
  if (node.id === scopeId) return true;
  return hierarchyAncestors(tree, node).some((a) => a.id === scopeId);
}

/** Knowledge item of a flashcard (its parent), or the knowledge item itself. */
export function knowledgeOf(tree: WikiTree, node: WikiNode): WikiNode | undefined {
  if (node.type === "knowledge") return node;
  const parent = node.parentId ? tree.nodes.get(node.parentId) : undefined;
  return node.type === "flashcard" && parent?.type === "knowledge" ? parent : undefined;
}

/** Why a node cannot be placed under a parent, or `null` if the placement is allowed. */
export function placementProblem(
  tree: WikiTree,
  node: Pick<WikiNode, "type" | "space">,
  parentId: string,
): string | null {
  const parent = tree.nodes.get(parentId);
  if (!parent) return "Destination not found.";
  if (node.type === "reference") {
    return parent.id === tree.libraryId
      ? null
      : "A reference belongs in the library, which is a flat list.";
  }
  if (parent.space !== "wiki") return "The library only contains references.";
  if (node.type === "flashcard") {
    return parent.type === "knowledge"
      ? null
      : "A flashcard belongs under an atomic knowledge item.";
  }
  if (parent.type !== "category") {
    return parent.type === "knowledge"
      ? "An atomic knowledge item only contains flashcards."
      : "A flashcard cannot have a subpage.";
  }
  return null;
}

/** Page matching a path (folder, `index.md` or file inside the page). */
export function nodeForPath(tree: WikiTree, path: string): WikiNode | undefined {
  if (basename(path) === "index.md") return tree.byPath.get(dirname(path));
  return tree.byPath.get(path);
}

/** Names of the entries (files and folders) directly inside `dir`. */
export function directoryEntries(paths: Iterable<string>, dir: string): Set<string> {
  const names = new Set<string>();
  for (const path of paths) {
    if (!isUnder(dir, path) || path === dir) continue;
    const rest = dir === "" ? path : path.slice(dir.length + 1);
    const name = rest.split("/")[0];
    if (name) names.add(name);
  }
  return names;
}
