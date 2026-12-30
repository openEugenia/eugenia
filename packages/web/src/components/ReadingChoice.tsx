/** What Eugenia reads to answer, and how she searches: chosen by the user (see `useReading`). */
import type { SearchKind } from "@openeugenia/mood";
import { hasAI, hasEmbeddings } from "../lib/settings.ts";
import { SEARCH_KINDS, toggleKind, useReading } from "../store/reading.ts";
import { useSettings } from "../store/settings.ts";

const KINDS: Record<SearchKind, string> = {
  keywords: "By keywords",
  meaning: "By meaning",
  tree: "By reading the tree",
};

export function ReadingChoice() {
  const settings = useSettings((s) => s.settings);
  const { everything, kinds } = useReading();
  if (!hasAI(settings)) return null;
  const available = SEARCH_KINDS.filter((kind) => kind !== "meaning" || hasEmbeddings(settings));
  return (
    <div className="reading-choice">
      <fieldset>
        <legend>What Eugenia reads in a discussion</legend>
        {[false, true].map((whole) => (
          <label key={String(whole)} className="check">
            <input
              type="radio"
              name="reading-scope"
              checked={everything === whole}
              onChange={() => useReading.setState({ everything: whole })}
            />
            <span>
              {whole ? "The whole wiki" : "The element being discussed, and what it contains"}
            </span>
          </label>
        ))}
      </fieldset>
      <fieldset>
        <legend>How she searches</legend>
        {available.map((kind) => (
          <label key={kind} className="check">
            <input
              type="checkbox"
              checked={kinds.includes(kind)}
              onChange={() => toggleKind(kind, available)}
            />
            <span>{KINDS[kind]}</span>
          </label>
        ))}
      </fieldset>
    </div>
  );
}
