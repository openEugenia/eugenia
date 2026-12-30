/**
 * Working copy of a wiki in the browser: remote snapshot, pending changes, content caches
 * (memory and IndexedDB, addressed by SHA), the MooD repository its files make, and derived state
 * (tree, descriptions, mastery).
 */
import {
  basename,
  buildHierarchy,
  CONFIG_PATH,
  dirname,
  discussionNodes,
  migrateWiki,
  needsMigration,
  nodeForPath,
  openRepository,
  pageById,
  parseConfig,
  PROMPTS_DIR,
  readContents,
  refreshed,
  replayMastery,
  spaceOf,
  spaceRootPath,
  summaryStates,
  type CardState,
  type DiscussionMeta,
  type Hierarchy,
  type Migration,
  type QuizEvent,
  type RepoFile,
  type SummaryDocument,
  type SummaryStatus,
  type ThreadMessage,
  type WikiConfig,
  type WikiTree,
  type WikiView,
} from "@openeugenia/core";
import type { Repository } from "@openeugenia/mood";
import { isPromptName, type PromptOverrides } from "@openeugenia/ai/prompts";
import { textFiles, type Backend } from "./backend.ts";
import { getBlobs, putBlobs, type Snapshot } from "./db.ts";
import { workingFiles, type PendingState } from "./pending.ts";

/** Discussion of the discussions folder, with its metadata. */
export interface DiscussionEntry {
  path: string;
  meta: DiscussionMeta;
}

export interface Derived {
  config: WikiConfig;
  configProblems: string[];
  files: Map<string, RepoFile>;
  tree: WikiTree;
  summaries: Map<string, SummaryDocument>;
  /** All discussions (questions, quizzes, quick notes), from newest to oldest. */
  discussions: DiscussionEntry[];
  /** Discussions attached to each page (originating page or scope). */
  discussionsByNode: Map<string, DiscussionEntry[]>;
  /** Discussion by identifier (knowledge extracted from a discussion). */
  discussionById: Map<string, DiscussionEntry>;
  /** The messages of each discussion (not of the quizzes), by its path, as a tree. */
  threads: Map<string, ThreadMessage[]>;
  /**
   * Common hierarchy: references filed in the categories of the wiki, discussions placed under the
   * page they were started from.
   */
  hierarchy: Hierarchy;
  /** Knowledge items that cite each reference, or were extracted from it. */
  knowledgeBySource: Map<string, string[]>;
  quizEvents: QuizEvent[];
  mastery: Map<string, CardState>;
  summaryStates: { private: Map<string, SummaryStatus>; public: Map<string, SummaryStatus> };
  /** Nodes with unsynchronized changes. */
  pendingNodes: Set<string>;
  prompts: PromptOverrides;
  /** The repository does not contain a wiki yet. */
  empty: boolean;
}

const textDecoder = new TextDecoder();

export class Workspace implements WikiView {
  private texts = new Map<string, string>();
  private filesCache: Map<string, RepoFile> | null = null;
  /** The nodes of the files, and the folder of its discussions. */
  private opened: { repository: Repository; discussions: string } | null = null;
  derived: Derived | null = null;

  constructor(
    readonly key: string,
    public snapshot: Snapshot,
    public pending: PendingState,
    readonly backend: Backend,
    private readonly persist = true,
  ) {
    this.keepTexts(snapshot);
  }

  /** The texts that come with the list of the files (public wiki). */
  private keepTexts({ files, texts }: Snapshot): void {
    if (!texts) return;
    for (const { path, sha } of files) {
      const text = texts[path];
      if (text !== undefined) this.texts.set(sha, text);
    }
  }

  get mode(): "owner" | "anonymous" {
    return this.snapshot.mode;
  }

  /** Replaces the snapshot or the pending state (invalidates the working view). */
  update(snapshot: Snapshot, pending: PendingState): void {
    this.snapshot = snapshot;
    this.pending = pending;
    this.filesCache = null;
    this.keepTexts(snapshot);
  }

  get files(): Map<string, RepoFile> {
    this.filesCache ??= workingFiles(this.snapshot.files, this.pending);
    return this.filesCache;
  }

  get config(): WikiConfig {
    return this.derived?.config ?? parseConfig(null).config;
  }

  get tree(): WikiTree {
    if (!this.derived) throw new Error("Wiki not loaded.");
    return this.derived.tree;
  }

  get repository(): Repository {
    if (!this.opened) throw new Error("Wiki not loaded.");
    return this.opened.repository;
  }

  /** Content known without network (in memory), or `undefined`. */
  peekText(path: string): string | undefined {
    const change = this.pending.changes[path];
    if (change?.kind === "write" && change.content !== undefined) return change.content;
    const file = this.files.get(path);
    return file ? this.texts.get(file.sha) : undefined;
  }

  async readText(path: string): Promise<string> {
    const change = this.pending.changes[path];
    if (change?.kind === "write") {
      if (change.content !== undefined) return change.content;
      if (change.base64 !== undefined)
        return textDecoder.decode(Uint8Array.from(atob(change.base64), (c) => c.charCodeAt(0)));
    }
    const file = this.files.get(path);
    if (!file) throw new Error(`File not found: ${path}`);
    const cached = this.texts.get(file.sha);
    if (cached !== undefined) return cached;
    await this.prefetch([file]);
    const text = this.texts.get(file.sha);
    if (text === undefined) throw new Error(`Content unavailable offline: ${path}`);
    return text;
  }

  /** Loads the missing contents in a batch: memory, then IndexedDB, then network. */
  async prefetch(files: Iterable<RepoFile>): Promise<void> {
    const missing = new Map<string, RepoFile>();
    for (const file of files) {
      if (!this.texts.has(file.sha) && !this.pendingContent(file.path)) missing.set(file.sha, file);
    }
    if (missing.size === 0) return;
    if (this.persist) {
      const stored = await getBlobs(this.key, [...missing.keys()]).catch(
        () => new Map<string, string>(),
      );
      for (const [sha, content] of stored) {
        this.texts.set(sha, content);
        missing.delete(sha);
      }
    }
    if (missing.size === 0) return;
    const fetched = await this.backend.readBlobs([...missing.values()].map((f) => this.stored(f)));
    for (const [sha, content] of fetched) this.texts.set(sha, content);
    if (this.persist) await putBlobs(this.key, fetched).catch(() => undefined);
  }

  /** The file as it is in the repository read: a converted wiki may show it elsewhere. */
  private stored(file: RepoFile): RepoFile {
    const path = this.snapshot.origins?.[file.path];
    return path === undefined ? file : { ...file, path };
  }

  /** Address of a file that the browser can load by itself (public wiki). */
  directUrl(path: string): string | undefined {
    if (this.pending.changes[path]) return undefined;
    return this.backend.directUrl?.(this.snapshot.origins?.[path] ?? path);
  }

  /** Remembers known contents (after a commit, for example). */
  async remember(contents: ReadonlyMap<string, string>): Promise<void> {
    for (const [sha, content] of contents) this.texts.set(sha, content);
    if (this.persist) await putBlobs(this.key, contents).catch(() => undefined);
  }

  private pendingContent(path: string): boolean {
    const change = this.pending.changes[path];
    return change?.kind === "write";
  }

  async readBinary(path: string): Promise<Blob> {
    const change = this.pending.changes[path];
    if (change?.kind === "write" && change.base64 !== undefined) {
      const bytes = Uint8Array.from(atob(change.base64), (c) => c.charCodeAt(0));
      return new Blob([bytes]);
    }
    if (change?.kind === "write" && change.content !== undefined) return new Blob([change.content]);
    const file = this.files.get(path);
    if (!file) throw new Error(`File not found: ${path}`);
    return this.backend.readBinary(this.stored(file));
  }

  async readBytes(path: string): Promise<Uint8Array> {
    return new Uint8Array(await (await this.readBinary(path)).arrayBuffer());
  }

  private async readConfig(): Promise<string | undefined> {
    return this.files.has(CONFIG_PATH) ? this.readText(CONFIG_PATH) : undefined;
  }

  /** The conversion of a wiki written by an earlier version, or `null` if it needs none. */
  async conversion(): Promise<Migration | null> {
    const { files } = this;
    if (!needsMigration(await this.readConfig(), files.keys())) return null;
    await this.prefetch(textFiles(files.values()));
    return migrateWiki({ files: files.values(), readText: (path) => this.readText(path) });
  }

  /** Recomputes the derived state from the working view. */
  async derive(): Promise<Derived> {
    const { config, problems } = parseConfig(await this.readConfig());
    const owner = this.mode === "owner";
    await this.prefetch(
      [...this.files.values()].filter(
        (f) => f.path.endsWith(".md") || dirname(f.path) === PROMPTS_DIR,
      ),
    );
    if (this.opened?.discussions !== config.discussions) {
      const repository = await openRepository(this, config);
      this.opened = { repository, discussions: config.discussions };
    }
    const { repository } = this.opened;
    // Nothing else reads or changes the repository in the meantime.
    const { files, contents, states } = await refreshed(repository, async () => {
      const { files } = this;
      const contents = readContents(repository, config, files);
      const view = { tree: contents.tree, repository };
      const states = {
        private: owner ? await summaryStates(view, "private") : new Map<string, SummaryStatus>(),
        public: await summaryStates(view, "public"),
      };
      return { files, contents, states };
    });
    const { tree, summaries, threads, quizEvents } = contents;
    const discussions = [...contents.discussions].map(([path, meta]) => ({ path, meta }));
    const discussionsByNode = new Map<string, DiscussionEntry[]>();
    const discussionById = new Map<string, DiscussionEntry>();
    for (const entry of discussions) {
      if (entry.meta.id) discussionById.set(entry.meta.id, entry);
      const pages = discussionNodes(entry.meta).map((id) => pageById(tree, id)?.id ?? id);
      for (const id of new Set(pages)) {
        discussionsByNode.set(id, [...(discussionsByNode.get(id) ?? []), entry]);
      }
    }
    const knowledgeBySource = new Map<string, string[]>();
    for (const node of tree.nodes.values()) {
      if (node.type !== "knowledge") continue;
      const sources = new Set(node.refs);
      if (node.extractedFrom) sources.add(node.extractedFrom);
      for (const id of sources) {
        knowledgeBySource.set(id, [...(knowledgeBySource.get(id) ?? []), node.id]);
      }
    }

    const cards = [...tree.nodes.values()]
      .filter((n) => n.type === "flashcard")
      .map((n) => (n.created ? { id: n.id, created: n.created } : { id: n.id }));
    const mastery = replayMastery(cards, quizEvents, config.mastery);

    const pendingNodes = new Set<string>();
    for (const path of Object.keys(this.pending.changes)) {
      const space = spaceOf(config, path);
      if (!space) continue;
      const spaceRoot = spaceRootPath(config, space);
      let dir = dirname(path);
      for (;;) {
        const node = nodeForPath(tree, `${dir}/index.md`) ?? tree.byPath.get(dir);
        if (node) {
          pendingNodes.add(node.id);
          break;
        }
        if (dir === spaceRoot || dir === "") break;
        dir = dirname(dir);
      }
    }

    const prompts: PromptOverrides = {};
    for (const path of files.keys()) {
      if (dirname(path) !== PROMPTS_DIR || !path.endsWith(".md")) continue;
      const name = basename(path).slice(0, -3);
      const text = this.peekText(path);
      if (isPromptName(name) && text !== undefined) prompts[name] = text;
    }

    this.derived = {
      config,
      configProblems: problems,
      files,
      tree,
      summaries,
      discussions,
      discussionsByNode,
      discussionById,
      threads,
      hierarchy: buildHierarchy(tree, discussions),
      knowledgeBySource,
      quizEvents,
      mastery,
      summaryStates: states,
      pendingNodes,
      prompts,
      empty: !files.has(CONFIG_PATH) && [...tree.nodes.values()].every((n) => n.virtual),
    };
    return this.derived;
  }
}
