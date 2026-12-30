/**
 * `.notes/index.json` of the public repository: its files, and the text of those the app needs to
 * show the wiki. A visitor reads it in one request, then only the images and the documents.
 */
import type { RepoFile } from "./types.ts";

export const INDEX_FORMAT = "eugenia-index";
/** 5: the texts of the files, since a wiki is a MooD repository. */
export const INDEX_VERSION = 5;

export interface WikiIndex {
  format: typeof INDEX_FORMAT;
  version: number;
  generated: string;
  title: string;
  /** All published files, with their blob SHA (permanent client-side cache). */
  files: RepoFile[];
  /** Text of the Markdown files and of the configuration, by path. */
  texts: Record<string, string>;
}

/**
 * Index of an earlier version (it lists the files, not their texts): the wiki has the format 2 of
 * the files, and is converted when it is read.
 */
export type OldWikiIndex = Pick<WikiIndex, "format" | "version" | "files">;

export function isWikiIndex(value: unknown): value is WikiIndex | OldWikiIndex {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    v.format === INDEX_FORMAT &&
    Array.isArray(v.files) &&
    typeof v.version === "number" &&
    (v.version < INDEX_VERSION || (typeof v.texts === "object" && v.texts !== null))
  );
}

export function buildIndex(input: {
  title: string;
  files: readonly RepoFile[];
  texts: ReadonlyMap<string, string>;
  now?: Date;
}): WikiIndex {
  const byPath = ([a]: readonly [string, string], [b]: readonly [string, string]): number =>
    a.localeCompare(b);
  return {
    format: INDEX_FORMAT,
    version: INDEX_VERSION,
    generated: (input.now ?? new Date()).toISOString(),
    title: input.title,
    files: [...input.files].sort((a, b) => a.path.localeCompare(b.path)),
    texts: Object.fromEntries([...input.texts].sort(byPath)),
  };
}
