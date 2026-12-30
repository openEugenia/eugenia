/**
 * What the user does to the pages: create, change, move, delete, publish or hide. Each operation
 * returns the files to write, copy or delete; the caller groups them into one commit.
 */
import { Discussion, Library, Message, type Node, type Repository } from "@openeugenia/mood";
import type { WikiConfig } from "./config.ts";
import { flashcardTitle, serializeFlashcardBody } from "./bodies.ts";
import {
  Category,
  Discussion as EugeniaDiscussion,
  Knowledge,
  Quiz,
  Reference,
} from "./classes.ts";
import { attributesOf, PAGE_CLASSES, readFields, type PageFields } from "./pages.ts";
import { changesOf, OperationError } from "./repository.ts";
import { joinPath } from "./text.ts";
import {
  descendants,
  directoryEntries,
  getNode,
  isAncestorOf,
  moodNode,
  placementProblem,
  type WikiNode,
  type WikiTree,
} from "./tree.ts";
import type {
  FileChange,
  PageType,
  RepoFile,
  ReferenceKind,
  CitedReference,
  Visibility,
} from "./types.ts";
import { defaultVisibilityFor } from "./visibility.ts";

/** Working view of a wiki: its files, the repository they make, and its pages. */
export interface WikiView {
  config: WikiConfig;
  tree: WikiTree;
  files: ReadonlyMap<string, RepoFile>;
  repository: Repository;
  readText(path: string): Promise<string>;
}

// ---------------------------------------------------------------------------
// Creation
// ---------------------------------------------------------------------------

export interface NewPage {
  /** Folder of the parent. */
  parentPath: string;
  /** Is the parent public (with all its ancestors)? */
  parentIsPublic: boolean;
  title: string;
  type?: PageType;
  body?: string;
  visibility?: Visibility;
  /** Do not write a visibility: the page inherits its parent's. */
  inheritVisibility?: boolean;
  tags?: string[];
  order?: number;
  sources?: CitedReference[];
  extracted_from?: string;
  /** Reference: kind, authors, URL, publication date, personal file. */
  kind?: ReferenceKind;
  authors?: string[];
  url?: string;
  published?: string;
  file?: string;
  /** Reference: wiki category it is filed in. */
  category?: string;
  id?: string;
  now?: Date;
}

export interface CreatedPage {
  id: string;
  path: string;
  indexPath: string;
  change: FileChange;
}

/**
 * Creates a page. `extraPaths` lists the paths already reserved by other operations of the
 * same batch, to avoid folder name collisions.
 */
export function createPage(
  view: Pick<WikiView, "config" | "files">,
  page: NewPage,
  extraPaths: Iterable<string> = [],
): CreatedPage {
  const {
    parentPath,
    parentIsPublic,
    type = "category",
    body = "",
    inheritVisibility,
    id,
    now = new Date(),
    ...fields
  } = page;
  const title = page.title.trim();
  if (title === "") throw new OperationError("The title cannot be empty.");
  const chosen =
    page.visibility ??
    defaultVisibilityFor({ isPublic: parentIsPublic }, view.config.default_visibility);
  const visibility =
    inheritVisibility && page.visibility === undefined
      ? undefined
      : parentIsPublic
        ? chosen
        : "private";
  const Class = PAGE_CLASSES[type];
  const attributes = Object.fromEntries(
    Object.entries(attributesOf({ ...fields, title, visibility })).filter(
      ([, value]) => value !== undefined,
    ),
  );
  const node = Class.make(attributes, { content: body, now, ...(id ? { id } : {}) });
  const taken = new Set(
    [...directoryEntries([...view.files.keys(), ...extraPaths], parentPath)].map((name) =>
      name.toLowerCase(),
    ),
  );
  const path = joinPath(parentPath, Class.folder_name(title, taken));
  const indexPath = joinPath(path, "index.md");
  const change: FileChange = { op: "write", path: indexPath, content: node.toString() };
  return { id: node.id, path, indexPath, change };
}

/** Flashcard of a knowledge item: title taken from the question. */
export function createFlashcard(
  view: Pick<WikiView, "config" | "files">,
  knowledge: Pick<WikiNode, "path" | "isPublic">,
  card: { question: string; answer: string; id?: string; now?: Date },
  extraPaths: Iterable<string> = [],
): CreatedPage {
  const { question, answer, ...given } = card;
  const page: NewPage = {
    parentPath: knowledge.path,
    parentIsPublic: knowledge.isPublic,
    title: flashcardTitle(question),
    type: "flashcard",
    // A flashcard extends its knowledge item: it follows its visibility.
    inheritVisibility: true,
    body: serializeFlashcardBody({ question, answer }),
    ...given,
  };
  return createPage(view, page, extraPaths);
}

/** The root of a space gets an `index.md` the first time it is changed. */
function rootFile(node: WikiNode, fields: Partial<PageFields>, body = "", now?: Date): FileChange {
  const Class = node.space === "library" ? Library : Category;
  const { title = node.title, visibility = node.visibility } = fields;
  const root = Class.make({ title, visibility }, { content: body, ...(now ? { now } : {}) });
  return { op: "write", path: node.indexPath, content: root.toString() };
}

// ---------------------------------------------------------------------------
// Update and rename
// ---------------------------------------------------------------------------

export interface PagePatch {
  title?: string;
  body?: string;
  tags?: string[];
  order?: number | null;
  sources?: CitedReference[];
  visibility?: Visibility | null;
  extracted_from?: string | null;
  kind?: ReferenceKind | null;
  authors?: string[];
  url?: string | null;
  published?: string | null;
  file?: string | null;
  /** Reference: wiki category it is filed in (`null`: at the root). */
  category?: string | null;
}

/**
 * Updates a page. If the title changes, the folder is renamed and incoming links are rewritten in
 * the same batch of changes.
 */
export async function updatePage(
  view: WikiView,
  nodeId: string,
  patch: PagePatch,
  now?: Date,
): Promise<FileChange[]> {
  const page = getNode(view.tree, nodeId);
  const { title, body, ...fields } = patch;
  if (title?.trim() === "") throw new OperationError("The title cannot be empty.");
  if (page.virtual) {
    const visibility = fields.visibility ?? page.visibility;
    return [rootFile(page, { title: title?.trim() || page.title, visibility }, body, now)];
  }
  return changesOf(
    view.repository,
    () => {
      const node = found(view, page);
      if (body !== undefined) node.write(body);
      node.update(attributesOf(trimmed(fields)));
      if (title === undefined) return;
      // The folders of the roots are in the configuration.
      if (page.parentId === null) node.update({ title: title.trim() });
      else if (title.trim() !== node.title) node.rename(title.trim());
    },
    now,
  );
}

const trimmed = <T extends object>(fields: T): T =>
  Object.fromEntries(
    Object.entries(fields).map(([k, v]) => [k, typeof v === "string" ? v.trim() : v]),
  ) as T;

function found(view: WikiView, page: WikiNode): Node {
  const node = moodNode(view, page);
  if (!node) throw new OperationError(`"${page.title}" is not in the repository any more.`);
  return node;
}

// ---------------------------------------------------------------------------
// Move and delete
// ---------------------------------------------------------------------------

/**
 * Moves a page under a new parent. The folder name is kept if it is free. Under a private parent,
 * the public nodes of the branch become private; the interface warns the user beforehand.
 */
export async function moveNode(
  view: WikiView,
  nodeId: string,
  newParentId: string,
  now?: Date,
): Promise<FileChange[]> {
  const { tree } = view;
  const page = getNode(tree, nodeId);
  const parent = getNode(tree, newParentId);
  if (page.parentId === null) throw new OperationError("The root cannot be moved.");
  if (parent.id === page.id || isAncestorOf(tree, page.id, parent.id)) {
    throw new OperationError("A page cannot be moved into its own branch.");
  }
  if (page.parentId === parent.id) return [];
  const problem = placementProblem(tree, page, parent.id);
  if (problem) throw new OperationError(problem);
  if (parent.virtual) throw new OperationError(`"${parent.title}" has no page yet: edit it first.`);
  return changesOf(
    view.repository,
    () => {
      const node = found(view, page);
      node.move(found(view, parent));
      if (parent.isPublic) return;
      for (const n of node.tree())
        if (n.attributes.visibility === "public") n.update({ visibility: "private" });
    },
    now,
  );
}

export interface DeleteOptions {
  /** Explicit deletion of the whole branch (required if the page has children). */
  recursive?: boolean;
  now?: Date;
}

/**
 * Deletes a page (and its branch); incoming links become plain text. Knowledge items that cited a
 * deleted reference still cite its title; what was filed or discussed in the deleted
 * branch moves up to where the branch was.
 */
export async function deleteNode(
  view: WikiView,
  nodeId: string,
  options: DeleteOptions = {},
): Promise<FileChange[]> {
  const { tree, repository } = view;
  const page = getNode(tree, nodeId);
  if (page.parentId === null) throw new OperationError("The root cannot be deleted.");
  if (page.childIds.length > 0 && !options.recursive) {
    throw new OperationError(
      `"${page.title}" contains ${descendants(tree, nodeId).length} page(s): confirm the recursive deletion.`,
    );
  }
  const fallback = getNode(
    tree,
    (page.type === "reference" ? page.filedIn : page.parentId) ?? tree.rootId,
  );
  return changesOf(
    repository,
    () => {
      const node = found(view, page);
      const removed = new Map(node.tree().map((n) => [n.id, n]));
      for (const other of repository.tree())
        if (removed.get(other.id) !== other) detach(other, removed, fallback, tree.rootId);
      node.remove({ recursive: true });
    },
    options.now,
  );
}

/** Replaces, in the attributes of a node, the identifiers of nodes that are being deleted. */
function detach(
  node: Node,
  removed: ReadonlyMap<string, Node>,
  fallback: WikiNode,
  rootId: string,
): void {
  if (!node.references().some(({ id }) => removed.has(id))) return;
  const isKept = (id: string): boolean => !removed.has(id);
  const place = (id: string | undefined): string | undefined =>
    id === undefined || isKept(id) ? id : fallback.id;
  if (node instanceof Knowledge) {
    const { extracted_from } = node.attributes;
    const sources = readFields(node.frontmatter).sources?.map((source): CitedReference => {
      const cited = source.ref ? removed.get(source.ref) : undefined;
      if (!cited) return source;
      const { locator, url = cited instanceof Reference ? cited.attributes.url : undefined } =
        source;
      return {
        description: source.description || cited.title,
        ...(locator ? { locator } : {}),
        ...(url ? { url } : {}),
      };
    });
    const { references } = attributesOf({ sources });
    node.update({
      references,
      extracted_from: extracted_from && isKept(extracted_from) ? extracted_from : undefined,
    } as object);
  } else if (node instanceof Reference) {
    const category = place(node.attributes.category);
    node.update({ category: category === rootId ? undefined : category });
  } else if (node instanceof Message) {
    node.update({ based_on: node.attributes.based_on?.filter(isKept) });
  } else if (node instanceof Discussion) {
    node.update({ about: place(node.attributes.about)! });
    if (node instanceof Quiz) node.update({ asks: node.attributes.asks?.filter(isKept) });
    if (node instanceof EugeniaDiscussion) node.update({ scope: place(node.attributes.scope) });
  }
}

// ---------------------------------------------------------------------------
// Visibility
// ---------------------------------------------------------------------------

/** Writes the visibilities computed by `makePublicAssignments` / `makePrivateAssignments`. */
export async function applyVisibility(
  view: WikiView,
  assignments: ReadonlyMap<string, Visibility | undefined>,
  now?: Date,
): Promise<FileChange[]> {
  const pages = [...assignments].map(([id, visibility]) => ({
    page: getNode(view.tree, id),
    visibility,
  }));
  const roots = pages
    .filter(({ page }) => page.virtual)
    .map(({ page, visibility }) => rootFile(page, visibility ? { visibility } : {}, "", now));
  const changes = await changesOf(
    view.repository,
    () => {
      for (const { page, visibility } of pages)
        if (!page.virtual) found(view, page).update({ visibility });
    },
    now,
  );
  return [...roots, ...changes];
}
