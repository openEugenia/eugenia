/**
 * `eugenia embed`: computes the missing or stale embeddings, for the app's search by meaning
 * across the common hierarchy: pages, sections of the reference indexes and messages of the
 * discussions. Each has its `_embedding.json`, never published.
 */
import { resolve } from "node:path";
import {
  buildHierarchy,
  descendants,
  discussionInBranch,
  embeddingChanges,
  isInBranch,
  vectorItems,
  type WikiNode,
} from "@openeugenia/core";
import { AiError, embedTexts } from "@openeugenia/mood";
import {
  createProvider,
  DEFAULT_EMBEDDING_MODEL,
  DEFAULT_MISTRAL_URL,
  embedderOf,
  isLocalUrl,
  type AIProvider,
  type ProviderConfig,
} from "@openeugenia/ai";
import { loadDiskWiki } from "../fs-source.ts";
import { bold, CliError, dim, green, yellow, type Logger } from "../output.ts";
import { findBranch } from "./summarize.ts";

export interface EmbedOptions {
  dir: string;
  /** Identifier or folder of the node whose branch is processed (root by default). */
  node?: string;
  /** Also recomputes current embeddings. */
  force: boolean;
  dryRun: boolean;
  model?: string;
  baseUrl?: string;
  /** Refuses to send private content to a remote provider. */
  localOnlyPrivate: boolean;
  /** Injected provider (tests). */
  providerInstance?: AIProvider;
}

/** Mistral by default; any OpenAI-compatible server (including Ollama) with --base-url. */
export function embeddingProviderFromEnvironment(
  options: Pick<EmbedOptions, "model" | "baseUrl">,
): ProviderConfig {
  const env = process.env;
  const baseUrl = options.baseUrl ?? env.EUGENIA_EMBED_BASE_URL ?? DEFAULT_MISTRAL_URL;
  const apiKey = env.EUGENIA_EMBED_API_KEY ?? env.MISTRAL_API_KEY;
  if (!apiKey && !isLocalUrl(baseUrl)) {
    throw new CliError(
      "Missing API key: set MISTRAL_API_KEY (or EUGENIA_EMBED_API_KEY for another provider).",
    );
  }
  return {
    kind: "openai",
    baseUrl,
    model: options.model ?? env.EUGENIA_EMBED_MODEL ?? DEFAULT_EMBEDDING_MODEL,
    ...(apiKey ? { apiKey } : {}),
  };
}

export async function embedCommand(options: EmbedOptions, log: Logger): Promise<number> {
  const wiki = await loadDiskWiki(resolve(options.dir));
  const provider =
    options.providerInstance ?? createProvider(embeddingProviderFromEnvironment(options));
  const { label, model, local } = provider.info;
  // Without --node: the whole wiki, the whole library and the discussions.
  const tree = wiki.tree;
  const hierarchy = buildHierarchy(
    tree,
    [...wiki.discussions].map(([path, meta]) => ({ path, meta })),
  );
  const branch = options.node ? findBranch(wiki, options.node) : undefined;
  const pages: WikiNode[] = branch
    ? [
        branch,
        ...descendants(tree, branch.id),
        // References filed in the branch (common hierarchy).
        ...[...tree.nodes.values()].filter(
          (n) => n.type === "reference" && n.id !== branch.id && isInBranch(tree, branch.id, n),
        ),
      ]
    : [...tree.nodes.values()];
  const discussions = [...wiki.discussions]
    .filter(([path]) => !branch || discussionInBranch(tree, hierarchy, branch.id, path))
    .map(([path]) => path);
  const items = await vectorItems(wiki, model, { nodes: pages, discussions });
  let plan = items.filter((e) => options.force || e.status !== "current");
  const privateCount = plan.filter((e) => !e.isPublic).length;
  if (!local && privateCount > 0) {
    if (options.localOnlyPrivate) {
      plan = plan.filter((e) => e.isPublic);
      log.warn(
        yellow(
          `${privateCount} private element(s) skipped: remote provider (--local-only-private).`,
        ),
      );
    } else {
      log.warn(
        yellow(
          `The content of ${privateCount} private element(s) is going to be sent to ${label} (${model}).`,
        ),
      );
    }
  }
  const current = items.filter((e) => e.status === "current").length;
  const count = (kind: string): number => plan.filter((e) => e.kind === kind).length;
  log.info(
    bold(
      `${plan.length} embedding(s) to compute with ${label} (${model}): ${count("page")} page(s), ${count("discussion")} message(s) of discussions, ${count("section")} section(s) of reference indexes; ${current} current.`,
    ),
  );
  if (plan.length === 0) return 0;
  if (options.dryRun) {
    for (const e of plan) {
      log.info(`  ${e.status === "missing" ? "new" : "redo"} ${wiki.repository.get(e.id)!.path}`);
    }
    return 0;
  }

  let vectors: number[][];
  try {
    vectors = await embedTexts(
      embedderOf(provider),
      plan.map((e) => e.text),
      { onProgress: ({ done, total }) => log.info(dim(`  ${done}/${total}`)) },
    );
  } catch (error) {
    if (error instanceof AiError) throw new CliError(error.message);
    throw error;
  }
  const computed = new Map(plan.map((e, i) => [e.id, vectors[i]!]));
  const changes = await embeddingChanges(wiki, items, computed, model);
  await wiki.apply(changes);
  for (const { path } of changes) log.info(`  ${green("written")} ${path}`);
  log.info(bold(`${changes.length} embedding(s) written.`));
  log.info(dim("Commit them: the app's search by meaning uses them."));
  return 0;
}
