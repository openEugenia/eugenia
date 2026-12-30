/** Links between the pages, as the app shows them. */
import { dirname, extname, internalLinks, type ResolvedLink } from "./text.ts";
import { nodeForPath, type WikiNode, type WikiTree } from "./tree.ts";

/** Page targeted by a resolved link, if it is one. */
export function linkedNode(tree: WikiTree, target: ResolvedLink): WikiNode | undefined {
  const node = nodeForPath(tree, target.path);
  if (node) return node;
  // Link to a folder without extension (e.g. `../lilith`).
  if (extname(target.path) === "") return tree.byPath.get(target.path);
  return undefined;
}

/**
 * Backlinks: for each page, the pages that link to it.
 * `contents` maps the path of an `index.md` to its content.
 */
export function buildBacklinks(
  tree: WikiTree,
  contents: ReadonlyMap<string, string>,
): Map<string, string[]> {
  const backlinks = new Map<string, string[]>();
  for (const [path, content] of contents) {
    const node = tree.byPath.get(dirname(path));
    if (!node) continue;
    const linked = new Set(internalLinks(content, path).map((link) => linkedNode(tree, link)?.id));
    for (const id of linked) {
      if (id && id !== node.id) backlinks.set(id, [...(backlinks.get(id) ?? []), node.id]);
    }
  }
  return backlinks;
}
