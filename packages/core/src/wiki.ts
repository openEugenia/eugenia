/** Loads a wiki from a list of files and a reader, and computes what the app shows of it. */
import type { Discussion, Repository } from "@openeugenia/mood";
import { CONFIG_PATH, parseConfig, type WikiConfig } from "./config.ts";
import {
  discussionDocument,
  discussionMetaOf,
  quizEvents,
  threadOf,
  type DiscussionMeta,
  type QuizEvent,
  type ThreadMessage,
} from "./discussion.ts";
import type { WikiView } from "./operations.ts";
import { openRepository } from "./repository.ts";
import { parseSummary, type SummaryDocument } from "./summaries.ts";
import { joinPath } from "./text.ts";
import { buildTree, type WikiTree } from "./tree.ts";
import type { RepoFile, TextReader } from "./types.ts";

/** What is computed from the files of a wiki. */
export interface WikiContents {
  tree: WikiTree;
  /** Descriptions, by path. */
  summaries: Map<string, SummaryDocument>;
  /** What the lists say of the discussions, by path. */
  discussions: Map<string, DiscussionMeta>;
  /** The messages of each discussion (not of the quizzes), by its path, as a tree. */
  threads: Map<string, ThreadMessage[]>;
  /** Evaluations of all the quizzes. */
  quizEvents: QuizEvent[];
}

interface ReadDiscussion {
  read: string;
  meta: DiscussionMeta;
  events: QuizEvent[];
  thread: ThreadMessage[];
}

/** A discussion is only read again when one of its messages changes. */
const known = new WeakMap<Discussion, ReadDiscussion>();

function readDiscussion(node: Discussion): ReadDiscussion {
  const read = node.tree().join("\0");
  const before = known.get(node);
  if (before?.read === read) return before;
  const doc = discussionDocument(node);
  const isQuiz = doc.fields.kind === "quiz";
  const discussion: ReadDiscussion = {
    read,
    meta: discussionMetaOf(doc),
    events: quizEvents(doc),
    thread: isQuiz ? [] : threadOf(doc),
  };
  known.set(node, discussion);
  return discussion;
}

export function readContents(
  repository: Repository,
  config: WikiConfig,
  files: ReadonlyMap<string, RepoFile>,
): WikiContents {
  const tree = buildTree({ config, files, repository });
  const summaries = new Map<string, SummaryDocument>();
  for (const node of tree.nodes.values()) {
    for (const file of [node.summaries.private, node.summaries.public]) {
      const text = file && repository.read(file.path);
      if (text !== undefined) summaries.set(file!.path, parseSummary(text));
    }
  }
  const discussions = new Map<string, DiscussionMeta>();
  const threads = new Map<string, ThreadMessage[]>();
  const events: QuizEvent[] = [];
  const nodes = new Map(repository.discussions.map((d) => [joinPath(d.path, "index.md"), d]));
  for (const { path } of tree.discussions) {
    const { meta, thread, events: own } = readDiscussion(nodes.get(path)!);
    discussions.set(path, meta);
    if (thread.length > 0) threads.set(path, thread);
    for (const event of own) events.push({ ...event, source: path });
  }
  return { tree, summaries, discussions, threads, quizEvents: events };
}

export interface LoadedWiki extends WikiContents, WikiView {
  configProblems: string[];
  files: Map<string, RepoFile>;
}

export async function loadWiki(source: {
  files: Iterable<RepoFile>;
  readText: TextReader;
}): Promise<LoadedWiki> {
  const files = new Map([...source.files].map((file) => [file.path, file]));
  const readText: TextReader = (path) => source.readText(path);
  const { config, problems: configProblems } = parseConfig(
    files.has(CONFIG_PATH) ? await readText(CONFIG_PATH) : undefined,
  );
  const repository = await openRepository({ files, readText }, config);
  const contents = readContents(repository, config, files);
  return { config, configProblems, files, repository, readText, ...contents };
}
