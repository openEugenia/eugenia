/** Reading a Markdown file with a YAML frontmatter, whatever its keys hold. */
import { Document } from "yaml";
import { MarkdownDocument } from "@openeugenia/mood";

export interface ParsedDocument {
  data: Readonly<Record<string, unknown>>;
  body: string;
  /** The frontmatter is missing or cannot be read (the data is then empty). */
  error?: string;
}

export function parseDocument(text: string): ParsedDocument {
  const { data, content, error } = MarkdownDocument.parse(text);
  return { data, body: content, ...(error ? { error } : {}) };
}

export function stringifyYaml(data: Record<string, unknown>): string {
  return new Document(data).toString({ lineWidth: 0, flowCollectionPadding: false });
}

export function asString(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

export function asStringArray(value: unknown): string[] {
  const items = Array.isArray(value) ? value : [value];
  return items.map(asString).filter((v): v is string => v !== undefined && v !== "");
}

export function asNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return undefined;
}
