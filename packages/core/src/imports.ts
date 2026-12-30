/**
 * Pages copied from someone else's public wiki, with all they contain and the references they cite.
 * A copy remembers its source: when the source changes, the update is offered, and the user chooses.
 * (See the imports of MooD.)
 */
import {
  MarkdownDocument,
  originOf,
  type Import,
  type ImportCheck,
  type ImportPlace,
  type ImportSource,
  type Node,
} from "@openeugenia/mood";
import { Reference } from "./classes.ts";
import type { WikiView } from "./operations.ts";
import { changesOf, OperationError, refreshed } from "./repository.ts";
import { getNode, moodNode, placementProblem, type WikiNode } from "./tree.ts";
import type { FileChange } from "./types.ts";
import { defaultVisibilityFor } from "./visibility.ts";

export interface PageImport extends Pick<Import, "problems"> {
  changes: FileChange[];
  /** The copy of the page that was asked for (of the first one, for several). */
  id: string;
  /** Pages and sections that were written. None: everything was already here. */
  count: number;
  /** Its new file. */
  file: string;
}

/** The pages that can be imported: a flashcard comes with its knowledge item. */
export const canBeImported = (page: WikiNode): boolean =>
  !page.virtual &&
  (page.type === "knowledge" ||
    page.type === "reference" ||
    (page.type === "category" && page.space === "wiki"));

/**
 * Copies a page of another wiki: a category or a knowledge item under `parentId`, a reference in the
 * library, filed under `parentId`. The references it cites come with it.
 */
export function importPage(
  view: WikiView,
  source: ImportSource,
  page: WikiNode,
  options: { parentId?: string; now?: Date } = {},
): Promise<PageImport> {
  const { tree } = view;
  const { parentId = tree.rootId, now } = options;
  if (!canBeImported(page)) throw new OperationError(`"${page.title}" cannot be imported.`);
  const isReference = page.type === "reference";
  const container = isReference ? tree.libraryId : parentId;
  const problem = placementProblem(tree, page, container);
  if (problem) throw new OperationError(problem);
  return kept(view, now, async () => {
    const place = placeIn(view, container);
    const found = await view.repository.import(source, page.indexPath, {
      ...place,
      cited: citedBy(view),
    });
    const { node, nodes } = found;
    if (isReference && nodes.includes(node) && parentId !== tree.rootId)
      node.update({ category: parentId } as Partial<Reference["attributes"]>);
    return [found];
  });
}

/** An imported page, and where its other version is: what `checkImports()` returns. */
export type ImportedPage = Pick<ImportCheck, "node" | "source">;

/** Replaces imported pages with what they are now in their source. */
export function updateImports(
  view: WikiView,
  pages: readonly ImportedPage[],
  now?: Date,
): Promise<PageImport> {
  return kept(view, now, async () => {
    const found: Import[] = [];
    for (const page of pages) {
      const options = { cited: citedBy(view) };
      found.push(await view.repository.updateImport(imported(view, page), sourceOf(page), options));
    }
    return found;
  });
}

/** Keeps an imported page as it is here: only the next change of its source will be offered. */
export function keepImport(view: WikiView, page: ImportedPage): Promise<FileChange[]> {
  return changesOf(view.repository, () =>
    view.repository.keepImport(imported(view, page), sourceOf(page)),
  );
}

/** Copies what the source of an imported page contains now, and that is not here. */
export function importAdded(
  view: WikiView,
  check: ImportedPage & Pick<ImportCheck, "theirs">,
  now?: Date,
): Promise<PageImport> {
  return kept(view, now, async () => [
    await view.repository.import(sourceOf(check), check.theirs?.path ?? "", {
      cited: citedBy(view),
    }),
  ]);
}

/**
 * Compares the imported pages with their sources. The sources are read first, so that the other
 * operations on the wiki do not wait for the network.
 */
export async function checkImports(
  view: WikiView,
  open: (repo: string) => Promise<ImportSource | undefined>,
): Promise<ImportCheck[]> {
  const { repository } = view;
  const repos = await refreshed(repository, () => importedRepos(view));
  const opened = new Map(
    await Promise.all(
      repos.map(async (repo) => {
        const reading = open(repo);
        await reading.catch(() => undefined); // told with each of its pages
        return [repo, reading] as const;
      }),
    ),
  );
  return refreshed(repository, () =>
    repository.checkImports(async (repo) => opened.get(repo) ?? open(repo)),
  );
}

/** The wikis that pages were imported from. */
export function importedRepos(view: Pick<WikiView, "repository">): string[] {
  const repos = view.repository.tree().map((node) => originOf(node)?.repo);
  return [...new Set(repos.filter((repo) => repo !== undefined))].sort();
}

/** What a page says, to compare two versions: its file, without what the app writes itself. */
export function versionText(file: string): string {
  const document = MarkdownDocument.parse(file);
  const hidden = ["id", "type", "type_version", "created_at", "modified_at", "imported_from"];
  document.patch(Object.fromEntries([...hidden, ...LOCAL].map((key) => [key, undefined])));
  return document.toString().replace(/^---\n---\n+/, "");
}

const LOCAL = [...Reference.local, "order"];

/** (The repository may have been read again since the page was checked.) */
function imported(view: WikiView, page: ImportedPage): Node {
  const node = view.repository.get(page.node.id);
  if (!node) throw new OperationError("This page is not in the repository any more.");
  return node;
}

function sourceOf({ node, source }: ImportedPage): ImportSource {
  if (!source) throw new OperationError(`The source of "${node.title}" does not exist any more.`);
  return source;
}

/** The references that the pages cite go to the library. */
const citedBy =
  (view: WikiView) =>
  (node: Node): ImportPlace | undefined =>
    node instanceof Reference ? placeIn(view, view.tree.libraryId) : undefined;

function placeIn(view: WikiView, id: string): ImportPlace {
  const page = getNode(view.tree, id);
  const parent = moodNode(view, page);
  if (parent) return { parent };
  // The folder of the library may have no page of its own.
  if (page.space === "library") return { folder: page.path };
  throw new OperationError(`"${page.title}" has no page yet: edit it first.`);
}

/** The files that an import changes. A new page is as private as one that the user creates. */
async function kept(
  view: WikiView,
  now: Date | undefined,
  run: () => Promise<Import[]>,
): Promise<PageImport> {
  let result: Omit<PageImport, "changes"> | undefined;
  const changes = await changesOf(
    view.repository,
    async () => {
      const before = new Set(view.repository.tree().map((n) => n.id));
      const found = await run();
      const nodes = found.flatMap((f) => f.nodes);
      const isPrivate =
        defaultVisibilityFor({ isPublic: true }, view.config.default_visibility) === "private";
      for (const copy of nodes) {
        const isTop = !copy.parent || !nodes.includes(copy.parent);
        if (isPrivate && isTop && !before.has(copy.id) && copy.visibility === "public")
          copy.update({ visibility: "private" });
      }
      const { node } = found[0]!;
      const problems = found.flatMap((f) => f.problems);
      result = { id: node.id, count: nodes.length, file: node.toString(), problems };
    },
    now,
  );
  return { changes, ...result! };
}
