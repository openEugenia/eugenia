/** A wiki on disk (local git repository or extracted folder). */
import { mkdir, readdir, readFile, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import {
  base64ToBytes,
  CONFIG_PATH,
  gitBlobSha,
  loadWiki,
  needsMigration,
  readContents,
  refreshed,
  type FileChange,
  type LoadedWiki,
  type RepoFile,
} from "@openeugenia/core";
import { CliError } from "./output.ts";

const IGNORED_DIRS = new Set([".git", "node_modules"]);

export interface DiskWiki extends LoadedWiki {
  dir: string;
  /** Writes changes in the folder, then reads the wiki they make. */
  apply(changes: readonly FileChange[]): Promise<void>;
}

/** Recursive list of files, as POSIX paths relative to the folder. */
export async function listFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (current: string): Promise<void> => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name)) await walk(full);
      } else if (entry.isFile()) {
        out.push(relative(dir, full).split(sep).join("/"));
      }
    }
  };
  await walk(dir);
  return out.sort();
}

export async function repoFiles(dir: string): Promise<RepoFile[]> {
  const paths = await listFiles(dir);
  return Promise.all(
    paths.map(async (path) => {
      const bytes = await readFile(join(dir, path));
      return { path, sha: await gitBlobSha(bytes), size: bytes.byteLength };
    }),
  );
}

/** The files of a wiki and how to read them; a file is only read once. */
export async function readFolder(dir: string): Promise<{
  files: Map<string, RepoFile>;
  readText(path: string): Promise<string>;
  forget(path: string): void;
}> {
  const info = await stat(dir).catch(() => null);
  if (!info?.isDirectory()) throw new CliError(`Folder not found: ${dir}`);
  const files = new Map((await repoFiles(dir)).map((file) => [file.path, file]));
  const cache = new Map<string, string>();
  return {
    files,
    async readText(path) {
      const text = cache.get(path) ?? (await readFile(join(dir, path), "utf8"));
      cache.set(path, text);
      return text;
    },
    forget: (path) => void cache.delete(path),
  };
}

/** Writes changes in a folder. The files to copy are those from before the changes. */
export async function writeChanges(dir: string, changes: readonly FileChange[]): Promise<void> {
  const contents = new Map<string, string | Uint8Array>();
  for (const change of changes) {
    if (change.op === "write") contents.set(change.path, change.content);
    else if (change.op === "write-binary") contents.set(change.path, base64ToBytes(change.base64));
    else if (change.op === "copy")
      contents.set(change.path, await readFile(join(dir, change.from)));
  }
  for (const [path, content] of contents) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  for (const { op, path } of changes) {
    if (op !== "delete" || contents.has(path)) continue;
    await rm(join(dir, path), { force: true });
    // Git does not know empty folders.
    for (let at = dirname(path); at !== "."; at = dirname(at))
      if (
        !(await rmdir(join(dir, at)).then(
          () => true,
          () => false,
        ))
      )
        break;
  }
}

export async function loadDiskWiki(dir: string): Promise<DiskWiki> {
  const { files, readText, forget } = await readFolder(dir);
  const config = files.has(CONFIG_PATH) ? await readText(CONFIG_PATH) : undefined;
  if (needsMigration(config, files.keys()))
    throw new CliError(
      "This wiki is in an earlier format. Convert it with `eugenia migrate`, or in the app.",
    );
  const wiki: LoadedWiki = await loadWiki({ files: files.values(), readText });
  return Object.assign(wiki, {
    dir,
    async apply(changes: readonly FileChange[]) {
      await writeChanges(dir, changes);
      for (const { op, path } of changes) {
        forget(path);
        const bytes = op === "delete" ? null : await readFile(join(dir, path));
        if (bytes) wiki.files.set(path, { path, sha: await gitBlobSha(bytes), size: bytes.length });
        else if (!changes.some((c) => c.op !== "delete" && c.path === path))
          wiki.files.delete(path);
      }
      const contents = await refreshed(wiki.repository, () =>
        readContents(wiki.repository, wiki.config, wiki.files),
      );
      Object.assign(wiki, contents);
    },
  });
}
