/**
 * A file added to the library from the graph (§8.1): a recording, a PDF or a text becomes a
 * source — its text (a recording transcribed into plain text, the text of a PDF) as its content,
 * the file itself kept beside it as its original (a personal file, never published) —, filed in
 * a category if given, saved in one commit, then indexed like any other source.
 */
import { createPage, joinPath, type FileChange, type SourceKind } from "@openeugenia/core";
import { transcriptionProvider } from "./ai.ts";
import { fileToBase64, safeFileName } from "./files.ts";
import { autoIndex } from "./indexing.ts";
import { useWiki } from "../store/wiki.ts";

/** The extensions of the recordings (when the browser gives no type). */
const AUDIO = /\.(mp3|m4a|wav|ogg|oga|opus|flac|aac|webm|weba|mp4|mpeg|mpga)$/i;

/** The kinds of files the library takes. */
export const IMPORT_ACCEPT =
  "audio/*,.mp3,.m4a,.wav,.ogg,.opus,.flac,.aac,.webm,application/pdf,.pdf,text/plain,.txt,.md";

/** Beyond this size, a file is not kept in the repository (GitHub refuses 100 MB). */
export const MAX_IMPORT_BYTES = 50 * 1024 * 1024;

export type ImportKind = "audio" | "pdf" | "text";

export function importKind(file: Pick<File, "name" | "type">): ImportKind | null {
  if (file.type.startsWith("audio/") || AUDIO.test(file.name)) return "audio";
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) return "pdf";
  if (file.type.startsWith("text/") || /\.(txt|md|markdown)$/i.test(file.name)) return "text";
  return null;
}

/** What the import is doing, for the user. */
export type ImportStep = "reading" | "transcribing" | "saving";

/** The title of a source from its file name: without its extension, its separators as spaces. */
export function titleFromFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name;
  const dot = base.lastIndexOf(".");
  const stem = (dot > 0 ? base.slice(0, dot) : base).replace(/[_]+/g, " ").trim();
  return stem || "Recording";
}

/**
 * Adds a file to the library as a source (filed in `category`, if given): its text read (a
 * recording transcribed), the file kept beside it; saved in one commit, then indexed. Returns the
 * identifier of the new source.
 */
export async function importSourceFile(
  file: File,
  options: { category?: string; onStep?(step: ImportStep): void } = {},
): Promise<string> {
  const kind = importKind(file);
  if (!kind) throw new Error(`"${file.name}": only recordings, PDFs and texts can be added.`);
  if (file.size > MAX_IMPORT_BYTES) {
    throw new Error(
      `"${file.name}" is too large (${Math.round(file.size / 1024 / 1024)} MB): at most ${MAX_IMPORT_BYTES / 1024 / 1024} MB can be kept in your repository.`,
    );
  }
  const { workspace } = useWiki.getState();
  if (!workspace) throw new Error("No wiki open.");
  const library = workspace.tree.nodes.get(workspace.tree.libraryId)!;
  // A new source is private unless the library and the configuration say otherwise.
  const isPrivate = !(library.isPublic && workspace.config.default_visibility === "public");
  options.onStep?.(kind === "audio" ? "transcribing" : "reading");
  let text: string;
  let sourceKind: SourceKind;
  if (kind === "audio") {
    const { transcribeAudio } = await import("@openeugenia/ai");
    text = await transcribeAudio(await transcriptionProvider(isPrivate), file, { name: file.name });
    sourceKind = "audio";
  } else if (kind === "pdf") {
    const { pdfToText } = await import("./pdf.ts");
    text = (await pdfToText(file)).text;
    sourceKind = "document";
  } else {
    text = (await file.text()).trim();
    sourceKind = "document";
  }
  options.onStep?.("saving");
  const { workspace: ws, stage, commit } = useWiki.getState();
  if (!ws) throw new Error("No wiki open.");
  const fileName = safeFileName(file.name);
  const title = titleFromFileName(file.name);
  const page = createPage(ws, {
    parentPath: library.path,
    parentIsPublic: library.isPublic,
    title,
    type: "source",
    kind: sourceKind,
    file: fileName,
    ...(options.category && options.category !== ws.tree.rootId
      ? { category: options.category }
      : {}),
    body: text,
  });
  const changes: FileChange[] = [
    page.change,
    { op: "write-binary", path: joinPath(page.path, fileName), base64: await fileToBase64(file) },
  ];
  const message = `Source — ${title}`;
  await stage(changes, message);
  await commit(
    message,
    changes.map((c) => c.path),
  );
  // Indexed like any other source (if automatic indexing is on).
  void autoIndex([page.id]);
  return page.id;
}
