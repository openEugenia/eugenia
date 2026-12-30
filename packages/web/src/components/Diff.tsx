import { wordDiff } from "../lib/diff.ts";

/** What changes from a text to another, word by word. */
export function Diff({ before, after }: { before: string; after: string }) {
  return (
    <p className="diff">
      {wordDiff(before, after).map((part, i) =>
        part.kind === "added" ? (
          <ins key={i}>{part.text}</ins>
        ) : part.kind === "removed" ? (
          <del key={i}>{part.text}</del>
        ) : (
          <span key={i}>{part.text}</span>
        ),
      )}
    </p>
  );
}
