/**
 * Publication: builds the files of the public repository from the private one. MooD selects what is
 * public (see `classes.ts` for what is special about the pages of a wiki): this module adds the
 * configuration, the README and the index that the app reads.
 *
 * Every private reference is published as its bibliographic record only (title, kind, authors, date,
 * URL), so that public knowledge can still cite it.
 */
import { Discussion, Reference, type Node, type Problem as NodeProblem } from "@openeugenia/mood";
import { Flashcard, Knowledge } from "./classes.ts";
import { CONFIG_PATH, INDEX_JSON_PATH, serializePublicConfig } from "./config.ts";
import type { WikiView } from "./operations.ts";
import { needsSummary } from "./summaries.ts";
import { basename, dirname, gitBlobSha, isUnder, utf8 } from "./text.ts";
import { SOURCE_INDEX_DIR, spaceOf, SUMMARY_FILE } from "./tree.ts";
import type { Problem, RepoFile } from "./types.ts";
import { hasErrors } from "./validate.ts";
import { buildIndex, type WikiIndex } from "./wiki-index.ts";

export type PublishedFile =
  { path: string; content: string } | { path: string; copyFrom: string; sha: string };

export interface PublishOptions {
  /** Private repository to declare in the public configuration (`owner/name`). */
  privateRepo?: string;
  /** Target public repository, for the generated README. */
  publicRepo?: string;
  /** URL of the application. */
  appUrl?: string;
  now?: Date;
}

export interface PublicationStats {
  pages: number;
  knowledge: number;
  flashcards: number;
  sources: number;
  /** Private references published as their bibliographic record only. */
  records: number;
  attachments: number;
  summaries: number;
  discussions: number;
  /** Indexes of public references (`_index/`). */
  indexes: number;
}

export interface Publication {
  /** Only the generated files if an error blocks the publication. */
  files: PublishedFile[];
  index: WikiIndex;
  problems: Problem[];
  /** False if an error blocks the publication. */
  ok: boolean;
  stats: PublicationStats;
}

export const DEFAULT_APP_URL = "https://openeugenia.github.io/eugenia/";

function publicReadme(title: string, publicRepo: string | undefined, appUrl: string): string {
  const link = publicRepo ? `${appUrl}?repo=${publicRepo}` : appUrl;
  return [
    `# ${title}`,
    "",
    "This repository holds the **public** part of an [Eugenia](https://github.com/openEugenia/eugenia) personal knowledge wiki.",
    "",
    `Browse it here: <${link}>`,
    "",
    "It is generated automatically on every publication: do not edit it by hand, your changes would be overwritten.",
    "",
  ].join("\n");
}

export async function buildPublication(
  view: WikiView,
  options: PublishOptions = {},
): Promise<Publication> {
  const { tree, config, repository } = view;
  // The repository may have other files, that Eugenia does not read.
  const isInWiki = ({ path }: Node): boolean =>
    spaceOf(config, path) !== null || isUnder(config.discussions, path);
  const published = repository.publication({
    scope: { tree: () => repository.tree().filter(isInWiki) },
    records: "all",
  });
  const problems = [
    ...tree.problems.filter((p) => p.code === "public-under-private"),
    ...published.problems.filter((p) => p.code !== "public-under-private").map(problemOf(view)),
  ];
  for (const page of tree.nodes.values())
    if (!page.summaries.public && needsSummary(tree, page, "public"))
      problems.push({
        level: "warning",
        code: "missing-public-summary",
        message: `"${page.title}" has no public description (_summary.public.md).`,
        nodeId: page.id,
        path: page.path,
      });
  const ok = !hasErrors(problems);

  const files: PublishedFile[] = (ok ? published.files : []).map(({ path, text }) =>
    text === undefined
      ? { path, copyFrom: path, sha: view.files.get(path)!.sha }
      : { path, content: text },
  );
  const nodes = [...published.nodes];
  const count = (test: (path: string) => boolean): number =>
    files.filter((f) => test(f.path)).length;
  const isIndex = (path: string): boolean => path.endsWith(`/${SOURCE_INDEX_DIR}/index.md`);
  const isDescription = (path: string): boolean => basename(path) === SUMMARY_FILE;
  const stats: PublicationStats = {
    pages: nodes.filter((n) => tree.byPath.has(n.path)).length,
    knowledge: nodes.filter((n) => n instanceof Knowledge).length,
    flashcards: nodes.filter((n) => n instanceof Flashcard).length,
    sources: nodes.filter((n) => n instanceof Reference).length,
    records: published.records.size,
    attachments: count((p) => !repository.at(p) && !isIndex(p) && !isDescription(p)),
    summaries: count(isDescription),
    discussions: nodes.filter((n) => n instanceof Discussion).length,
    indexes: count(isIndex),
  };

  files.push({
    path: CONFIG_PATH,
    content: serializePublicConfig(config, options.privateRepo ?? config.private_repo),
  });
  const appUrl = options.appUrl ?? DEFAULT_APP_URL;
  files.push({
    path: "README.md",
    content: publicReadme(config.title, options.publicRepo, appUrl),
  });

  const listed: RepoFile[] = [];
  const texts = new Map<string, string>();
  for (const file of files) {
    if ("content" in file) {
      const size = utf8(file.content).byteLength;
      listed.push({ path: file.path, sha: await gitBlobSha(file.content), size });
      texts.set(file.path, file.content);
      continue;
    }
    const size = view.files.get(file.copyFrom)?.size;
    listed.push({ path: file.path, sha: file.sha, ...(size === undefined ? {} : { size }) });
  }
  const { now } = options;
  const index = buildIndex({ title: config.title, files: listed, texts, ...(now ? { now } : {}) });
  files.push({ path: INDEX_JSON_PATH, content: JSON.stringify(index, null, 2) + "\n" });

  return { files, index, problems, ok, stats };
}

/** A problem that MooD found, with the page that it is about. */
const problemOf =
  ({ repository }: Pick<WikiView, "repository">) =>
  ({ level, code, message, path }: NodeProblem): Problem => {
    const node = repository.at(path) ?? repository.at(dirname(path));
    return {
      level,
      code,
      message: `"${node?.title || path}": ${message}`,
      path,
      ...(node?.id ? { nodeId: node.id } : {}),
    };
  };
