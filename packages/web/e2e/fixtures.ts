import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { buildPublication, gitBlobSha, loadWiki } from "@openeugenia/core";
import { FakeRepo, readDirectory } from "./fakes.ts";

export const DEMO_DIR = join(import.meta.dirname, "..", "..", "..", "examples", "demo-wiki");
export const TOKEN = "github_pat_test";

/** Private repository (demo wiki) and the public repository published from it. */
export async function demoRepos(): Promise<{ privateRepo: FakeRepo; publicRepo: FakeRepo }> {
  const files = readDirectory(DEMO_DIR);
  const privateRepo = new FakeRepo("alice/eugenia-wiki", files, true);
  const published = await publish(files, "alice/eugenia-wiki");
  return { privateRepo, publicRepo: new FakeRepo("alice/eugenia-wiki-public", published, false) };
}

/** The files of the public repository of a wiki. */
export async function publish(
  files: ReadonlyMap<string, Buffer>,
  privateRepo: string,
): Promise<Map<string, Buffer>> {
  const repoFiles = await Promise.all(
    [...files].map(async ([path, content]) => ({
      path,
      sha: await gitBlobSha(new Uint8Array(content)),
    })),
  );
  const readText = async (path: string): Promise<string> => files.get(path)!.toString("utf8");
  const wiki = await loadWiki({ files: repoFiles, readText });
  const publication = await buildPublication(wiki, {
    privateRepo,
    publicRepo: `${privateRepo}-public`,
  });
  if (!publication.ok) throw new Error("Invalid demo publication");
  const out = new Map<string, Buffer>();
  for (const file of publication.files)
    out.set(file.path, "content" in file ? Buffer.from(file.content) : files.get(file.copyFrom)!);
  return out;
}

export async function saveSettings(
  page: Page,
  options: { token?: string; anthropicKey?: string; autoSummarize?: boolean },
): Promise<void> {
  await page.goto("?view=/settings");
  await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
  // Descriptions re-evaluated in the background: off unless a test is about them.
  await page
    .getByLabel(/Re-evaluate the stale descriptions automatically/)
    .setChecked(options.autoSummarize === true);
  if (options.token)
    await page.getByLabel("Personal access token (fine-grained)").fill(options.token);
  if (options.anthropicKey) await page.getByLabel("Claude API key").fill(options.anthropicKey);
  await page.getByRole("button", { name: "Save the settings" }).click();
  if (options.anthropicKey) {
    // First AI configuration: question about private nodes.
    await expect(page.getByText("Private knowledge and AI")).toBeVisible();
    await page.getByRole("button", { name: "No, use my provider" }).click();
  }
  await expect(page.getByText("Settings saved.")).toBeVisible();
}

export function sidebar(page: Page) {
  return page.locator("aside.sidebar");
}

/**
 * The side tree, hidden at first (the graph is enough), shown for the tests that use it: once per
 * tab, so that a test can hide it again (or forget the choice) and reload.
 */
export async function showSideTree(page: Page): Promise<void> {
  await page.addInitScript(() => {
    if (sessionStorage.getItem("e2e:side-tree")) return;
    sessionStorage.setItem("e2e:side-tree", "set");
    if (localStorage.getItem("eugenia:sidebar") === null)
      localStorage.setItem("eugenia:sidebar", "shown");
  });
}

/**
 * Goes to an address of the app as one of its links does, without reloading it (what runs in the
 * background goes on); `page.goto` reloads the app.
 */
export async function browse(page: Page, url: string): Promise<void> {
  await page.evaluate((target) => {
    history.pushState(null, "", target);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, url);
}

/** Files of a discussion, by path in its folder: each message is in the one it answers. */
export function discussionFiles(
  repo: FakeRepo,
  name: string | RegExp,
): { path: string; text: string }[] {
  return repo.paths().flatMap((path) => {
    const [, folder = "", rest] = /^discussions\/([^/]+)\/(.+)$/.exec(path) ?? [];
    const matches = typeof name === "string" ? folder.endsWith(name) : name.test(folder);
    return rest && matches ? [{ path: rest, text: repo.read(path)! }] : [];
  });
}

/** The graph of the wiki, and its cards by title. */
export function graphOf(page: Page) {
  const graph = page.locator(".mood-canvas");
  const card = (title: string | RegExp) =>
    graph
      .locator(".react-flow__node")
      .filter({ has: page.locator(".mood-card__title", { hasText: title }) });
  const active = graph.locator(".react-flow__node:has(.is-active)");
  const title = active.locator(".mood-card__title");
  /** Makes a card the active one, the whole graph shown first (it is centered at 100%). */
  const pick = async (name: string | RegExp) => {
    // (A click while the view moves may miss: again, until the card is the active one.)
    await expect(async () => {
      await page.getByRole("button", { name: "Show everything" }).click();
      await card(name).click();
      await expect(title).toHaveText(name, { timeout: 2000 });
    }).toPass();
  };
  /** A message of a discussion. */
  const message = (text: string | RegExp) =>
    graph
      .locator(".react-flow__node:has(.mood-card--bubble .mood-card__message)")
      .filter({ hasText: text });
  /** The folded references or discussions of a card. */
  const group = (name: string) =>
    graph.locator(".react-flow__node:has(.mood-card--group)").filter({ hasText: name });
  return { graph, card, active, title, pick, message, group };
}
