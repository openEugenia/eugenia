/**
 * A file added to the library from the graph (§8.1): a recording, a PDF or a text becomes a
 * reference, its text as its content, filed in a category if given, saved in one commit, then
 * indexed like any other reference. A recording, whatever its size, is only transcribed into plain
 * text: the recording itself is never kept in the repository (beyond what the transcription
 * model takes at once, it is cut into parts, transcribed one after the other). A PDF or a text is
 * kept beside its reference, as its original (a personal file, never published).
 */
import { createPage, joinPath, type FileChange, type ReferenceKind } from "@openeugenia/core";
import { paragraphs } from "@openeugenia/mood/text";
import { transcriptionProvider } from "./ai.ts";
import { audioDuration, audioLimits, needsParts, splitAudio } from "./audio.ts";
import { fileToBase64, safeFileName } from "./files.ts";
import { autoIndex } from "./indexing.ts";
import { useWiki } from "../store/wiki.ts";

/** The extensions of the recordings (when the browser gives no type). */
const AUDIO = /\.(mp3|m4a|wav|ogg|oga|opus|flac|aac|webm|weba|mp4|mpeg|mpga)$/i;

/** The kinds of files the library takes. */
export const IMPORT_ACCEPT =
  "audio/*,.mp3,.m4a,.wav,.ogg,.opus,.flac,.aac,.webm,application/pdf,.pdf,text/plain,.txt,.md";

/**
 * Beyond this size, a file is not kept in the repository (GitHub refuses 100 MB): a PDF or a
 * text (a recording is not kept).
 */
export const MAX_IMPORT_BYTES = 50 * 1024 * 1024;

export type ImportKind = "audio" | "pdf" | "text";

export function importKind(file: Pick<File, "name" | "type">): ImportKind | null {
  if (file.type.startsWith("audio/") || AUDIO.test(file.name)) return "audio";
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) return "pdf";
  if (file.type.startsWith("text/") || /\.(txt|md|markdown)$/i.test(file.name)) return "text";
  return null;
}

/** What the import is doing, for the user. */
export type ImportStep = "reading" | "splitting" | "transcribing" | "saving";

/** The title of a reference from its file name: without its extension, its separators as spaces. */
export function titleFromFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name;
  const dot = base.lastIndexOf(".");
  const stem = (dot > 0 ? base.slice(0, dot) : base).replace(/[_]+/g, " ").trim();
  return stem || "Recording";
}

/**
 * The text of a recording: transcribed at once, or part after part when it is longer or larger
 * than what the model takes at once (`onStep`: the part being transcribed, `2/7`).
 */
async function transcribe(
  file: File,
  isPrivate: boolean,
  onStep?: (step: ImportStep, detail?: string) => void,
): Promise<string> {
  const { AIError, transcribeAudio } = await import("@openeugenia/ai");
  const provider = await transcriptionProvider(isPrivate);
  const limits = audioLimits(provider.info.label);
  if (!needsParts(file.size, await audioDuration(file), limits)) {
    onStep?.("transcribing");
    return transcribeAudio(provider, file, { name: file.name });
  }
  if (!provider.transcribe) return transcribeAudio(provider, file);
  onStep?.("splitting");
  const parts = await splitAudio(file);
  const texts: string[] = [];
  for (const [i, part] of parts.entries()) {
    onStep?.("transcribing", `${i + 1}/${parts.length}`);
    texts.push(await provider.transcribe(part, { name: `part-${i + 1}.wav` }));
  }
  const text = texts.join(" ").trim();
  if (!text) throw new AIError("invalid_output", "Nothing was understood in this recording.");
  return paragraphs(text);
}

/**
 * Adds a file to the library as a reference (filed in `category`, if given): its text read (a
 * recording transcribed, and not kept), a PDF or a text kept beside it; saved in one commit, then
 * indexed. Returns the identifier of the new reference.
 */
export async function importSourceFile(
  file: File,
  options: { category?: string; onStep?(step: ImportStep, detail?: string): void } = {},
): Promise<string> {
  const kind = importKind(file);
  if (!kind) throw new Error(`"${file.name}": only recordings, PDFs and texts can be added.`);
  if (kind !== "audio" && file.size > MAX_IMPORT_BYTES) {
    throw new Error(
      `"${file.name}" is too large (${Math.round(file.size / 1024 / 1024)} MB): at most ${MAX_IMPORT_BYTES / 1024 / 1024} MB can be kept in your repository.`,
    );
  }
  const { workspace } = useWiki.getState();
  if (!workspace) throw new Error("No wiki open.");
  const library = workspace.tree.nodes.get(workspace.tree.libraryId)!;
  // A new reference is private unless the library and the configuration say otherwise.
  const isPrivate = !(library.isPublic && workspace.config.default_visibility === "public");
  let text: string;
  let referenceKind: ReferenceKind;
  if (kind === "audio") {
    text = await transcribe(file, isPrivate, options.onStep);
    referenceKind = "audio";
  } else if (kind === "pdf") {
    options.onStep?.("reading");
    const { pdfToText } = await import("./pdf.ts");
    text = (await pdfToText(file)).text;
    referenceKind = "document";
  } else {
    options.onStep?.("reading");
    text = (await file.text()).trim();
    referenceKind = "document";
  }
  options.onStep?.("saving");
  const { workspace: ws, stage, commit } = useWiki.getState();
  if (!ws) throw new Error("No wiki open.");
  // The original is kept beside a PDF or a text; a recording only leaves its transcription.
  const fileName = kind === "audio" ? undefined : safeFileName(file.name);
  const title = titleFromFileName(file.name);
  const page = createPage(ws, {
    parentPath: library.path,
    parentIsPublic: library.isPublic,
    title,
    type: "reference",
    kind: referenceKind,
    ...(fileName ? { file: fileName } : {}),
    ...(options.category && options.category !== ws.tree.rootId
      ? { category: options.category }
      : {}),
    body: text,
  });
  const changes: FileChange[] = [page.change];
  if (fileName) {
    changes.push({
      op: "write-binary",
      path: joinPath(page.path, fileName),
      base64: await fileToBase64(file),
    });
  }
  const message = `Reference — ${title}`;
  await stage(changes, message);
  await commit(
    message,
    changes.map((c) => c.path),
  );
  // Indexed like any other reference (if automatic indexing is on).
  void autoIndex([page.id]);
  return page.id;
}
