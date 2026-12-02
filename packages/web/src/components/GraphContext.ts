/** What the unified graph (§9.2, view 0) gives its cards: who reads it, and what they open. */
import { createContext, useContext } from "react";
import type { GraphItem } from "../lib/graph.ts";
import type { Handoff } from "../lib/handoff.ts";
import type { BranchMastery } from "../lib/mastery.ts";
import type { Route } from "../lib/router.ts";

/** The input of the active card, for the keys of the graph (Enter, `/`). */
export interface CardInputHandle {
  /** Puts the cursor in it (with this text, if given); false when the card has none. */
  focus(text?: string): boolean;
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
  /** The input of the active card, once shown. */
  input: { current: CardInputHandle | null };
  /** The discussion mode: the page whose conversations are shown (null: the graph). */
  talking: string | null;
  /**
   * The discussion mode on a page: its conversations shown, the rest of the graph blurred; with
   * `text`, a new conversation about it; with `conversation`, that one gone on with (from its
   * latest message).
   */
  talk(nodeId: string, options?: { text?: string; conversation?: string }): void;
  /**
   * A message of the discussion mode: a new conversation about the page (`node`), or a reply to
   * `parent` in `conversation`; Eugenia answers it.
   */
  say(text: string, at: { node: string; conversation?: string; parent?: string }): void;
  /** Another answer of Eugenia to this message (of the user), beside the others. */
  answerAgain(item: GraphItem): void;
  /** Stops Eugenia's answer being written. */
  stopAnswer(): void;
  /** Back to the graph, from the discussion mode. */
  leaveTalk(): void;
  /** Eugenia is answering. */
  answering: boolean;
}

export const GraphContext = createContext<GraphContextValue | null>(null);

export function useGraph(): GraphContextValue {
  const value = useContext(GraphContext);
  if (!value) throw new Error("A card of the graph outside of the graph.");
  return value;
}
