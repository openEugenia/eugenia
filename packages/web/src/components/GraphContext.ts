/** What the unified graph (§9.2, view 0) gives its cards: who reads it, and what they do. */
import { createContext, useContext } from "react";
import type { GraphItem } from "../lib/graph.ts";
import type { Handoff } from "../lib/handoff.ts";
import type { ImportStep } from "../lib/importing.ts";
import type { BranchMastery } from "../lib/mastery.ts";
import type { Route } from "../lib/router.ts";

/** The input of the active card, for the keys of the graph (Enter, `/`). */
export interface CardInputHandle {
  /** Puts the cursor in it (with this text, if given); false when the card has none. */
  focus(text?: string): boolean;
}

/** A file being added to the library. */
export interface Importing {
  name: string;
  step: ImportStep;
  /** The part being transcribed (`2/7`), for a long recording. */
  detail?: string;
}

export interface GraphContextValue {
  owner: boolean;
  editable: boolean;
  focusId: string;
  threshold: number;
  mastery: Map<string, BranchMastery>;
  /** Opens the page of a card in a window over the graph, with every action on it. */
  openPage(id: string): void;
  /** Opens an activity in the window over the graph, handing it what was typed (`handoff`). */
  openActivity(route: Route, handoff?: Handoff): void;
  /** Moves the graph to an element, its card active; false when it is not in the graph. */
  reveal(id: string): boolean;
  /** The input of the active card, once shown. */
  input: { current: CardInputHandle | null };
  /** A new conversation about a page, started by this message, under the page; Eugenia answers. */
  discuss(nodeId: string, text: string): void;
  /**
   * A message in a conversation, under `parent` (none: under its latest message); Eugenia answers
   * it, under it.
   */
  reply(conversation: string, text: string, parent?: string): void;
  /** Another answer of Eugenia to this message (of the user), beside the others. */
  answerAgain(item: GraphItem): void;
  /** Stops Eugenia's answer being written. */
  stopAnswer(): void;
  /** Eugenia is answering. */
  answering: boolean;
  /** The quick search of the library: the sources shown under it. */
  libraryQuery: string;
  setLibraryQuery(query: string): void;
  /**
   * Moves a page: a category or a knowledge item under another page, a flashcard under another
   * knowledge item, a source filed in another category (the destination chosen in a window).
   */
  move(nodeId: string): void;
  /** Deletes a page, after confirmation; its parent becomes the active card. */
  remove(nodeId: string): void;
  /** Adds a file to the library (a recording, a PDF, a text), chosen by the user. */
  importFile(category?: string): void;
  /** The file being added, if any. */
  importing: Importing | null;
}

export const GraphContext = createContext<GraphContextValue | null>(null);

export function useGraph(): GraphContextValue {
  const value = useContext(GraphContext);
  if (!value) throw new Error("A card of the graph outside of the graph.");
  return value;
}
