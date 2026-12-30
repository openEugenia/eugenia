/** A wiki written by an earlier version: its owner converts it before going on. */
import { useState } from "react";
import { FORMAT } from "@openeugenia/core";
import { ErrorBox } from "../components/common.tsx";
import { repoLabel } from "../lib/repo.ts";
import { href, openRepo } from "../lib/router.ts";
import { errorMessage } from "../store/ui.ts";
import { useWiki } from "../store/wiki.ts";

export function ConversionView() {
  const conversion = useWiki((s) => s.conversion);
  const source = useWiki((s) => s.resolved?.source);
  const online = useWiki((s) => s.online);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!conversion || !source) return null;

  const convert = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await useWiki.getState().convert();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  const written = conversion.changes.filter((c) => c.op !== "delete").length;
  return (
    <div className="page">
      <h1>{repoLabel(source)}</h1>
      <p>
        This wiki was written by an earlier version of Eugenia. It must be converted to the current
        format (format {FORMAT}) before you go on.
      </p>
      <ul>
        <li>
          Your pages, sources, flashcards, discussions and quizzes are all kept, with their
          identifiers and your mastery.
        </li>
        <li>
          {written} file{written === 1 ? " is" : "s are"} written again, in one commit: the history
          of your repository keeps the wiki as it is now.
        </li>
        <li>
          Afterwards, an earlier version of Eugenia (the command line, the publication workflow)
          cannot read this wiki: update it too.
        </li>
      </ul>
      {conversion.notes.length > 0 && (
        <section>
          <h2>To check afterwards</h2>
          <ul>
            {conversion.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </section>
      )}
      {error && <ErrorBox title="The wiki was not converted">{error}</ErrorBox>}
      <div className="actions actions--start" style={{ marginTop: "1rem" }}>
        <button
          type="button"
          className="oe-button"
          disabled={busy || !online}
          onClick={() => void convert()}
        >
          {busy ? "Converting…" : "Convert the wiki"}
        </button>
        <a className="oe-button oe-button--ghost" href={href({ name: "settings" })}>
          Settings
        </a>
        <button type="button" className="oe-button oe-button--ghost" onClick={() => openRepo(null)}>
          Home
        </button>
      </div>
      {!online && <p>You are offline: convert it when the network is back.</p>}
    </div>
  );
}
