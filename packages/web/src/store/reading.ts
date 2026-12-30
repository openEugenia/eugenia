/**
 * What Eugenia reads to answer, and how she searches, as the user chose it. The choice lasts until
 * the app is closed: everything is read again only if the user asks for it again.
 */
import type { SearchKind } from "@openeugenia/mood";
import { create } from "zustand";

export interface Reading {
  /** The whole wiki, instead of the element being discussed and what it contains. */
  everything: boolean;
  /** The kinds of search to run together. */
  kinds: readonly SearchKind[];
}

export const SEARCH_KINDS: readonly SearchKind[] = ["keywords", "meaning", "tree"];

export const useReading = create<Reading>(() => ({ everything: false, kinds: SEARCH_KINDS }));

/** Adds or removes a kind of search, one of those that are `available`: one of them is always left. */
export function toggleKind(kind: SearchKind, available: readonly SearchKind[]): void {
  useReading.setState(({ kinds }) => {
    const next = SEARCH_KINDS.filter((k) => (k === kind) !== kinds.includes(k));
    return next.some((k) => available.includes(k)) ? { kinds: next } : {};
  });
}
