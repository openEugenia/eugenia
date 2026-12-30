/** The wiki a page was imported from, and the way into the user's own wiki for one of someone else. */
import { useEffect, useState } from "react";
import { ArrowDownToLine, GitFork } from "lucide-react";
import { canBeImported, type WikiNode } from "@openeugenia/core";
import { originOf } from "@openeugenia/mood";
import { listRecents, type RecentWiki } from "../lib/db.ts";
import { useCanEdit } from "../lib/hooks.ts";
import { parseRepo, repoLabel } from "../lib/repo.ts";
import { href, urlOf } from "../lib/router.ts";
import { useWiki } from "../store/wiki.ts";

export function Provenance({ node }: { node: WikiNode }) {
  const editable = useCanEdit();
  const workspace = useWiki((s) => s.workspace);
  const mine = workspace?.repository.at(node.path);
  const ref = parseRepo(mine && originOf(mine)?.repo);
  if (!ref) return null;
  return (
    <p className="muted small" style={{ marginTop: "1rem" }}>
      <GitFork aria-hidden="true" className="inline-icon" /> Imported from{" "}
      <a href={urlOf(ref, { name: "node", id: node.id })} target="_blank" rel="noreferrer">
        {repoLabel(ref)}
      </a>
      {editable && (
        <>
          {" · "}
          <a href={href({ name: "import" })}>Check for a new version</a>
        </>
      )}
    </p>
  );
}

/** In the public wiki of someone else: imports the page into the last wiki the user opened. */
export function ImportIntoMine({ node }: { node: WikiNode }) {
  const source = useWiki((s) => s.resolved?.source);
  const [mine, setMine] = useState<RecentWiki | undefined>();
  useEffect(() => {
    listRecents().then(
      (recents) => setMine(recents.find((r) => r.mode === "owner")),
      () => undefined,
    );
  }, []);
  const ref = parseRepo(mine?.repo);
  if (!mine || !ref || !source || !canBeImported(node)) return null;
  return (
    <a
      className="oe-button oe-button--ghost oe-button--sm"
      href={urlOf(ref, { name: "import", from: repoLabel(source), id: node.id })}
    >
      <ArrowDownToLine aria-hidden="true" /> Import into “{mine.title}”
    </a>
  );
}
