/**
 * The view of each route of an open wiki. The app shows it as the page; the unified graph shows
 * it in a window over itself (its long activities: editor, quiz, discussion, extraction,
 * library, settings…), so that everything can be done from the graph.
 */
import { lazy } from "react";
import { ErrorBox } from "../components/common.tsx";
import { href, type Route } from "../lib/router.ts";
import { discussionViewKey } from "../lib/discussions.ts";
import { useWiki } from "../store/wiki.ts";
import { NodeView } from "./NodeView.tsx";
import { SettingsView } from "./SettingsView.tsx";

const EditorView = lazy(() => import("./EditorView.tsx").then((m) => ({ default: m.EditorView })));
const ExtractionView = lazy(() =>
  import("./ExtractionView.tsx").then((m) => ({ default: m.ExtractionView })),
);
const QuizView = lazy(() => import("./QuizView.tsx").then((m) => ({ default: m.QuizView })));
const DiscussionView = lazy(() =>
  import("./DiscussionView.tsx").then((m) => ({ default: m.DiscussionView })),
);
const AskView = lazy(() => import("./AskView.tsx").then((m) => ({ default: m.AskView })));
const GraphView = lazy(() => import("./GraphView.tsx").then((m) => ({ default: m.GraphView })));
const DashboardView = lazy(() =>
  import("./DashboardView.tsx").then((m) => ({ default: m.DashboardView })),
);
const SearchView = lazy(() => import("./SearchView.tsx").then((m) => ({ default: m.SearchView })));
const ChangesView = lazy(() =>
  import("./ChangesView.tsx").then((m) => ({ default: m.ChangesView })),
);
const SummariesView = lazy(() =>
  import("./SummariesView.tsx").then((m) => ({ default: m.SummariesView })),
);
const LibraryView = lazy(() =>
  import("./LibraryView.tsx").then((m) => ({ default: m.LibraryView })),
);
const DiscussionsView = lazy(() =>
  import("./DiscussionsView.tsx").then((m) => ({ default: m.DiscussionsView })),
);
const TasksView = lazy(() => import("./TasksView.tsx").then((m) => ({ default: m.TasksView })));
const ImportView = lazy(() => import("./ImportView.tsx").then((m) => ({ default: m.ImportView })));
const SectionView = lazy(() =>
  import("./SectionView.tsx").then((m) => ({ default: m.SectionView })),
);
export const NewWikiView = lazy(() =>
  import("./NewWikiView.tsx").then((m) => ({ default: m.NewWikiView })),
);

export function WikiRoute({ route }: { route: Route }) {
  const rootId = useWiki((s) => s.derived?.tree.rootId);
  const libraryId = useWiki((s) => s.derived?.tree.libraryId);
  switch (route.name) {
    case "root":
      // The unified graph is the home of the wiki.
      return rootId ? <GraphView state={route} /> : null;
    case "node":
      // The library root is the list of references.
      // The library root is the list of references; a section is a page of the index of a reference.
      return route.id === libraryId ? (
        <LibraryView />
      ) : route.section ? (
        <SectionView
          sourceId={route.id}
          sectionKey={route.section}
          key={`${route.id}#${route.section}`}
        />
      ) : (
        <NodeView id={route.id} key={route.id} />
      );
    case "library":
      return (
        <LibraryView
          {...(route.kind ? { kind: route.kind } : {})}
          {...(route.q ? { q: route.q } : {})}
          {...(route.category ? { category: route.category } : {})}
        />
      );
    case "discussions":
      return (
        <DiscussionsView
          {...(route.kind ? { kind: route.kind } : {})}
          {...(route.q ? { q: route.q } : {})}
          {...(route.category ? { category: route.category } : {})}
        />
      );
    case "edit":
      return <EditorView mode="edit" id={route.id} key={`edit-${route.id}`} />;
    case "new":
      return (
        <EditorView
          mode="new"
          parentId={route.parentId}
          type={route.type}
          {...(route.category ? { category: route.category } : {})}
          key={`new-${route.parentId}-${route.type}-${route.category ?? ""}`}
        />
      );
    case "extract":
      return (
        <ExtractionView
          {...(route.id ? { id: route.id } : {})}
          {...(route.discussion ? { discussion: route.discussion } : {})}
          {...(route.index ? { fromIndex: route.index } : {})}
          key={`extract-${route.id ?? ""}-${route.discussion ?? ""}-${route.index ?? ""}`}
        />
      );
    case "quiz":
      return (
        <QuizView
          id={route.id}
          {...(route.section ? { section: route.section } : {})}
          key={`quiz-${route.id}-${route.section ?? ""}`}
        />
      );
    case "discussion":
      return (
        <DiscussionView
          {...(route.path ? { path: route.path } : {})}
          {...(route.about ? { about: route.about } : {})}
          {...(route.kind ? { kind: route.kind } : {})}
          key={discussionViewKey(route)}
        />
      );
    case "ask":
      return <AskView {...(route.id ? { id: route.id } : {})} key={`ask-${route.id ?? ""}`} />;
    case "dashboard":
      return <DashboardView />;
    case "search":
      return <SearchView {...(route.q ? { q: route.q } : {})} />;
    case "settings":
      return <SettingsView />;
    case "changes":
      return <ChangesView />;
    case "summaries":
      return <SummariesView {...(route.id ? { rootId: route.id } : {})} />;
    case "tasks":
      return <TasksView />;
    case "import": {
      const { from, id, into } = route;
      return (
        <ImportView
          {...(from ? { from } : {})}
          {...(id ? { id } : {})}
          {...(into ? { into } : {})}
          key={`import-${from ?? ""}-${id ?? ""}-${into ?? ""}`}
        />
      );
    }
    case "new-wiki":
      return <NewWikiView />;
    default:
      return (
        <div className="page">
          <ErrorBox title="Page not found">
            This address does not match any view.{" "}
            <a href={href({ name: "root" })}>Back to the wiki</a>.
          </ErrorBox>
        </div>
      );
  }
}
