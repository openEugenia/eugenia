/**
 * Moving and deleting a page, with the confirmations of §9.3; changing its visibility in one click
 * (§6.2).
 */
import { useState } from "react";
import { Globe, Lock } from "lucide-react";
import {
  applyVisibility,
  deleteNode,
  descendants,
  makePrivateAssignments,
  makePublicAloneAssignments,
  moveNode,
  planMakePublic,
  type WikiNode,
} from "@openeugenia/core";
import { plural } from "../lib/format.ts";
import { useCanEdit } from "../lib/hooks.ts";
import { navigate } from "../lib/router.ts";
import { confirmDialog, errorMessage, toast } from "../store/ui.ts";
import { useWiki } from "../store/wiki.ts";
import { VisibilityBadge } from "./common.tsx";
import { Modal } from "./Modal.tsx";

/** Moves a page under a new parent, after confirmation. */
export async function moveWithConfirmation(nodeId: string, parentId: string): Promise<void> {
  const { workspace, stage } = useWiki.getState();
  if (!workspace?.derived) return;
  const tree = workspace.tree;
  const node = tree.nodes.get(nodeId);
  const parent = tree.nodes.get(parentId);
  if (!node || !parent) return;
  const publicCount = [node, ...descendants(tree, nodeId)].filter((n) => n.isPublic).length;
  const ok = await confirmDialog({
    title: "Move the page",
    body: (
      <>
        <p>
          Move "{node.title}" under "{parent.title}"? Its identifier is kept and the links that
          point to it are rewritten.
        </p>
        {!parent.isPublic && publicCount > 0 && (
          <p className="oe-alert oe-alert--warning" style={{ marginTop: "0.75rem" }}>
            "{parent.title}" is private: {publicCount} public page(s) of the branch will become
            private.
          </p>
        )}
      </>
    ),
    confirmLabel: "Move",
  });
  if (!ok) return;
  try {
    await workspace.prefetchMarkdown();
    const changes = await moveNode(workspace, nodeId, parentId);
    await stage(changes, `Move "${node.title}" under "${parent.title}"`);
    toast("Page moved (waiting to be saved).", "success");
  } catch (error) {
    toast(errorMessage(error), "error");
  }
}

export function DeleteDialog({
  node,
  open,
  onClose,
  stay = false,
  onDeleted,
}: {
  node: WikiNode;
  open: boolean;
  onClose(): void;
  /** Stay on the current view once the page is deleted (otherwise: go to its parent). */
  stay?: boolean;
  /** Once the page is deleted. */
  onDeleted?(): void;
}) {
  const workspace = useWiki((s) => s.workspace);
  const stage = useWiki((s) => s.stage);
  const [recursive, setRecursive] = useState(false);
  const count = workspace?.derived ? descendants(workspace.tree, node.id).length : 0;
  const remove = async (): Promise<void> => {
    if (!workspace) return;
    try {
      await workspace.prefetchMarkdown();
      const changes = await deleteNode(workspace, node.id, { recursive });
      await stage(changes, `Delete "${node.title}"${count ? ` and ${count} page(s)` : ""}`);
      onClose();
      onDeleted?.();
      if (!stay) navigate({ name: "node", id: node.parentId ?? workspace.tree.rootId });
      toast("Page deleted (waiting to be saved).", "success");
    } catch (error) {
      toast(errorMessage(error), "error");
    }
  };
  return (
    <Modal title="Delete the page" open={open} onClose={onClose}>
      <p>
        Delete "{node.title}"? The links that point to it will become plain text. Until the change
        is saved, you can undo it from the list of changes.
      </p>
      {count > 0 && (
        <label className="check">
          <input
            type="checkbox"
            checked={recursive}
            onChange={(e) => setRecursive(e.target.checked)}
          />
          <span>
            Also delete the <strong>{count}</strong> page(s) of this branch (recursive deletion).
          </span>
        </label>
      )}
      <div className="actions">
        <button type="button" className="oe-button oe-button--ghost" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="oe-button"
          style={{ background: "var(--oe-color-danger)" }}
          disabled={count > 0 && !recursive}
          onClick={() => void remove()}
        >
          Delete
        </button>
      </div>
    </Modal>
  );
}

/**
 * Makes a page public or private in one click (§6.2): public with its private ancestors (a public
 * page has no private ancestor) and, for a knowledge item, its flashcards — every other page as it
 * was; private with its whole branch. The change waits to be saved, like any other.
 */
export async function toggleVisibility(nodeId: string): Promise<void> {
  const { workspace, stage } = useWiki.getState();
  if (!workspace?.derived) return;
  const tree = workspace.tree;
  const node = tree.nodes.get(nodeId);
  if (!node) return;
  const makingPublic = !node.isPublic;
  const assignments = makingPublic
    ? makePublicAloneAssignments(tree, nodeId)
    : makePrivateAssignments(tree, nodeId);
  if (assignments.size === 0) {
    toast("No visibility change.");
    return;
  }
  const above = planMakePublic(tree, nodeId).privateAncestors.length;
  const below = descendants(tree, nodeId).filter((d) => d.isPublic).length;
  try {
    const changes = await applyVisibility(workspace, assignments);
    await stage(
      changes,
      makingPublic ? `Make "${node.title}" public` : `Make "${node.title}" private`,
    );
    toast(
      makingPublic
        ? `"${node.title}" made public${above > 0 ? `, with ${plural(above, "page")} above it` : ""} (waiting to be saved).`
        : `"${node.title}" made private${below > 0 ? `, with ${plural(below, "public page")} of its branch` : ""} (waiting to be saved).`,
      "success",
    );
  } catch (error) {
    toast(errorMessage(error), "error");
  }
}

/**
 * The visibility of a page; for whoever can edit it, a button: one click makes the page public or
 * private (see `toggleVisibility`).
 */
export function VisibilityToggle({ node, compact = false }: { node: WikiNode; compact?: boolean }) {
  const editable = useCanEdit();
  const [busy, setBusy] = useState(false);
  const visibility = node.isPublic ? "public" : "private";
  if (!editable || node.virtual)
    return <VisibilityBadge visibility={visibility} compact={compact} />;
  const Icon = node.isPublic ? Globe : Lock;
  const label = node.isPublic ? `Make "${node.title}" private` : `Make "${node.title}" public`;
  return (
    <button
      type="button"
      className={`visibility visibility-toggle${compact ? "" : ` oe-badge${node.isPublic ? " oe-badge--success" : ""}`}`}
      aria-label={label}
      title={`${node.isPublic ? "Public: visible to everyone" : "Private: visible to you only"} — click to make it ${node.isPublic ? "private" : "public"}`}
      disabled={busy}
      onClick={(event) => {
        // Not a click on the card that holds it.
        event.stopPropagation();
        setBusy(true);
        void toggleVisibility(node.id).finally(() => setBusy(false));
      }}
    >
      <Icon aria-hidden="true" />
      {!compact && <span>{node.isPublic ? "Public" : "Private"}</span>}
    </button>
  );
}
