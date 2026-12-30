/** `eugenia migrate`: converts a wiki of an earlier version to the current format. */
import { resolve } from "node:path";
import { FORMAT, migrateWiki, validateWiki } from "@openeugenia/core";
import { loadDiskWiki, readFolder, writeChanges } from "../fs-source.ts";
import { bold, CliError, dim, green, reportProblems, yellow, type Logger } from "../output.ts";
import { run } from "../process.ts";

export interface MigrateOptions {
  dir: string;
  dryRun: boolean;
  /** Converts the wiki even if git cannot give back its current state. */
  force: boolean;
}

/** Why the current state of a folder could not be found again, or `null` if git has it. */
async function unsavedState(dir: string): Promise<string | null> {
  const status = ["status", "--porcelain", "--", "."];
  const { code, stdout } = await run("git", status, { cwd: dir, allowFailure: true });
  if (code !== 0) return "it is not in a git repository";
  return stdout.trim() === "" ? null : "it has changes that are not committed";
}

export async function migrateCommand(options: MigrateOptions, log: Logger): Promise<number> {
  const dir = resolve(options.dir);
  const { files, readText } = await readFolder(dir);
  const { needed, changes, notes } = await migrateWiki({ files: files.values(), readText });
  if (!needed) {
    log.info(green(`Nothing to convert: there is no wiki in an earlier format in ${dir}.`));
    return 0;
  }
  const count = (op: string): number => changes.filter((c) => c.op === op).length;
  const kept = new Set(changes.map((c) => (c.op === "copy" ? c.from : c.op === "write" && c.path)));
  const removed = changes.filter(({ op, path }) => op === "delete" && !kept.has(path));
  const summary = `${count("write")} file(s) to write, ${count("copy")} to move, ${removed.length} to remove`;
  log.info(bold(`Conversion to format ${FORMAT}: ${summary}.`));
  for (const note of notes) log.warn(`  ${yellow("check")} ${note}`);
  if (options.dryRun) {
    for (const change of changes) {
      if (change.op === "copy") log.info(`  move   ${change.from} → ${change.path}`);
      else if (change.op !== "delete") log.info(`  write  ${change.path}`);
    }
    for (const { path } of removed) log.info(`  remove ${path}`);
    return 0;
  }
  const unsaved = options.force ? null : await unsavedState(dir);
  if (unsaved)
    throw new CliError(
      `The folder is left as it is: ${unsaved}. Commit it first, to be able to go back (or use --force).`,
    );
  await writeChanges(dir, changes);
  const wiki = await loadDiskWiki(dir);
  reportProblems(log, validateWiki(wiki, wiki.configProblems));
  log.info(green(`The wiki is now in format ${FORMAT}.`));
  log.info(dim("Review the changes (git diff), then commit them."));
  return 0;
}
