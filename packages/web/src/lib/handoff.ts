/**
 * What an activity receives besides its address when it is opened from the input of a card of
 * the graph: the message typed there (sent as soon as the discussion or the question opens), a
 * quiz to start at once, a text to extract. Kept in memory only — never in the address, so that a
 * message is neither shared in a link nor kept in the history of the browser — and taken once.
 */
import { address, type Route } from "./router.ts";

export interface Handoff {
  /** Sent at once (a discussion, a note, a question). */
  message?: string;
  /** The quiz starts without its introduction. */
  start?: boolean;
  /** Text to extract the knowledge of. */
  text?: string;
}

/** A handoff not taken within this delay is dropped (the activity never opened). */
const LIFETIME_MS = 15_000;

let pending: { target: string; handoff: Handoff; at: number; taken: boolean } | null = null;

/** Hands this to the activity at this route, the next time it opens. */
export function handOff(route: Route, handoff: Handoff): void {
  pending = { target: address(route), handoff, at: Date.now(), taken: false };
}

/**
 * What was handed to the activity at this route, without taking it (a view may be rendered twice
 * before it stays): the same object each time, until it is taken.
 */
export function peekHandoff(route: Route): Handoff | null {
  if (!pending || pending.taken || pending.target !== address(route)) return null;
  if (Date.now() - pending.at > LIFETIME_MS) {
    pending = null;
    return null;
  }
  return pending.handoff;
}

/** Takes a handoff: true the first time only (what it asks is done once). */
export function takeHandoff(handoff: Handoff | null): boolean {
  if (!handoff || !pending || pending.handoff !== handoff || pending.taken) return false;
  pending = null;
  return true;
}
