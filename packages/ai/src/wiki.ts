/**
 * Bridge between the wiki model (@openeugenia/core) and Eugenia's tasks: data sent for
 * descriptions, categories offered during extraction, search in the common hierarchy and prompts
 * overridden by the wiki.
 */
import {
  ancestors,
  basename,
  dirname,
  Discussion,
  discussionText,
  Flashcard,
  isCategory,
  joinPath,
  markdownToText,
  moodNode,
  needsSummary,
  readDiscussion,
  parseFlashcardBody,
  parseKnowledgeBody,
  parsePage,
  readProposals,
  readSourceIndex,
  parseSummary,
  PROMPTS_DIR,
  scopedChildren,
  type ExtractionPlan,
  type Hierarchy,
  type KnowledgeCandidate,
  type PageFields,
  type PageType,
  type SummaryDocument,
  type SummaryScope,
  type WikiNode,
  type WikiView,
} from "@openeugenia/core";
import {
  Message,
  Reference,
  Section,
  type Embedder,
  type Node,
  type Places,
  type SearchKind,
  type SearchStep,
} from "@openeugenia/mood";
import { isPromptName, type PromptOverrides } from "./prompts/index.ts";
import { aiOf, isAbortError } from "./providers.ts";
import type { KnowledgeExcerpt } from "./tasks/ask.ts";
import { categorizeKnowledge } from "./tasks/categorize.ts";
import { withSignal, type TaskContext } from "./tasks/context.ts";
import type { CategoryOption } from "./tasks/extract.ts";
import type { SummaryInput } from "./tasks/summarize.ts";

/** Label of a page type in the data sent to Eugenia. */
export const PAGE_TYPE_LABELS: Record<PageType, string> = {
  category: "category",
  knowledge: "knowledge",
  flashcard: "flashcard",
  reference: "reference",
};

/**
 * Text of a page for Eugenia: statement of a knowledge item, question and answer of a
 * flashcard (with the statement of its knowledge item), record and content of a reference.
 */
export async function pageText(
  view: Pick<WikiView, "readText" | "files"> & { tree?: WikiView["tree"] },
  node: WikiNode,
): Promise<string> {
  if (node.virtual || !view.files.has(node.indexPath)) return "";
  const doc = parsePage(await view.readText(node.indexPath));
  if (node.type === "flashcard") {
    const card = parseFlashcardBody(doc.body);
    const parent = node.parentId ? view.tree?.nodes.get(node.parentId) : undefined;
    let knowledge = card.knowledge ?? "";
    if (!knowledge && parent?.type === "knowledge" && view.files.has(parent.indexPath)) {
      knowledge = parseKnowledgeBody(
        parsePage(await view.readText(parent.indexPath)).body,
      ).statement;
    }
    return [
      knowledge ? `Knowledge: ${markdownToText(knowledge)}` : "",
      card.question ? `Question: ${markdownToText(card.question)}` : "",
      card.answer ? `Expected answer: ${markdownToText(card.answer)}` : "",
    ]
      .filter(Boolean)
      .join("\n");
  }
  if (node.type === "knowledge") {
    const content = parseKnowledgeBody(doc.body);
    return [
      `Knowledge: ${markdownToText(content.statement)}`,
      content.notes ? markdownToText(content.notes) : "",
    ]
      .filter(Boolean)
      .join("\n\n");
  }
  if (node.type === "reference") {
    return [...recordLines(doc.fields), markdownToText(doc.body)].filter(Boolean).join("\n");
  }
  return markdownToText(doc.body);
}

const recordLines = ({ authors, published, url }: PageFields): string[] =>
  [
    authors?.length ? `Authors: ${authors.join(", ")}` : "",
    published ? `Published: ${published}` : "",
    url ? `URL: ${url}` : "",
  ].filter(Boolean);

async function summaryBody(
  view: Pick<WikiView, "readText">,
  path: string,
  summaries?: ReadonlyMap<string, SummaryDocument>,
): Promise<string> {
  const doc = summaries?.get(path) ?? parseSummary(await view.readText(path));
  return markdownToText(doc.body);
}

/** Data for a sub-wiki description: the page, then its children for the scope. */
export async function summaryInputFor(
  view: WikiView,
  nodeId: string,
  scope: SummaryScope,
  summaries?: ReadonlyMap<string, SummaryDocument>,
): Promise<SummaryInput> {
  const node = view.tree.nodes.get(nodeId);
  if (!node) throw new Error(`Node not found: ${nodeId}`);
  const children = await Promise.all(
    scopedChildren(view.tree, node, scope).map(async (child) => {
      const isSubwiki = needsSummary(view.tree, child, scope);
      const file = scope === "public" ? child.summaries.public : child.summaries.private;
      const description =
        isSubwiki && file
          ? await summaryBody(view, file.path, summaries)
          : await pageText(view, child);
      return {
        title: child.title,
        type: PAGE_TYPE_LABELS[child.type],
        description: description || child.description || "",
        isSubwiki,
      };
    }),
  );
  const input: SummaryInput = {
    title: node.title,
    path: ancestors(view.tree, nodeId).map((a) => a.title),
    children,
  };
  // The root is described from its categories only: its own text presents the wiki, not the
  // knowledge it holds.
  const content = nodeId === view.tree.rootId ? "" : await pageText(view, node);
  if (content) input.content = content;
  return input;
}

/** Does the content of a task involve a private node? */
export function involvesPrivate(nodes: Iterable<WikiNode>): boolean {
  for (const node of nodes) if (!node.isPublic) return true;
  return false;
}

/** Categories offered during extraction: all the categories of the wiki, with their path. */
export function categoryOptions(
  view: Pick<WikiView, "tree">,
  limit = 400,
  /** Only this category and the categories below it (the paths stay complete). */
  within?: string,
): CategoryOption[] {
  const out: CategoryOption[] = [];
  const visit = (node: WikiNode, path: string[], inside: boolean): void => {
    if (out.length >= limit) return;
    if (isCategory(node)) {
      const here = inside || !within || node.id === within;
      if (here) {
        const option: CategoryOption = { id: node.id, path: [...path, node.title].join(" > ") };
        if (node.description) option.description = node.description;
        out.push(option);
      }
      for (const id of node.childIds) {
        visit(view.tree.nodes.get(id)!, [...path, node.title], here && Boolean(within));
      }
    }
  };
  const root = view.tree.nodes.get(view.tree.rootId);
  if (root) visit(root, [], false);
  return out;
}

/** What a search goes through, and how. */
export interface WikiSearchOptions {
  /** Kinds of search to run together (default: all those that have a model). */
  kinds?: readonly SearchKind[];
  /** Maximum number of nodes found (default: 10). */
  limit?: number;
  /** Maximum number of requests to go down the tree (default: 12). */
  maxRequests?: number;
  /** Model of the search by meaning. */
  embedder?: Embedder;
  /** Elements left out, with what they contain: the conversation being held, for example. */
  without?: readonly string[];
  /** What the search is doing, with the identifiers and titles of the elements. */
  onStep?(step: WikiSearchStep): void;
}

export interface WikiSearchStep {
  kind: SearchStep["kind"];
  elements: { id: string; title: string }[];
}

/** What Eugenia reads of a wiki, as the common hierarchy shows it. */
export interface WikiReader {
  /** Title, type, place and content of an element: a page, a section of an index, a discussion. */
  read(id: string): Promise<KnowledgeExcerpt | undefined>;
  /**
   * Searches an element and what it contains, with the search of MooD, and reads what it finds. A
   * message is read with its whole discussion.
   */
  search(
    context: TaskContext,
    query: string,
    scopeId: string,
    options?: WikiSearchOptions,
  ): Promise<KnowledgeExcerpt[]>;
}

/**
 * Reads the common hierarchy (§8.5): categories, then their knowledge items, the references filed
 * in them and the discussions placed in them; a reference goes down into the sections of its index.
 * The content of a knowledge item includes its flashcards; the content of an indexed reference is
 * its index summary, not its full text. In the public scope, only public elements are read.
 */
export function wikiReader(view: WikiView, scope: SummaryScope, hierarchy: Hierarchy): WikiReader {
  const { tree, repository } = view;
  const isVisible = (node: Node): boolean => scope === "private" || node.is_public;
  const discussionPath = (node: Node): string => joinPath(node.path, "index.md");
  const pageOf = (node: Node): WikiNode | undefined => tree.byPath.get(node.path);
  const nodeOf = (id: string): Node | undefined => {
    const page = tree.nodes.get(id);
    return page ? moodNode(view, page) : repository.get(id);
  };
  const idOf = (node: Node): string => pageOf(node)?.id ?? node.id;
  const nodesOf = (ids: readonly string[]): Node[] =>
    ids.map(nodeOf).filter((node) => node !== undefined);

  /** What contains a node: the category of a reference, the page of a discussion, its folder. */
  const placeOf = (node: Node): Node | undefined => {
    if (node instanceof Discussion)
      return nodeOf(hierarchy.placeOf.get(discussionPath(node)) ?? tree.rootId);
    if (node instanceof Reference) return nodeOf(pageOf(node)?.filedIn ?? tree.rootId);
    return node.parent ?? undefined;
  };
  const places: Places = {
    above(node) {
      const above: Node[] = [];
      for (let at = placeOf(node); at && !above.includes(at); at = placeOf(at)) above.unshift(at);
      return above;
    },
    below: (node) => [
      ...node.children,
      ...nodesOf((hierarchy.sourcesAt.get(idOf(node)) ?? []).map((source) => source.id)),
      ...nodesOf((hierarchy.discussionsAt.get(idOf(node)) ?? []).map((d) => d.meta.id)),
    ],
  };
  const treeFrom = (root: Node, without: ReadonlySet<string>): Node[] => {
    const found = new Set<Node>();
    const visit = (node: Node): void => {
      if (found.has(node) || without.has(idOf(node)) || !isVisible(node)) return;
      found.add(node);
      places.below(node).forEach(visit);
    };
    visit(root);
    return [...found];
  };
  /** The element that shows a node: the discussion of a message, otherwise the node itself. */
  const elementOf = (node: Node): Node =>
    node instanceof Message ? (node.discussion ?? node) : node;

  const contentOf = async (node: Node): Promise<string> => {
    if (node instanceof Discussion)
      return discussionText(readDiscussion(view, discussionPath(node)));
    if (node instanceof Section) {
      const facts = readProposals(repository, node).map((k) => `- ${markdownToText(k.statement)}`);
      const subsections = node.children.map((child) => child.title);
      return [
        node.content,
        facts.length > 0 ? `Key facts:\n${facts.join("\n")}` : "",
        subsections.length > 0 ? `Subsections: ${subsections.join("; ")}.` : "",
      ]
        .filter(Boolean)
        .join("\n\n");
    }
    const page = pageOf(node);
    if (!page) return "";
    if (page.type === "reference") {
      const index = readSourceIndex(view, page)?.root;
      if (index) {
        const { fields } = parsePage(await view.readText(page.indexPath));
        const sections = index.children.map((child) => child.name);
        return [
          ...recordLines(fields),
          `Summary of the reference (from its index): ${index.description}`,
          sections.length > 0 ? `Sections: ${sections.join("; ")}.` : "",
        ]
          .filter(Boolean)
          .join("\n");
      }
    }
    const text = await pageText(view, page);
    if (page.type !== "knowledge") return text;
    const cards = node.children
      .filter((child) => child instanceof Flashcard && isVisible(child))
      .map((card) => parseFlashcardBody(card.content))
      .map((card) => `- ${markdownToText(card.question)} → ${markdownToText(card.answer)}`);
    return cards.length > 0 ? `${text}\n\nFlashcards:\n${cards.join("\n")}` : text;
  };
  const typeOf = (node: Node): string => {
    const kind = node instanceof Discussion ? node.attributes.kind : undefined;
    return typeof kind === "string" ? `discussion (${kind})` : node.type;
  };
  const read = async (node: Node): Promise<KnowledgeExcerpt> => ({
    id: idOf(node),
    title: node.title,
    type: typeOf(node),
    path: places.above(node).map((above) => above.title),
    content: await contentOf(node),
  });

  return {
    async read(id) {
      const node = nodeOf(id);
      return node && isVisible(node) ? read(elementOf(node)) : undefined;
    },
    async search(context, query, scopeId, { without = [], onStep, ...options } = {}) {
      const root = nodeOf(scopeId);
      if (!root) return [];
      const nodes = treeFrom(root, new Set(without));
      const results = await repository.search(
        query,
        withSignal(context, {
          ...options,
          scope: { tree: () => nodes },
          ai: aiOf(context.provider, { effort: "low" }),
          places,
          onStep: ({ kind, nodes }: SearchStep): void => {
            const elements = new Set(nodes.map(elementOf));
            onStep?.({
              kind,
              elements: [...elements].map((node) => ({ id: idOf(node), title: node.title })),
            });
          },
        }),
      );
      const elements = new Set(results.map((result) => elementOf(result.node)));
      return Promise.all([...elements].map(read));
    },
  };
}

/**
 * Plan to add the knowledge proposed by the index of a reference to the wiki, without review:
 * Eugenia files it as for an extraction (§8.1), but **in the category of the reference or below
 * it** — the knowledge of a book stays in its branch, in existing subcategories or in new ones
 * she creates there. If she cannot, everything goes to the category of the reference.
 */
export async function indexExtractionPlan(
  context: TaskContext,
  view: WikiView,
  source: WikiNode,
  candidates: readonly KnowledgeCandidate[],
  summary?: string,
): Promise<ExtractionPlan & { categorized: boolean }> {
  const fallback = source.filedIn ?? view.tree.rootId;
  const all = (): ExtractionPlan & { categorized: boolean } => ({
    sourceId: source.id,
    knowledge: candidates.map((c) => ({ ...c, category: fallback })),
    categorized: false,
  });
  if (candidates.length === 0) return all();
  try {
    const plan = await categorizeKnowledge(context, {
      document: source.title,
      ...(summary ? { excerpt: summary } : {}),
      // Only the branch of the reference: an assignment elsewhere falls back on its category.
      categories: categoryOptions(view, 400, fallback),
      knowledge: candidates.map((c) => ({ title: c.title, knowledge: c.statement })),
      fallbackId: fallback,
    });
    return {
      sourceId: source.id,
      categories: plan.newCategories.map((c) => ({ key: c.key, title: c.title, parent: c.parent })),
      knowledge: candidates.map((c, i) => ({ ...c, category: plan.assignments[i] ?? fallback })),
      categorized: true,
    };
  } catch (error) {
    if (isAbortError(error)) throw error;
    return all();
  }
}

/** Prompts overridden by the wiki: `.notes/prompts/<name>.md`. */
export async function loadPromptOverrides(
  paths: Iterable<string>,
  readText: (path: string) => Promise<string>,
): Promise<PromptOverrides> {
  const overrides: PromptOverrides = {};
  for (const path of paths) {
    if (dirname(path) !== PROMPTS_DIR || !path.endsWith(".md")) continue;
    const name = basename(path).slice(0, -3);
    if (isPromptName(name)) overrides[name] = await readText(path);
  }
  return overrides;
}
