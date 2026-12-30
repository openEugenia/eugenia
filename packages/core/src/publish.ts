/**
 * Publication: builds the files of the public repository from the private one. Only public pages
 * and public discussions are published. A private reference is published as its bibliographic record
 * only (title, kind, authors, date, URL), so that public knowledge can still cite it. Links and
 * references to anything else that is not published disappear; the personal files of the references,
 * the quizzes, the embeddings and the knowledge to extract are never published.
 */
import { Discussion, MarkdownDocument, Message, Section, type Node } from "@openeugenia/mood";
import { CONFIG_PATH, INDEX_JSON_PATH, serializePublicConfig } from "./config.ts";
import { Quiz } from "./classes.ts";
import type { WikiView } from "./operations.ts";
import { needsSummary, parseSummary } from "./summaries.ts";
import { gitBlobSha, joinPath, unlinkTargets, utf8 } from "./text.ts";
import { moodNode, SOURCE_INDEX_DIR, SUMMARY_FILE, type WikiNode, type WikiTree } from "./tree.ts";
import type { Problem, RepoFile } from "./types.ts";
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

/**
 * The only attributes of a private reference that are published. Its content, personal file, tags,
 * dates and any other key stay private.
 */
const RECORD = ["id", "type", "title", "kind", "category", "authors", "published_at", "url"];

/** True if a page is a private reference, published as its bibliographic record. */
export function isSourceRecord(node: WikiNode): boolean {
  return node.type === "reference" && !node.isPublic;
}

/** What is published, decided before any text is written: links and references depend on it. */
interface Selection {
  /** Published pages, sections, discussions and messages. */
  nodes: Set<Node>;
  /** Private references: their record only. */
  records: Set<Node>;
  /** Published files that are not nodes, and the folders of the nodes. */
  paths: Set<string>;
}

export async function buildPublication(
  view: WikiView,
  options: PublishOptions = {},
): Promise<Publication> {
  const { tree, config, repository } = view;
  const problems = blockingProblems(view);
  const files: PublishedFile[] = [];
  const stats: PublicationStats = {
    pages: 0,
    knowledge: 0,
    flashcards: 0,
    sources: 0,
    records: 0,
    attachments: 0,
    summaries: 0,
    discussions: 0,
    indexes: 0,
  };

  // The root of the library is a container: its page is only published if it is public.
  const pages = [...tree.nodes.values()].filter(
    (n) => n.isPublic && !n.virtual && (n.id !== tree.libraryId || n.visibility === "public"),
  );
  const selected: Selection = { nodes: new Set(), records: new Set(), paths: new Set() };
  const copies: RepoFile[] = [];
  const descriptions = new Map<string, string>();
  for (const page of pages) {
    const node = moodNode(view, page)!;
    selected.nodes.add(node);
    // The index of a public reference only says what its (public) text says.
    if (page.type === "reference" && page.sourceIndex) {
      for (const n of node.tree()) if (n instanceof Section) selected.nodes.add(n);
      const root = page.sourceIndex.root && repository.read(page.sourceIndex.root.path);
      if (root) descriptions.set(joinPath(page.path, SOURCE_INDEX_DIR, "index.md"), root);
      stats.indexes++;
    }
    const personal = page.file && joinPath(page.path, page.file);
    copies.push(...page.attachments.filter((file) => file.path !== personal));
    if (page.summaries.public) {
      const text = repository.read(page.summaries.public.path) ?? "";
      const found = publicSummaryProblems(tree, page, text);
      problems.push(...found);
      if (found.length > 0) continue;
      descriptions.set(joinPath(page.path, SUMMARY_FILE), text);
      stats.summaries++;
    } else if (needsSummary(tree, page, "public")) {
      problems.push({
        level: "warning",
        code: "missing-public-summary",
        message: `"${page.title}" has no public description (_summary.public.md).`,
        nodeId: page.id,
        path: page.path,
      });
    }
  }
  for (const page of tree.nodes.values()) {
    if (isSourceRecord(page)) selected.records.add(moodNode(view, page)!);
  }
  // Discussions: private by default; quizzes are never published.
  const discussions = repository.discussions.filter(
    (d) => d.visibility === "public" && !(d instanceof Quiz),
  );
  for (const discussion of discussions) for (const n of discussion.tree()) selected.nodes.add(n);

  for (const node of [...selected.nodes, ...selected.records]) selected.paths.add(node.path);
  for (const file of copies) selected.paths.add(file.path);
  for (const path of descriptions.keys()) selected.paths.add(path);

  for (const node of selected.nodes)
    files.push({
      path: joinPath(node.path, "index.md"),
      content: publishedNode(view, node, selected),
    });
  for (const node of selected.records)
    files.push({
      path: joinPath(node.path, "index.md"),
      content: publishedRecord(node, selected),
    });
  for (const [path, text] of descriptions)
    files.push({ path, content: withPublicLinks(text, path, selected) });
  for (const file of copies) files.push({ path: file.path, copyFrom: file.path, sha: file.sha });

  stats.pages = pages.length;
  stats.knowledge = pages.filter((n) => n.type === "knowledge").length;
  stats.flashcards = pages.filter((n) => n.type === "flashcard").length;
  stats.sources = pages.filter((n) => n.type === "reference").length;
  stats.records = selected.records.size;
  stats.attachments = copies.length;
  stats.discussions = discussions.length;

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
    // (An attached Markdown file is read like any other.)
    const text = repository.read(file.path);
    if (text !== undefined) texts.set(file.path, text);
  }
  const { now } = options;
  const index = buildIndex({ title: config.title, files: listed, texts, ...(now ? { now } : {}) });
  files.push({ path: INDEX_JSON_PATH, content: JSON.stringify(index, null, 2) + "\n" });

  return { files, index, problems, ok: !problems.some((p) => p.level === "error"), stats };
}

/** Problems that make it uncertain what is public. */
function blockingProblems({ tree, repository }: WikiView): Problem[] {
  const problems = tree.problems.filter((p) => p.code === "public-under-private");
  for (const problem of repository.validate()) {
    if (problem.code !== "duplicate-id" && problem.code !== "unreadable") continue;
    const node = repository.at(problem.path);
    const page = node && tree.byPath.get(node.path);
    if (!page || (problem.code === "unreadable" && !page.isPublic)) continue;
    const doubt =
      problem.code === "unreadable" ? " Uncertain visibility: publication refused." : "";
    problems.push({
      level: "error",
      code: problem.code,
      message: `${problem.path}: ${problem.message}${doubt}`,
      path: problem.path,
      nodeId: page.id,
    });
  }
  return problems;
}

function withPublicLinks(text: string, path: string, { paths }: Selection): string {
  return unlinkTargets(
    text,
    path,
    (target) => !paths.has(target) && !paths.has(target.replace(/\/?index\.md$/, "")),
  );
}

/** The file of a node, without what it says of nodes that are not published. */
function publishedNode(view: WikiView, node: Node, selected: Selection): string {
  const { repository, tree } = view;
  const path = joinPath(node.path, "index.md");
  const document = MarkdownDocument.parse(node.toString());
  const isPublished = (id: unknown): boolean => {
    const other = typeof id === "string" ? repository.get(id) : undefined;
    return other !== undefined && (selected.nodes.has(other) || selected.records.has(other));
  };
  const { references, based_on, about, scope, extracted_from, category } = document.data;
  const patch: Record<string, unknown> = {
    // The personal file of a reference: not even its name.
    file: undefined,
  };
  const keep = (key: string, value: unknown, isKept: boolean): void => {
    if (value !== undefined && !isKept) patch[key] = undefined;
  };
  // A reference filed in a private category is at the root, like one filed nowhere.
  keep("category", category, isPublished(category));
  keep("extracted_from", extracted_from, isPublished(extracted_from));
  keep("scope", scope, isPublished(scope));
  if (node instanceof Discussion && !isPublished(about)) {
    // A discussion is about something: here, the nearest page that everyone can see.
    const subject = repository.get(String(about));
    const place = subject?.ancestors().findLast((n) => selected.nodes.has(n));
    patch.about = place?.id ?? tree.rootId;
  }
  if (node instanceof Message && Array.isArray(based_on)) {
    const kept = based_on.filter(isPublished);
    patch.based_on = kept.length > 0 ? kept : undefined;
  }
  if (Array.isArray(references)) {
    const kept = references.flatMap((citation: unknown): unknown[] => {
      if (typeof citation === "string") return isPublished(citation) ? [citation] : [];
      const { reference, ...free } = citation as Record<string, unknown>;
      if (reference === undefined) return free.description || free.url ? [free] : [];
      return isPublished(reference) ? [citation] : [];
    });
    patch.references = kept.length > 0 ? kept : undefined;
  }
  const changed = Object.entries(patch).filter(([key]) => key in document.data);
  if (changed.length > 0) document.patch(Object.fromEntries(changed));
  document.body = withPublicLinks(document.body, path, selected);
  return document.toString();
}

function publishedRecord(node: Node, selected: Selection): string {
  const { data } = MarkdownDocument.parse(node.toString());
  const isPublic = [...selected.nodes].some((n) => n.id === data.category);
  const known = RECORD.filter(
    (key) => data[key] !== undefined && (key !== "category" || isPublic),
  ).map((key) => [key, data[key]]);
  return MarkdownDocument.create({
    ...Object.fromEntries(known),
    visibility: "private",
  }).toString();
}

/**
 * A public description must only depend on public pages. A private page is a leak (blocking
 * error); an unknown one (deleted since) sets the description aside without blocking the
 * publication. Without any problem, the description can be published.
 */
export function publicSummaryProblems(tree: WikiTree, node: WikiNode, text: string): Problem[] {
  const path = node.summaries.public!.path;
  const { error } = MarkdownDocument.parse(text);
  if (error)
    return [{ level: "error", code: "invalid-summary", message: error, path, nodeId: node.id }];
  return Object.keys(parseSummary(text).sources).flatMap((id): Problem[] => {
    const page = tree.nodes.get(id);
    if (page?.isPublic) return [];
    return [
      page
        ? {
            level: "error",
            code: "summary-leak",
            message: `The public description of "${node.title}" was generated from the private page "${page.title}": it will not be published until it is regenerated.`,
            nodeId: node.id,
            path,
          }
        : {
            level: "warning",
            code: "summary-unknown-source",
            message: `The public description of "${node.title}" cites a page that no longer exists: it is left out of the publication, regenerate it.`,
            nodeId: node.id,
            path,
          },
    ];
  });
}
