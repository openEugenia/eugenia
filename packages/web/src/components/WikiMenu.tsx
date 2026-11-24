/**
 * Menu of the unified graph (§9.2, view 0): everything the app does beyond one card — search,
 * questions about the whole wiki, the library, the discussions, new pages and notes, the
 * extraction of knowledge from a text, the dashboard, the sub-wiki descriptions, Eugenia's tasks,
 * the changes and the synchronization, the settings, the other wikis. They open in a window over
 * the graph (see `GraphView`); the actions on one card are in its own window (`GraphDetails`).
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Folder,
  GitCommit,
  Highlighter,
  House,
  LayoutDashboard,
  Library,
  ListChecks,
  MessageCircleQuestion,
  MessageSquare,
  MessagesSquare,
  Plus,
  RefreshCw,
  Search,
  Settings,
  StickyNote,
} from "lucide-react";
import { useCanEdit, useDerived, useIsOwner } from "../lib/hooks.ts";
import { href, navigate, openRepo } from "../lib/router.ts";

function Item({ to, icon, children }: { to: string; icon: ReactNode; children: ReactNode }) {
  return (
    <a className="oe-button oe-button--ghost oe-button--sm" href={to}>
      {icon} {children}
    </a>
  );
}

/** A labelled group of entries; nothing when it has none. */
function Group({ label, children }: { label: string; children: ReactNode[] }) {
  const entries = children.filter(Boolean);
  if (entries.length === 0) return null;
  return (
    <div className="graph-actions__group" role="group" aria-label={label}>
      <span className="graph-card__label">{label}</span>
      <div className="graph-actions__row">{entries}</div>
    </div>
  );
}

export function WikiMenu({ onClose }: { onClose(): void }) {
  const derived = useDerived();
  const owner = useIsOwner();
  const editable = useCanEdit();
  const [query, setQuery] = useState("");
  // The search field first, once the window is open (it opens after this renders).
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => field.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  const stale = owner
    ? [...derived.summaryStates.private.values(), ...derived.summaryStates.public.values()].filter(
        (s) => s.status === "stale" || s.status === "missing",
      ).length
    : 0;
  const { rootId, libraryId } = derived.tree;
  return (
    <div className="wiki-menu">
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          onClose();
          navigate({ name: "search", ...(query.trim() ? { q: query.trim() } : {}) });
        }}
      >
        <input
          className="oe-input"
          type="search"
          placeholder="Search the wiki…"
          aria-label="Search the wiki"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          ref={field}
        />
      </form>
      <Group label="Explore">
        {[
          <Item key="search" to={href({ name: "search" })} icon={<Search aria-hidden="true" />}>
            Search
          </Item>,
          <Item
            key="ask"
            to={href({ name: "ask" })}
            icon={<MessageCircleQuestion aria-hidden="true" />}
          >
            Questions about the wiki
          </Item>,
          <Item key="library" to={href({ name: "library" })} icon={<Library aria-hidden="true" />}>
            Library
          </Item>,
          <Item
            key="discussions"
            to={href({ name: "discussions" })}
            icon={<MessagesSquare aria-hidden="true" />}
          >
            Discussions
          </Item>,
          owner && (
            <Item
              key="dashboard"
              to={href({ name: "dashboard" })}
              icon={<LayoutDashboard aria-hidden="true" />}
            >
              Dashboard
            </Item>
          ),
        ]}
      </Group>
      <Group label="Add">
        {[
          editable && (
            <Item
              key="category"
              to={href({ name: "new", parentId: rootId, type: "category" })}
              icon={<Folder aria-hidden="true" />}
            >
              Category
            </Item>
          ),
          editable && (
            <Item
              key="source"
              to={href({ name: "new", parentId: libraryId, type: "source" })}
              icon={<Plus aria-hidden="true" />}
            >
              Source
            </Item>
          ),
          editable && (
            <Item
              key="extract"
              to={href({ name: "extract" })}
              icon={<Highlighter aria-hidden="true" />}
            >
              Extract knowledge from a text
            </Item>
          ),
          editable && (
            <Item
              key="discussion"
              to={href({ name: "discussion" })}
              icon={<MessageSquare aria-hidden="true" />}
            >
              Discussion
            </Item>
          ),
          editable && (
            <Item
              key="note"
              to={href({ name: "discussion", kind: "note" })}
              icon={<StickyNote aria-hidden="true" />}
            >
              Quick note
            </Item>
          ),
        ]}
      </Group>
      <Group label="Eugenia">
        {[
          owner && (
            <Item
              key="summaries"
              to={href({ name: "summaries" })}
              icon={<RefreshCw aria-hidden="true" />}
            >
              Sub-wiki descriptions
              {stale > 0 && (
                <span className="count-badge" aria-label={`${stale} stale or missing`}>
                  {stale}
                </span>
              )}
            </Item>
          ),
          owner && (
            <Item key="tasks" to={href({ name: "tasks" })} icon={<ListChecks aria-hidden="true" />}>
              Tasks and indexes
            </Item>
          ),
        ]}
      </Group>
      <Group label="Repository">
        {[
          owner && (
            <Item
              key="changes"
              to={href({ name: "changes" })}
              icon={<GitCommit aria-hidden="true" />}
            >
              Changes and synchronization
            </Item>
          ),
          <Item
            key="settings"
            to={href({ name: "settings" })}
            icon={<Settings aria-hidden="true" />}
          >
            Settings
          </Item>,
          <a
            key="home"
            className="oe-button oe-button--ghost oe-button--sm"
            href="./"
            onClick={(e) => {
              e.preventDefault();
              onClose();
              openRepo(null);
            }}
          >
            <House aria-hidden="true" /> Other wikis
          </a>,
        ]}
      </Group>
    </div>
  );
}
