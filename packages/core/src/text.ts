/** Text and path helpers: those of MooD, and a few more. */
import { fromMarkdown } from "mdast-util-from-markdown";
import { isUnder, markdownToText, timestamp } from "@openeugenia/mood/text";

export * from "@openeugenia/mood/text";

/** ISO 8601 date, in UTC, to the second. */
export function isoTimestamp(date: Date = new Date()): string {
  return timestamp(date);
}

/** `2026-11-17-1030` (UTC), at the beginning of the folder of a discussion. */
export function fileStamp(date: Date = new Date()): string {
  const iso = date.toISOString();
  return `${iso.slice(0, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}`;
}

export function parseTime(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const t = Date.parse(value);
  return Number.isNaN(t) ? undefined : t;
}

/** Date encoded in a ULID. */
export function ulidTime(id: string): number {
  let t = 0;
  for (const c of id.slice(0, 10)) t = t * 32 + "0123456789ABCDEFGHJKMNPQRSTVWXYZ".indexOf(c);
  return t;
}

/** Folders and file of a path, below `root`; `null` if it is not under it. */
export function segmentsUnder(root: string, path: string): string[] | null {
  if (!isUnder(root, path)) return null;
  const rest = root === "" ? path : path.slice(root.length).replace(/^\//, "");
  return rest === "" ? [] : rest.split("/");
}

export function utf8(content: string): Uint8Array {
  return new TextEncoder().encode(content);
}

/** Bold passages, as plain text. */
export function boldParts(markdown: string): string[] {
  const out: string[] = [];
  const visit = (node: ReturnType<typeof fromMarkdown> | MarkdownNode): void => {
    if (node.type === "strong" && node.position) {
      const { start, end } = node.position;
      const text = markdownToText(markdown.slice(start.offset, end.offset));
      if (text) out.push(text);
    }
    if ("children" in node) for (const child of node.children) visit(child);
  };
  visit(fromMarkdown(markdown));
  return out;
}
type MarkdownNode = ReturnType<typeof fromMarkdown>["children"][number];
