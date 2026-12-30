/**
 * Pages imported from the public wikis of others: how these wikis are read. Nothing of them is kept
 * on the device, apart from the pages that the user copies into their own wiki.
 */
import { importSource } from "@openeugenia/core";
import type { ImportSource } from "@openeugenia/mood";
import { AnonymousBackend, NoWikiError } from "./backend.ts";
import { emptyPending } from "./pending.ts";
import { parseRepo, repoKey, repoLabel, type RepoRef } from "./repo.ts";
import { parseAddress, parseUrl, routeNodeId } from "./router.ts";
import { Workspace } from "./workspace.ts";

/** What the user gives: a repository, and a page when it is the address of one in the app. */
export function parseWikiAddress(input: string): { ref: RepoRef; id?: string } | null {
  const ref = parseRepo(input);
  if (!ref) return null;
  try {
    const { search, hash } = new URL(input.trim());
    const id = routeNodeId(hash.startsWith("#/") ? parseAddress(hash) : parseUrl(search));
    return id ? { ref, id } : { ref };
  } catch {
    return { ref }; // `owner/name`
  }
}

/** The address kept in the pages imported from a wiki. */
export const wikiUrl = (ref: RepoRef): string => `https://github.com/${repoLabel(ref)}`;

/** The public part of a wiki, to read only. */
async function readPublicWiki(ref: RepoRef): Promise<Workspace> {
  const backend = new AnonymousBackend(ref);
  const snapshot = await backend.fetchSnapshot();
  return new Workspace(repoKey(ref), snapshot, emptyPending(), backend, false);
}

/** The same, with its pages: to choose one. */
export async function openPublicWiki(ref: RepoRef): Promise<Workspace> {
  const wiki = await readPublicWiki(ref);
  await wiki.derive();
  return wiki;
}

/** The wiki that pages were imported from, as it is now; `undefined` if it does not exist now. */
export async function sourceAt(repo: string): Promise<ImportSource | undefined> {
  const ref = repo.startsWith("https://github.com/") ? parseRepo(repo) : null;
  if (!ref) throw new Error("Eugenia only reads wikis on GitHub.");
  try {
    return importSource(repo, await readPublicWiki(ref));
  } catch (error) {
    if (error instanceof NoWikiError) return undefined;
    throw error;
  }
}
