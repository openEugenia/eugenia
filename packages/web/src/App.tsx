/** Application: choice of the view according to the open repository and the route. */
import { Suspense, useEffect } from "react";
import { pageById, reminders } from "@openeugenia/core";
import { AppShell } from "./components/AppShell.tsx";
import { ErrorBox, Loading } from "./components/common.tsx";
import { ErrorBoundary } from "./components/ErrorBoundary.tsx";
import { useDiscussionAutosave } from "./lib/conversation.ts";
import { useCanEdit } from "./lib/hooks.ts";
import { DialogHost, Toasts } from "./components/Modal.tsx";
import { href, openRepo, routeNodeId, useRepoParam, useRoute } from "./lib/router.ts";
import { repoKey, repoLabel } from "./lib/repo.ts";
import { useSettings } from "./store/settings.ts";
import { toast } from "./store/ui.ts";
import { useWiki } from "./store/wiki.ts";
import { ConversionView } from "./views/ConversionView.tsx";
import { HomeView } from "./views/HomeView.tsx";
import { SettingsView } from "./views/SettingsView.tsx";
import { NewWikiView, WikiRoute } from "./views/WikiRoute.tsx";

function useTheme(): void {
  const theme = useSettings((s) => s.settings.theme);
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "auto") delete root.dataset.theme;
    else root.dataset.theme = theme;
  }, [theme]);
}

export function App() {
  const loaded = useSettings((s) => s.loaded);
  const token = useSettings((s) => s.settings.githubToken);
  const repo = useRepoParam();
  const route = useRoute();
  const status = useWiki((s) => s.status);
  const error = useWiki((s) => s.error);
  const message = useWiki((s) => s.message);
  const derived = useWiki((s) => s.derived);
  const workspace = useWiki((s) => s.workspace);
  useTheme();
  // The discussions (messages, notes, quiz answers) are saved together, every minute.
  useDiscussionAutosave(useCanEdit());

  useEffect(() => {
    void useSettings.getState().load();
  }, []);

  const key = repo ? repoKey(repo) : null;
  useEffect(() => {
    if (!loaded) return;
    if (repo) void useWiki.getState().open(repo);
    else useWiki.getState().close();
    // Reopen when the token changes: the access mode may change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, loaded, token]);

  // Review reminders when the wiki opens (§8.3).
  useEffect(() => {
    if (!derived || workspace?.mode !== "owner") return;
    const groups = reminders(
      derived.tree,
      derived.mastery,
      derived.config.mastery.reminder_threshold,
    );
    const first = groups[0];
    if (first) {
      const count = first.cards.length;
      toast(
        `${count} flashcard${count === 1 ? "" : "s"} in "${first.category.title}" may be forgotten.`,
      );
    }
    // Only once each time a wiki opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspace?.key, derived !== null]);

  useEffect(() => {
    const node = derived ? pageById(derived.tree, routeNodeId(route)) : undefined;
    document.title = derived
      ? `${node ? `${node.title} — ` : ""}${derived.config.title} · Eugenia`
      : "Eugenia";
  }, [derived, route]);

  let content;
  if (!loaded) {
    content = <Loading />;
  } else if (!repo) {
    content =
      route.name === "settings" ? (
        <div className="main" style={{ height: "100%" }}>
          <SettingsView />
        </div>
      ) : route.name === "new-wiki" ? (
        <div className="main" style={{ height: "100%" }}>
          <Suspense fallback={<Loading />}>
            <NewWikiView />
          </Suspense>
        </div>
      ) : (
        <HomeView />
      );
  } else if (status === "error") {
    content = (
      <div className="main" style={{ height: "100%" }}>
        <div className="page">
          <h1>{repoLabel(repo)}</h1>
          <ErrorBox title="Cannot open this wiki">{error}</ErrorBox>
          <div className="actions actions--start" style={{ marginTop: "1rem" }}>
            <button
              type="button"
              className="oe-button"
              onClick={() => void useWiki.getState().open(repo)}
            >
              Try again
            </button>
            <a className="oe-button oe-button--ghost" href={href({ name: "settings" })}>
              Settings
            </a>
            <button
              type="button"
              className="oe-button oe-button--ghost"
              onClick={() => openRepo(null)}
            >
              Home
            </button>
          </div>
          {route.name === "settings" && <SettingsView />}
        </div>
      </div>
    );
  } else if (status === "outdated") {
    content = (
      <div className="main" style={{ height: "100%" }}>
        {route.name === "settings" ? <SettingsView /> : <ConversionView />}
      </div>
    );
  } else if (status !== "ready" || !derived) {
    content = <Loading message={message} />;
  } else if (derived.empty) {
    content = (
      <AppShell>
        <div className="page">
          <ErrorBox title="This repository does not contain a wiki yet">
            Initialize it from <a href={href({ name: "new-wiki" })}>the wiki creation page</a> or
            with <code>eugenia init</code>.
          </ErrorBox>
          {route.name === "new-wiki" && (
            <Suspense fallback={<Loading />}>
              <NewWikiView />
            </Suspense>
          )}
          {route.name === "settings" && <SettingsView />}
        </div>
      </AppShell>
    );
  } else {
    const current = pageById(derived.tree, routeNodeId(route));
    content = (
      <AppShell {...(current ? { currentId: current.id } : {})}>
        <ErrorBoundary resetKey={location.search}>
          <Suspense fallback={<Loading />}>
            <WikiRoute route={route} />
          </Suspense>
        </ErrorBoundary>
      </AppShell>
    );
  }

  return (
    <>
      {content}
      <DialogHost />
      <Toasts />
    </>
  );
}
