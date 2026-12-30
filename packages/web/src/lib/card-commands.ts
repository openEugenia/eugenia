/**
 * The commands of Eugenia on a card of the graph (`/quiz`, `/note`…), besides those of the classes
 * of MooD. What needs more than a line opens in a window over the graph.
 */
import {
  branchOf,
  descendants,
  isCategory,
  knowledgeKey,
  newCandidates,
  newMessage,
  placementProblem,
  readDiscussion,
  readProposals,
  threadOf,
  type WikiNode,
} from "@openeugenia/core";
import {
  Library,
  Message,
  Section,
  type Command,
  type CommandCall,
  type Node,
} from "@openeugenia/mood";
import type { Card, Graph, OwnCommands } from "@openeugenia/mood/react";
import { moveWithConfirmation } from "../components/NodeActions.tsx";
import { fileSource } from "../components/ReferencePanels.tsx";
import { toast } from "../store/ui.ts";
import { useWiki } from "../store/wiki.ts";
import {
  answerFlashcard,
  categoryOf,
  isRecord,
  pageOfCard,
  reviewOf,
  topicOf,
  writeMessage,
  type GraphApp,
} from "./cards.ts";
import { answer, saveMessages } from "./conversation.ts";
import { portableLinks } from "./discussions.ts";
import { drawnFrom } from "./drawn.ts";
import { formatPercent, plural } from "./format.ts";
import { discussionOf, proposalOf, routeOfNode, type Proposal } from "./graph.ts";
import type { Handoff } from "./handoff.ts";
import { addProposedKnowledge } from "./indexing.ts";
import { saveNote } from "./notes.ts";
import type { Route } from "./router.ts";

/** A long text pasted: its knowledge may be extracted. */
const isLong = (text: string): boolean => text.length >= 400 || text.split("\n").length >= 6;

export function commandsOfCard(app: GraphApp, graph: Graph, card: Card): OwnCommands {
  const { derived, repository, owner, editable, ai } = app;
  const { tree } = derived;
  const { node } = card;
  const commands: Record<string, Command | null> = {};
  /** A command that opens a page of the app. */
  const opens = (description: string, route: Route, handoff?: Handoff): Command => ({
    description,
    saves: true,
    run: () => app.open(route, handoff) as undefined,
  });

  const proposal = proposalOf(card);
  if (proposal) {
    if (editable && isMissing(app, card, proposal))
      commands.add = {
        description: "Add it and its flashcard to my wiki",
        saves: true,
        run: () => addProposal(app, card),
      };
    if (editable) commands.review = opens("Review it before adding it", reviewRoute(app, card)!);
    const route = routeOfNode(tree, node);
    if (route) commands.page = opens("Open the page that proposes it", route);
    return commands;
  }
  if (card.kind !== "node") return commands;

  const page = pageOfCard(app, card);
  const discussion = discussionOf(node);
  const library = node instanceof Library;
  const section = node instanceof Section;
  const root = page?.id === tree.rootId;
  const quiz = discussion?.type === "quiz";
  /** The page itself, and not only a part of its index. */
  const own = section ? undefined : page;

  // -------------------------------------------------------------------------
  // Learning
  // -------------------------------------------------------------------------

  const review = owner && editable ? reviewOf(app, card) : undefined;
  if (review) {
    const { mastery, count, title } = review;
    const due = mastery !== undefined && mastery < app.threshold ? ", to review" : "";
    const level = mastery === undefined ? "" : ` (mastery ${formatPercent(mastery)}${due})`;
    const what = `Review the ${plural(count, "flashcard")} of “${title}”${level}`;
    commands.quiz = opens(what, review.route, { start: true });
  }
  const flashcard = own?.type === "flashcard" ? own : undefined;
  if (editable && flashcard)
    commands.reveal = {
      description: "I don't know: show the answer, then grade yourself",
      saves: true,
      run: (_: Node, call: CommandCall<undefined>) => answerFlashcard(app, flashcard, "", call),
    };

  // -------------------------------------------------------------------------
  // Writing
  // -------------------------------------------------------------------------

  const topic = topicOf(app, card);
  if (editable && ai && flashcard)
    commands.discuss = {
      description: "Discuss it with Eugenia",
      text: "message",
      saves: true,
      run: (_, { input }) => writeMessage(input, { about: flashcard.id }),
    };
  if (editable && ai && !quiz && node instanceof Message && node.author === "user")
    commands.answer = {
      description: "Another answer of Eugenia, beside the others",
      writes: true,
      saves: true,
      run: (message: Node, call: CommandCall<undefined>) => answerMessage(app, message, call),
    };
  if (ai && !library) {
    const scope = categoryOf(app, graph, card);
    commands.ask = {
      description: `A question, searched in “${scope.title}”`,
      text: "question",
      saves: true,
      run: (_, { input }) => ask(app, graph, card, input),
    };
  }
  if (editable && ai && topic && !discussion && !library)
    commands.note = {
      description: "A quick note, kept under it",
      text: "note",
      saves: true,
      run: (_, { input }) =>
        app.open(
          { name: "discussion", about: topic.id, kind: "note" },
          { message: input },
        ) as undefined,
    };

  // -------------------------------------------------------------------------
  // Adding
  // -------------------------------------------------------------------------

  const reviewed = editable && !isRecord(app, page) && proposes(app, node);
  if (reviewed)
    commands.review = opens("Review the knowledge proposed here", reviewRoute(app, card)!);
  if (editable && (library || own?.type === "category")) {
    const category = library || root ? undefined : own!.id;
    const filed = category ? ", filed here" : "";
    commands.import = {
      description: `Add a recording, a PDF or a text to the library${filed}`,
      saves: true,
      run: () => app.importFile(category) as undefined,
    };
    commands.import_wiki = opens("Copy pages of someone else's public wiki, and follow them", {
      name: "import",
      ...(category ? { into: category } : {}),
    });
    commands.reference = opens(`A new reference: a book, an article, a website…${filed}`, {
      name: "new",
      parentId: tree.libraryId,
      type: "reference",
      ...(category ? { category } : {}),
    });
  }
  if (editable && own?.type === "category" && !library) {
    const adds = (type: "category" | "knowledge", description: string): Command =>
      opens(description, { name: "new", parentId: own.id, type });
    commands.category = adds("category", "A new category in it");
    commands.knowledge = adds("knowledge", "A new knowledge item in it");
    commands.extract = {
      description: "Extract the knowledge of a text into it",
      text: "text",
      suits: (_, text) => (isLong(text) ? "Extract its knowledge" : undefined),
      saves: true,
      run: (_, { input }) =>
        app.open({ name: "extract", id: own.id }, { text: input }) as undefined,
    };
  }
  if (editable && own?.type === "knowledge")
    commands.flashcard = opens("A new flashcard on it", {
      name: "new",
      parentId: own.id,
      type: "flashcard",
    });
  if (editable && own?.type === "reference" && !isRecord(app, own))
    commands.extract = opens("Extract its knowledge", { name: "extract", id: own.id });
  if (editable && discussion && !quiz)
    commands.extract = opens("Extract the knowledge of this discussion", {
      name: "extract",
      discussion: `${discussion.path}/index.md`,
    });

  // -------------------------------------------------------------------------
  // Changing
  // -------------------------------------------------------------------------

  if (editable && own && !library) {
    commands.edit = opens("Change its text and its attributes", { name: "edit", id: own.id });
    if (!root) {
      commands.move = {
        description: own.type === "reference" ? "File it in a category" : "Put it in another page",
        choice: own.type === "reference" ? "category" : "new parent",
        choices: () => destinationsOf(app, own),
        saves: true,
        run: (_: Node, { input }: CommandCall<Node>) => move(app, own, input),
      };
      commands.remove = {
        description: "Delete it",
        saves: true,
        run: () => app.remove(own) as undefined,
      };
    }
  }
  /** What the app does in its own way, or not at all, for these nodes. */
  const without = (...names: string[]): void => names.forEach((name) => (commands[name] = null));
  if (node.class.type === "reference") without("section", "make_tree_index");
  if (section) without("section", "edit", "rename", "move", "remove");
  // (The configuration says where they are.)
  if (library || root) without("rename", "move", "remove", ...(library ? ["edit"] : []));
  if (discussion) without("edit", "discuss", "move");
  if (node instanceof Message) without("rename");
  // The answers are what the mastery is computed from.
  if (quiz && node instanceof Message) without("remove");
  return commands;
}

// ---------------------------------------------------------------------------
// What the commands do
// ---------------------------------------------------------------------------

/** A question on what a card is about, in the page of the questions. */
export function ask(app: GraphApp, graph: Graph, card: Card, question: string): undefined {
  const scope = categoryOf(app, graph, card);
  const topic = topicOf(app, card);
  const elsewhere = topic && topic.id !== scope.id;
  const message = elsewhere ? `About “${topic.title}”: ${question}` : question;
  app.open({ name: "ask", id: scope.id }, { message });
}

/** A note without an AI to answer it: it is kept under the page, and the card stays active. */
export async function note(app: GraphApp, card: Card, text: string): Promise<string> {
  const topic = topicOf(app, card)!;
  await saveNote(topic.id, topic.intro + text);
  return `Note saved on “${app.repository.get(topic.id)?.title ?? topic.title}”.`;
}

/** Eugenia answers a message of the user, as she writes it. */
async function answerMessage(
  app: GraphApp,
  message: Node,
  { signal, show }: CommandCall<undefined>,
): Promise<Node | undefined> {
  const { workspace, derived } = useWiki.getState();
  if (!workspace || !derived) throw new Error("No wiki open.");
  const { id } = message;
  const from = `${message.path}/index.md`;
  const path = `${discussionOf(message)!.path}/index.md`;
  const { fields, messages } = readDiscussion(workspace, path);
  const reply = await answer({
    derived,
    discussion: fields,
    history: branchOf(threadOf({ messages }), id),
    signal,
    // (She writes the identifiers of what she cites.)
    onText: (text) => show(portableLinks(text, from, derived.tree, derived.discussionById)),
  });
  signal.throwIfAborted();
  if (!reply.text) return undefined;
  const written = newMessage("eugenia", reply.text, {
    parent: id,
    ...(reply.basedOn.length > 0 ? { meta: { based_on: reply.basedOn } } : {}),
  });
  // (Something else may have been written in the meantime.)
  await saveMessages({ path, doc: readDiscussion(workspace, path) }, [written]);
  return app.repository.get(written.meta!.id!);
}

/** Where a page can go: the categories for a reference, else the pages that take it. */
function destinationsOf({ derived, repository }: GraphApp, page: WikiNode): Node[] {
  const { tree } = derived;
  const below = new Set(descendants(tree, page.id));
  return [...tree.nodes.values()]
    .filter((n) =>
      page.type === "reference"
        ? isCategory(n) && n.space === "wiki" && n.id !== (page.filedIn ?? tree.rootId)
        : n.id !== page.id &&
          n.id !== page.parentId &&
          !below.has(n) &&
          placementProblem(tree, page, n.id) === null,
    )
    .flatMap((n) => repository.at(n.path) ?? []);
}

async function move(app: GraphApp, page: WikiNode, to: Node): Promise<Node | undefined> {
  const target = app.derived.tree.byPath.get(to.path);
  if (!target) return undefined;
  if (page.type === "reference") await fileSource(page, target);
  else await moveWithConfirmation(page.id, target.id);
  return app.repository.get(page.id);
}

// ---------------------------------------------------------------------------
// The knowledge proposed by the index of a reference
// ---------------------------------------------------------------------------

const isNamed =
  (title: string) =>
  (page: WikiNode): boolean =>
    knowledgeKey(page.title) === knowledgeKey(title);

const proposes = (app: GraphApp, node: Node): boolean =>
  readProposals(app.repository, node).length > 0 || node.children.some((n) => proposes(app, n));

/** Whether proposed knowledge is not in the wiki yet. */
export function isMissing(app: GraphApp, card: Card, { candidate }: Proposal): boolean {
  const source = pageOfCard(app, card);
  return !!source && newCandidates(app.derived.tree, source.id, [candidate]).length > 0;
}

function reviewRoute(app: GraphApp, card: Card): Route | undefined {
  const source = pageOfCard(app, card);
  const key = app.derived.tree.sections.get(card.node.id)?.key;
  return source && { name: "extract", id: source.id, index: key ?? "." };
}

/** Adds proposed knowledge and its flashcard to the wiki; returns the knowledge item. */
export async function addProposal(app: GraphApp, card: Card): Promise<Node | undefined> {
  const source = pageOfCard(app, card);
  const proposal = proposalOf(card);
  if (!source || !proposal) return undefined;
  const { title } = proposal.candidate;
  const key = app.derived.tree.sections.get(card.node.id)?.key;
  const count = await addProposedKnowledge(source.id, key, title);
  toast(`${plural(count, "knowledge item")} added to your wiki.`, "success");
  const { derived } = useWiki.getState();
  const added = derived ? drawnFrom(derived, source.id).find(isNamed(title)) : undefined;
  return added ? app.repository.get(added.id) : undefined;
}
