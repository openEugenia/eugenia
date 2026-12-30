/**
 * Import from the public wiki of someone else: the user copies a category, a knowledge item or a
 * reference into their own wiki, then follows what changes in its source. Nothing is replaced
 * without them, and when both versions have changed, they compare them and choose.
 */
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { ArrowDownToLine, FolderOpen, GitFork, RefreshCw } from "lucide-react";
import {
  canBeImported,
  checkImports,
  descendants,
  hierarchyAncestors,
  importAdded,
  importedRepos,
  importPage,
  importSource,
  keepImport,
  updateImports,
  versionText,
  type FileChange,
  type PageImport,
  type WikiNode,
  type WikiTree,
} from "@openeugenia/core";
import type { ImportCheck, ImportSource, ImportStatus, Problem } from "@openeugenia/mood";
import { ErrorBox, InfoBox, Spinner, TypeIcon, typeLabel } from "../components/common.tsx";
import { Diff } from "../components/Diff.tsx";
import { NodeList, NodePicker } from "../components/NodePicker.tsx";
import { plural } from "../lib/format.ts";
import { useCanEdit, useDerived } from "../lib/hooks.ts";
import { openPublicWiki, parseWikiAddress, sourceAt, wikiUrl } from "../lib/imports.ts";
import { parseRepo, repoLabel, type RepoRef } from "../lib/repo.ts";
import { href, navigate, urlOf } from "../lib/router.ts";
import type { Workspace } from "../lib/workspace.ts";
import { errorMessage, toast } from "../store/ui.ts";
import { useWiki } from "../store/wiki.ts";

/** Saves what an import changes, in one commit. */
async function save(changes: readonly FileChange[], message: string): Promise<void> {
  if (changes.length === 0) return;
  const { stage, commit } = useWiki.getState();
  await stage(changes, message);
  await commit(
    message,
    changes.map((c) => c.path),
  );
}

const labelOf = (repo: string): string => {
  const ref = parseRepo(repo);
  return ref ? repoLabel(ref) : repo;
};

export function ImportView({ from, id, into }: { from?: string; id?: string; into?: string }) {
  const editable = useCanEdit();
  return (
    <div className="page">
      <h1>Import from another wiki</h1>
      <p className="muted">
        Copy a category, a knowledge item or a reference of a public wiki into yours, with
        everything it contains. The copy is yours: you can move it, change it, and learn it with
        your quizzes. When its source changes, you choose whether to take the new version.
      </p>
      {editable ? (
        <>
          <NewImport
            {...(from ? { from } : {})}
            {...(id ? { id } : {})}
            {...(into ? { into } : {})}
          />
          <ImportedPages />
        </>
      ) : (
        <InfoBox>Pages are imported into your own wiki, opened with your token.</InfoBox>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// A new import
// ---------------------------------------------------------------------------

interface Opened {
  ref: RepoRef;
  wiki: Workspace;
}

function NewImport({ from, id, into }: { from?: string; id?: string; into?: string }) {
  const [address, setAddress] = useState(from ?? "");
  const [opened, setOpened] = useState<Opened | null>(null);
  const [selected, setSelected] = useState<WikiNode | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const open = useCallback(async (input: string, page?: string): Promise<void> => {
    const target = parseWikiAddress(input);
    if (!target) {
      setError("Give the address of a public wiki, or its GitHub repository as owner/name.");
      return;
    }
    setLoading(true);
    setError(null);
    setOpened(null);
    setSelected(null);
    try {
      const wiki = await openPublicWiki(target.ref);
      setOpened({ ref: target.ref, wiki });
      const node = wiki.tree.nodes.get(page ?? target.id ?? "");
      if (node && canBeImported(node)) setSelected(node);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (from) void open(from, id);
  }, [from, id, open]);

  return (
    <section className="section">
      <form
        className="oe-field"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void open(address);
        }}
      >
        <label className="oe-label" htmlFor="wiki-address">
          Public wiki
        </label>
        <div className="toolbar">
          <input
            id="wiki-address"
            className="oe-input"
            style={{ flex: 1, minWidth: "14rem" }}
            placeholder="owner/name, or the address of one of its pages"
            value={address}
            onChange={(e) => {
              setAddress(e.target.value);
              setError(null);
            }}
            aria-invalid={error ? true : undefined}
            autoComplete="off"
            spellCheck={false}
          />
          <button
            type="submit"
            className="oe-button oe-button--secondary"
            disabled={loading || address.trim() === ""}
          >
            <FolderOpen aria-hidden="true" /> Open
          </button>
        </div>
      </form>
      {loading && (
        <p className="muted">
          <Spinner small /> Reading the wiki…
        </p>
      )}
      {error && <ErrorBox title="This wiki cannot be opened">{error}</ErrorBox>}
      {opened && !selected && (
        <div className="section">
          <p>
            What do you want to import from <strong>{opened.wiki.config.title}</strong>?
          </p>
          <NodeList tree={opened.wiki.tree} filter={canBeImported} onSelect={setSelected} />
        </div>
      )}
      {opened && selected && (
        <Destination
          key={selected.id}
          opened={opened}
          page={selected}
          {...(into ? { into } : {})}
          onBack={() => setSelected(null)}
        />
      )}
    </section>
  );
}

/** What comes with a page: `3 categories, 12 knowledge items and the 4 references they cite`. */
function contentsOf(tree: WikiTree, page: WikiNode): string {
  const branch = descendants(tree, page.id);
  const count = (type: WikiNode["type"]): number => branch.filter((n) => n.type === type).length;
  const cited = new Set([page, ...branch].flatMap((n) => n.refs)).size;
  const parts = [
    [count("category"), "subcategory", "subcategories"],
    [count("knowledge"), "knowledge item", "knowledge items"],
    [count("flashcard"), "flashcard", "flashcards"],
    [cited, "cited reference", "cited references"],
  ] as const;
  return parts
    .filter(([n]) => n > 0)
    .map(([n, one, many]) => plural(n, one, many))
    .join(", ");
}

function Destination({
  opened,
  page,
  into,
  onBack,
}: {
  opened: Opened;
  page: WikiNode;
  into?: string;
  onBack(): void;
}) {
  const { tree } = useDerived();
  const [parentId, setParentId] = useState(into && tree.nodes.has(into) ? into : tree.rootId);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<Problem[]>([]);
  const parent = tree.nodes.get(parentId) ?? tree.nodes.get(tree.rootId)!;
  const contents = contentsOf(opened.wiki.tree, page);
  const isHere = tree.nodes.has(page.id);
  const isReference = page.type === "reference";

  const run = async (): Promise<void> => {
    const { workspace } = useWiki.getState();
    if (!workspace) return;
    setBusy(true);
    try {
      const source = importSource(wikiUrl(opened.ref), opened.wiki);
      const found = await importPage(workspace, source, page, { parentId: parent.id });
      if (found.count === 0) {
        toast(`"${page.title}" is already in your wiki, with everything it contains.`);
        return;
      }
      await save(found.changes, `Import — ${page.title} (${repoLabel(opened.ref)})`);
      toast(`"${page.title}" is in your wiki.`, "success");
      if (found.problems.length === 0) navigate({ name: "node", id: found.id });
      else setProblems(found.problems);
    } catch (e) {
      toast(errorMessage(e), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="oe-card section">
      <h2 className="oe-card__title child-card__title">
        <TypeIcon node={page} /> {page.title}
      </h2>
      <p className="muted small">
        {typeLabel(page)} of{" "}
        <a href={urlOf(opened.ref, { name: "node", id: page.id })} target="_blank" rel="noreferrer">
          {opened.wiki.config.title}
        </a>
        {contents && `, with ${contents}`}
      </p>
      {page.description && <p>{page.description}</p>}
      {isHere ? (
        <InfoBox>
          It is already in your wiki: importing it again only brings what it has gained since.
        </InfoBox>
      ) : (
        <p>
          {isReference ? "It goes into your library, filed in" : "It goes into"}{" "}
          <button
            type="button"
            className="oe-button oe-button--ghost oe-button--sm"
            onClick={() => setPicking(true)}
          >
            <TypeIcon node={parent} />{" "}
            {[...hierarchyAncestors(tree, parent), parent].map((n) => n.title).join(" › ")}
          </button>
        </p>
      )}
      {problems.length > 0 && (
        <InfoBox kind="warning" title="Imported, but to check">
          <ul>
            {problems.map((p) => (
              <li key={`${p.path}${p.code}${p.attribute}`}>
                {p.message} <span className="muted small">({p.path})</span>
              </li>
            ))}
          </ul>
        </InfoBox>
      )}
      <div className="actions actions--start">
        <button type="button" className="oe-button" disabled={busy} onClick={() => void run()}>
          {busy ? <Spinner small label="Importing" /> : <ArrowDownToLine aria-hidden="true" />}{" "}
          Import
        </button>
        <button type="button" className="oe-button oe-button--ghost" onClick={onBack}>
          Choose another page
        </button>
      </div>
      <NodePicker
        open={picking}
        title={isReference ? "File it in…" : "Put it in…"}
        tree={tree}
        filter={isOwnCategory}
        onClose={() => setPicking(false)}
        onSelect={(node) => {
          setParentId(node.id);
          setPicking(false);
        }}
      />
    </div>
  );
}

const isOwnCategory = (node: WikiNode): boolean =>
  node.type === "category" && node.space === "wiki";

// ---------------------------------------------------------------------------
// The pages that were imported
// ---------------------------------------------------------------------------

function ImportedPages() {
  const workspace = useWiki((s) => s.workspace)!;
  const version = useWiki((s) => s.version);
  const online = useWiki((s) => s.online);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const repos = useMemo(() => importedRepos(workspace), [workspace, version]);
  // The sources are read once, until the user asks to check again.
  const [sources, setSources] = useState(() => new Map<string, Promise<Source>>());
  const [checks, setChecks] = useState<ImportCheck[] | null>(null);
  const any = repos.length > 0;

  useEffect(() => {
    if (!any || !online) return;
    let left = false;
    const open = (repo: string): Promise<Source> => {
      const reading = sources.get(repo) ?? sourceAt(repo);
      sources.set(repo, reading);
      return reading;
    };
    checkImports(workspace, open).then(
      (found) => !left && setChecks(found),
      (e: unknown) => !left && toast(errorMessage(e), "error"),
    );
    return () => {
      left = true;
    };
  }, [workspace, version, online, any, sources]);

  if (!any) return null;
  return (
    <section className="section" aria-label="Imported pages">
      <div className="section__head">
        <h2>Imported pages</h2>
        <button
          type="button"
          className="oe-button oe-button--ghost oe-button--sm"
          disabled={!online || !checks}
          onClick={() => {
            setChecks(null);
            setSources(new Map());
          }}
        >
          <RefreshCw aria-hidden="true" /> Check again
        </button>
      </div>
      {!online && <InfoBox>Comparing them with their sources needs the network.</InfoBox>}
      {online && !checks && (
        <p className="muted">
          <Spinner small /> Comparing them with their sources…
        </p>
      )}
      {checks &&
        repos.map((repo) => (
          <SourcePages key={repo} repo={repo} checks={checks.filter((c) => c.repo === repo)} />
        ))}
    </section>
  );
}

type Source = ImportSource | undefined;

const BADGES: Partial<Record<ImportStatus, { label: string; kind: string }>> = {
  update: { label: "Update available", kind: "info" },
  conflict: { label: "Changed here and in its source", kind: "warning" },
  gone: { label: "No longer in its source", kind: "warning" },
};

/** The pages that come from one wiki: only those that need something are listed. */
function SourcePages({ repo, checks }: { repo: string; checks: ImportCheck[] }) {
  const [busy, setBusy] = useState(false);
  const all = (status: ImportStatus): boolean => checks.every((c) => c.status === status);
  const updates = checks.filter((c) => c.status === "update");
  const listed = checks.filter((c) => c.status in BADGES || c.added.length > 0);
  const current = checks.filter((c) => c.status === "current").length;
  const label = labelOf(repo);
  const ref = parseRepo(repo);

  /** Runs an operation on the wiki as it is now, then saves what it changes. */
  const act = async (
    message: string,
    operation: (workspace: Workspace) => Promise<FileChange[] | PageImport>,
  ): Promise<void> => {
    const { workspace } = useWiki.getState();
    if (!workspace) return;
    setBusy(true);
    try {
      const result = await operation(workspace);
      await save(Array.isArray(result) ? result : result.changes, `${message} (${label})`);
      const problems = Array.isArray(result) ? [] : result.problems;
      if (problems[0]) toast(problems[0].message, "error");
    } catch (e) {
      toast(errorMessage(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const title = (
    <h3 style={{ fontSize: "var(--oe-font-size-md)" }}>
      <GitFork aria-hidden="true" className="inline-icon" />{" "}
      {ref ? (
        <a href={urlOf(ref, { name: "root" })} target="_blank" rel="noreferrer">
          {label}
        </a>
      ) : (
        label
      )}
    </h3>
  );
  if (all("unknown"))
    return (
      <div className="section">
        {title}
        <InfoBox kind="warning" title="It cannot be read now">
          {errorMessage(checks[0]?.error)}
        </InfoBox>
      </div>
    );
  if (all("gone"))
    return (
      <div className="section">
        {title}
        <InfoBox kind="warning" title="It is not published any more">
          Your copies ({plural(checks.length, "page")}) stay as they are.
        </InfoBox>
      </div>
    );
  return (
    <div className="section">
      <div className="section__head">
        {title}
        {updates.length > 1 && (
          <button
            type="button"
            className="oe-button oe-button--secondary oe-button--sm"
            disabled={busy}
            onClick={() =>
              void act(`Update of ${plural(updates.length, "imported page")}`, (workspace) =>
                updateImports(workspace, updates),
              )
            }
          >
            <ArrowDownToLine aria-hidden="true" /> Update the {updates.length} pages
          </button>
        )}
      </div>
      <ul className="link-list">
        {listed.map((check) => (
          <ImportedPage key={check.node.id} check={check} busy={busy} act={act} />
        ))}
      </ul>
      {current > 0 && <p className="muted small">{plural(current, "page")} up to date.</p>}
    </div>
  );
}

function ImportedPage({
  check,
  busy,
  act,
}: {
  check: ImportCheck;
  busy: boolean;
  act(
    message: string,
    operation: (workspace: Workspace) => Promise<FileChange[] | PageImport>,
  ): Promise<void>;
}) {
  const { node, status, added } = check;
  const [versions, setVersions] = useState<{ mine: string; theirs: string } | null>(null);
  const badge = BADGES[status];
  const canUpdate = status === "update" || status === "conflict";
  // What was compared may not be what would be written any more.
  useEffect(() => setVersions(null), [check]);

  const compare = async (): Promise<void> => {
    if (versions) return setVersions(null);
    const { workspace } = useWiki.getState();
    const mine = workspace?.repository.get(node.id);
    if (!workspace || !mine) return;
    try {
      const { file } = await updateImports(workspace, [check]);
      setVersions({ mine: versionText(mine.toString()), theirs: versionText(file) });
    } catch (e) {
      toast(errorMessage(e), "error");
    }
  };

  const small = "oe-button oe-button--ghost oe-button--sm";
  return (
    <li>
      <a href={href({ name: "node", id: node.id })}>{node.title}</a>
      {badge && <span className={`oe-badge oe-badge--${badge.kind}`}>{badge.label}</span>}
      {canUpdate && (
        <>
          <button
            type="button"
            className={small}
            aria-expanded={versions !== null}
            onClick={() => void compare()}
          >
            Compare
          </button>
          <button
            type="button"
            className={small}
            disabled={busy}
            onClick={() =>
              void act(`Update — ${node.title}`, (workspace) => updateImports(workspace, [check]))
            }
          >
            {status === "conflict" ? "Take the new version" : "Update"}
          </button>
          <button
            type="button"
            className={small}
            disabled={busy}
            onClick={() =>
              void act(`Version kept — ${node.title}`, (workspace) => keepImport(workspace, check))
            }
          >
            Keep mine
          </button>
        </>
      )}
      {added.length > 0 && (
        <>
          <span className="muted small">New there: {added.map((n) => n.title).join(", ")}</span>
          <button
            type="button"
            className={small}
            disabled={busy}
            onClick={() =>
              void act(`Import — ${added.map((n) => n.title).join(", ")}`, (workspace) =>
                importAdded(workspace, check),
              )
            }
          >
            Import
          </button>
        </>
      )}
      {versions && (
        <div className="oe-card import-versions">
          <p className="muted small diff">
            From your version to the new one: <del>removed</del>, <ins>added</ins>.
          </p>
          <Diff before={versions.mine} after={versions.theirs} />
        </div>
      )}
    </li>
  );
}
