/** References cited by a knowledge item: on-the-fly creation of new library references. */
import {
  createPage,
  type FileChange,
  type ReferenceKind,
  type CitedReference,
  type WikiView,
} from "@openeugenia/core";

/** Reference to create in the library when saving. */
export interface NewSourceDraft {
  /** Temporary reference used in the list of references (`new:…`). */
  key: string;
  title: string;
  kind: ReferenceKind;
  url: string;
  authors: string;
}

export const NEW_SOURCE_PREFIX = "new:";

let counter = 0;
export function newSourceKey(): string {
  counter += 1;
  return `${NEW_SOURCE_PREFIX}${Date.now().toString(36)}${counter}`;
}

export function splitList(text: string): string[] {
  return text
    .split(/[,;]/)
    .map((t) => t.trim())
    .filter(Boolean);
}

/** Cleans a list of references (empty fields removed, empty references dropped). */
export function cleanSourceRefs(sources: readonly CitedReference[]): CitedReference[] {
  return sources
    .map(
      (s) =>
        Object.fromEntries(
          Object.entries(s).filter(([, v]) => typeof v === "string" && v.trim() !== ""),
        ) as CitedReference,
    )
    .filter((s) => s.ref || s.description || s.url);
}

/**
 * Creates the references added on the fly, and replaces their temporary identifier with the
 * final one. `reserved` receives the created paths (name collisions within a batch).
 */
export function materializeSources(
  view: Pick<WikiView, "config" | "files" | "tree">,
  sources: readonly CitedReference[],
  drafts: readonly NewSourceDraft[],
  reserved: string[],
): { sources: CitedReference[]; changes: FileChange[] } {
  const library = view.tree.nodes.get(view.tree.libraryId)!;
  const ids = new Map<string, string>();
  const changes: FileChange[] = [];
  for (const draft of drafts) {
    if (!sources.some((s) => s.ref === draft.key) || !draft.title.trim()) continue;
    const created = createPage(
      view,
      {
        parentPath: library.path,
        parentIsPublic: library.isPublic,
        title: draft.title,
        type: "reference",
        kind: draft.kind,
        authors: splitList(draft.authors),
        ...(draft.url.trim() ? { url: draft.url.trim() } : {}),
      },
      reserved,
    );
    reserved.push(created.indexPath);
    changes.push(created.change);
    ids.set(draft.key, created.id);
  }
  const resolved = cleanSourceRefs(
    sources
      .filter((s) => !s.ref?.startsWith(NEW_SOURCE_PREFIX) || ids.has(s.ref))
      .map((s) => (s.ref && ids.has(s.ref) ? { ...s, ref: ids.get(s.ref)! } : s)),
  );
  return { sources: resolved, changes };
}
