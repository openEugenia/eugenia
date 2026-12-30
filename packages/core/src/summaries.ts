/**
 * Descriptions of the categories: what each one contains, in a few sentences. MooD writes them,
 * and tells which ones are to write again; a public category has a second one, made from public
 * pages only.
 */
import { MarkdownDocument, parseDerived } from "@openeugenia/mood";
import type { WikiView } from "./operations.ts";
import { changesOf } from "./repository.ts";
import {
  descendants,
  getNode,
  isCategory,
  moodNode,
  type WikiNode,
  type WikiTree,
} from "./tree.ts";
import type { FileChange, SummaryScope } from "./types.ts";

export interface SummaryDocument {
  /** Markdown text. */
  body: string;
  model?: string;
  generated?: string;
  /** Written by the user: Eugenia does not replace it. */
  locked: boolean;
  /** Pages it was made from, by identifier. */
  sources: Readonly<Record<string, string>>;
}

export function parseSummary(text: string): SummaryDocument {
  const stored = parseDerived(text);
  return {
    body: stored?.text ?? "",
    ...(stored?.model ? { model: stored.model } : {}),
    ...(stored?.generated_at ? { generated: stored.generated_at } : {}),
    locked: stored?.locked ?? false,
    sources: stored?.made_from ?? {},
  };
}

/** A description that Eugenia may replace again: it stays stale if what it was made from changed. */
export function unlockedSummary(text: string): string {
  const file = MarkdownDocument.parse(text);
  file.patch({ locked: undefined });
  return file.toString();
}

/** Children taken into account for a scope: all of them (private), or only public ones. */
export function scopedChildren(tree: WikiTree, node: WikiNode, scope: SummaryScope): WikiNode[] {
  return node.childIds
    .map((id) => tree.nodes.get(id)!)
    .filter((child) => scope === "private" || child.isPublic);
}

/**
 * A wiki category needs a description if it has children (public ones, for the public scope). A
 * knowledge item and its flashcards do not form a sub-wiki.
 */
export function needsSummary(tree: WikiTree, node: WikiNode, scope: SummaryScope): boolean {
  if (!isCategory(node) || node.virtual) return false;
  if (scope === "public" && !node.isPublic) return false;
  return scopedChildren(tree, node, scope).length > 0;
}

/**
 * A private-scope description depends on the whole branch, through the children's descriptions: it
 * involves private content as soon as a descendant is private. A public description only covers
 * public nodes.
 */
export function summaryInvolvesPrivate(
  tree: WikiTree,
  node: WikiNode,
  scope: SummaryScope,
): boolean {
  if (scope === "public") return false;
  return !node.isPublic || descendants(tree, node.id).some((n) => !n.isPublic);
}

/** `none`: a category that needs no description. */
export type SummaryStatus = "fresh" | "stale" | "missing" | "locked" | "none";

/** State of the descriptions of a scope, for every page. */
export async function summaryStates(
  view: Pick<WikiView, "tree" | "repository">,
  scope: SummaryScope,
): Promise<Map<string, SummaryStatus>> {
  const states = new Map<string, SummaryStatus>();
  for (const node of view.tree.nodes.values()) {
    states.set(node.id, await summaryStatus(view, node, scope));
  }
  return states;
}

async function summaryStatus(
  view: Pick<WikiView, "tree" | "repository">,
  node: WikiNode,
  scope: SummaryScope,
): Promise<SummaryStatus> {
  if (!needsSummary(view.tree, node, scope)) return "none";
  const file = node.summaries[scope];
  if (!file) return "missing";
  const text = view.repository.read(file.path);
  if (text !== undefined && parseSummary(text).locked) return "locked";
  const status = await moodNode(view, node)?.description_status(scope);
  return status === "current" ? "fresh" : status === "stale" ? "stale" : "missing";
}

/** Nodes to (re)generate in a branch, from the deepest to the root. */
export function regenerationOrder(
  tree: WikiTree,
  states: ReadonlyMap<string, SummaryStatus>,
  branchId: string = tree.rootId,
): WikiNode[] {
  const out: WikiNode[] = [];
  const visit = (id: string): void => {
    const node = tree.nodes.get(id);
    if (!node) return;
    for (const childId of node.childIds) visit(childId);
    const status = states.get(id);
    if (status === "stale" || status === "missing") out.push(node);
  };
  visit(branchId);
  return out;
}

/** Keeps the description of a category, written by a model or by the user. */
export function writeSummary(
  view: WikiView,
  nodeId: string,
  scope: SummaryScope,
  summary: { body: string; model?: string; locked?: boolean },
  now?: Date,
): Promise<FileChange[]> {
  const { body, model, locked } = summary;
  return changesOf(
    view.repository,
    () =>
      moodNode(view, getNode(view.tree, nodeId))!.write_description(body, {
        audience: scope,
        ...(model ? { model } : {}),
        ...(locked ? { locked } : {}),
      }),
    now,
  );
}
