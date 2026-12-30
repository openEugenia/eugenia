/**
 * A wiki is a MooD repository. This module opens it on the files of a working copy, and turns what
 * an operation changes in it into changes of files, that the caller saves (in one commit).
 */
import { MoodError, Repository, type FileStore, type ImportSource } from "@openeugenia/mood";
import { bytesToBase64 } from "@openeugenia/mood/text";
import { classes } from "./classes.ts";
import type { WikiConfig } from "./config.ts";
import type { FileChange, RepoFile } from "./types.ts";
import { utf8 } from "./text.ts";

/** The files of a working copy: `files` may change, the repository is then refreshed. */
export interface WikiFiles {
  readonly files: ReadonlyMap<string, RepoFile>;
  readText(path: string): Promise<string>;
  /** For the files that are not text: the pictures shown in the graph. */
  readBytes?(path: string): Promise<Uint8Array>;
}

export class OperationError extends Error {
  override name = "OperationError";
}

const readOnly = (): never => {
  throw new Error("The changes of a wiki are saved by its working copy.");
};

const storeOf = (wiki: WikiFiles): FileStore => ({
  list: async () => [...wiki.files.keys()],
  read: (path) => wiki.readText(path),
  readBytes: async (path) => (await wiki.readBytes?.(path)) ?? utf8(await wiki.readText(path)),
  stamp: (path) => wiki.files.get(path)?.sha,
  write: readOnly,
  writeBytes: readOnly,
  move: readOnly,
  remove: readOnly,
});

/** The files of someone else's wiki, to import some of its pages. `repo` is its address. */
export const importSource = (repo: string, wiki: WikiFiles): ImportSource => ({
  repo,
  store: storeOf(wiki),
});

/** What an operation needs besides the repository: its files, its date, and its turn. */
interface Session {
  wiki: WikiFiles;
  now: (() => Date) | undefined;
  last: Promise<unknown>;
}
const sessions = new WeakMap<Repository, Session>();

export async function openRepository(
  wiki: WikiFiles,
  config: Pick<WikiConfig, "discussions">,
): Promise<Repository> {
  const session: Session = { wiki, now: undefined, last: Promise.resolve() };
  const repository = await Repository.open(storeOf(wiki), {
    classes,
    discussionsFolder: config.discussions,
    now: () => session.now?.() ?? new Date(),
  });
  sessions.set(repository, session);
  return repository;
}

/** Runs `use` when the operations that already started are over. */
function inTurn<T>(repository: Repository, use: (session: Session) => Promise<T>): Promise<T> {
  const session = sessions.get(repository);
  if (!session) throw new Error("This repository was not opened by Eugenia.");
  const result = session.last.then(() => use(session));
  session.last = result.catch(() => undefined);
  return result;
}

/** Reads the files that changed in the working copy, then `read`s the repository. */
export function refreshed<T>(repository: Repository, read: () => T | Promise<T>): Promise<T> {
  return inTurn(repository, async () => {
    await repository.refresh({ discard: true });
    return read();
  });
}

/**
 * Applies an operation to the repository and returns the files it changes. Nothing is kept in the
 * repository: it follows the working copy, once the caller has saved the changes there.
 */
export function changesOf(
  repository: Repository,
  operation: () => unknown,
  now?: Date | (() => Date),
): Promise<FileChange[]> {
  return inTurn(repository, async (session) => {
    session.now = now instanceof Date ? () => now : now;
    try {
      const changes = await repository.preview(operation);
      return changes.flatMap((change): FileChange[] => {
        if (change.op === "write")
          return [{ op: "write", path: change.path, content: change.text }];
        if (change.op === "write-bytes")
          return [{ op: "write-binary", path: change.path, base64: bytesToBase64(change.bytes) }];
        if (change.op === "delete") return [change];
        const { from, to: path } = change;
        const { sha } = session.wiki.files.get(from)!;
        return [
          { op: "copy", path, from, sha },
          { op: "delete", path: from },
        ];
      });
    } catch (error) {
      throw error instanceof MoodError ? new OperationError(error.message) : error;
    } finally {
      session.now = undefined;
    }
  });
}
