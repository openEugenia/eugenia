import { expect, test, type Page } from "@playwright/test";
import { FakeRepo, installFakeGitHub } from "./fakes.ts";
import { demoRepos, publish, saveSettings, TOKEN } from "./fixtures.ts";

const node = (attributes: Record<string, string>, text = ""): string => {
  const lines = Object.entries(attributes).map(([key, value]) => `${key}: ${value}`);
  return `---\n${lines.join("\n")}\n---\n\n${text}\n`;
};
const PICTURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 255, 254]);

/** The wiki of Bob, that someone else reads. */
const BOB: Record<string, string | Buffer> = {
  ".notes/config.yml": "format: 3\ntitle: Wiki of Bob\nroot: wiki/\n",
  "wiki/index.md": node({
    id: "BOB",
    type: "category",
    title: "Wiki of Bob",
    visibility: "public",
  }),
  "wiki/sea/index.md": node(
    { id: "SEA", type: "category", title: "The sea", visibility: "public" },
    "![Waves](waves.png)",
  ),
  "wiki/sea/waves.png": PICTURE,
  "wiki/sea/tides/index.md": node(
    { id: "TIDES", type: "knowledge", title: "Tides", references: "[ATLAS]" },
    "The **Moon** causes the tides.",
  ),
  "wiki/sea/tides/cause/index.md": node(
    { id: "CAUSE", type: "flashcard", title: "Cause of the tides" },
    "## Question\n\nWhat causes the tides?\n\n## Expected answer\n\nThe Moon.",
  ),
  "library/index.md": node({
    id: "LIB-B",
    type: "library",
    title: "Library",
    visibility: "public",
  }),
  "library/atlas/index.md": node({
    id: "ATLAS",
    type: "reference",
    kind: "book",
    title: "Atlas of the seas",
  }),
};

const published = (files: typeof BOB): Promise<Map<string, Buffer>> =>
  publish(new Map(Object.entries(files).map(([p, c]) => [p, Buffer.from(c)])), "bob/wiki");

async function openWithBob(page: Page) {
  const { privateRepo, publicRepo } = await demoRepos();
  const bob = new FakeRepo("bob/wiki-public", await published(BOB), false);
  await installFakeGitHub(page, {
    token: TOKEN,
    repos: [privateRepo, publicRepo, bob],
    raw: [publicRepo, bob],
  });
  await saveSettings(page, { token: TOKEN });
  await page.goto("?repo=alice/eugenia-wiki");
  await expect(page.getByRole("heading", { name: "Demo wiki", level: 1 })).toBeVisible();
  return { mine: privateRepo, bob };
}

const TIDES = /^wiki\/.*science.*\/the-sea\/tides\/index\.md$/;
const pathOf = (repo: FakeRepo, path: RegExp): string => repo.paths().find((p) => path.test(p))!;

test("copies a category of another wiki, then follows its changes", async ({ page }) => {
  const { mine, bob } = await openWithBob(page);
  await page.goto("?repo=alice/eugenia-wiki&view=/import");
  // The address of a page of the app is enough.
  await page.getByLabel("Public wiki").fill("https://eugenia.example/?repo=bob/nothing");
  await page.getByRole("button", { name: "Open" }).click();
  await expect(page.getByRole("alert")).toContainText("No public wiki in bob/nothing");
  await page.getByLabel("Public wiki").fill("bob/wiki-public");
  await page.getByRole("button", { name: "Open" }).click();
  await expect(page.getByText("What do you want to import from Wiki of Bob?")).toBeVisible();
  await expect(page.getByRole("option", { name: /Cause of the tides/ })).toHaveCount(0);
  await page.getByRole("option", { name: "The sea Wiki of Bob", exact: true }).click();
  const card = page.locator(".oe-card", { hasText: "The sea" });
  await expect(card).toContainText("1 knowledge item, 1 flashcard, 1 cited reference");
  await card.getByRole("button", { name: "Demo wiki" }).click();
  const picker = page.getByRole("dialog", { name: "Put it in…" });
  await picker.getByLabel("Page title").fill("Science");
  await picker
    .getByRole("option", { name: /Science/ })
    .first()
    .click();
  await expect(card).toContainText("Demo wiki › Science");
  await card.getByRole("button", { name: "Import" }).click();

  // Its page: where it comes from, and what came with it.
  await expect(page.getByRole("heading", { name: "The sea", level: 1 })).toBeVisible();
  await expect(page.getByText("Imported from")).toContainText("bob/wiki-public");
  await expect(page.locator(".children-grid")).toContainText("Tides");
  await expect.poll(() => mine.log()[0]).toBe("Import — The sea (bob/wiki-public)");
  const path = pathOf(mine, TIDES);
  expect(mine.read(path)).toContain("repo: https://github.com/bob/wiki-public");
  expect(mine.read("library/atlas-of-the-seas/index.md")).toContain("id: ATLAS");
  expect(mine.readBytes(path.replace("tides/index.md", "waves.png"))).toEqual(PICTURE);

  // Nothing has changed there yet.
  await page.getByRole("link", { name: "Check for a new version" }).click();
  const pages = page.getByRole("region", { name: "Imported pages" });
  await expect(pages).toContainText("4 pages up to date.");

  // Bob changes his wiki.
  bob.replace(
    await published({
      ...BOB,
      "wiki/sea/tides/index.md": String(BOB["wiki/sea/tides/index.md"]).replace(
        "The **Moon** causes",
        "The **Moon** and the Sun cause",
      ),
      "wiki/sea/salt/index.md": node(
        { id: "SALT", type: "knowledge", title: "Salt" },
        "The sea is **salty**.",
      ),
    }),
  );
  await pages.getByRole("button", { name: "Check again" }).click();
  const tides = pages.getByRole("listitem").filter({ hasText: "Tides" });
  await expect(tides).toContainText("Update available");
  await tides.getByRole("button", { name: "Compare" }).click();
  await expect(tides.locator(".diff ins", { hasText: "Sun" })).toBeVisible();
  await tides.getByRole("button", { name: "Update" }).click();
  await expect(tides).toHaveCount(0);
  await expect.poll(() => mine.read(path)).toContain("and the Sun cause the tides");

  const sea = pages.getByRole("listitem").filter({ hasText: "The sea" });
  await expect(sea).toContainText("New there: Salt");
  await sea.getByRole("button", { name: "Import" }).click();
  await expect(pages).toContainText("5 pages up to date.");
  await expect.poll(() => mine.log()[0]).toBe("Import — Salt (bob/wiki-public)");
});

test("never replaces what the user has changed without them", async ({ page }) => {
  const { mine, bob } = await openWithBob(page);
  await page.goto("?repo=alice/eugenia-wiki&view=/import&from=bob/wiki-public&id=TIDES");
  await page.getByRole("button", { name: "Import" }).click();
  await expect(page.getByRole("heading", { name: "Tides", level: 1 })).toBeVisible();
  await expect.poll(() => mine.log()[0]).toContain("Import — Tides");
  const path = "wiki/tides/index.md";
  const own = new Map(mine.paths().map((p) => [p, mine.readBytes(p)!]));
  own.set(path, Buffer.from(mine.read(path)!.replace("causes the tides", "moves the sea")));
  mine.replace(own);
  bob.replace(
    await published({
      ...BOB,
      "wiki/sea/tides/index.md": String(BOB["wiki/sea/tides/index.md"]).replace("causes", "makes"),
    }),
  );

  await page.goto("?repo=alice/eugenia-wiki&view=/import");
  const pages = page.getByRole("region", { name: "Imported pages" });
  const tides = pages.getByRole("listitem").filter({ hasText: "Tides" });
  await expect(tides).toContainText("Changed here and in its source");
  await tides.getByRole("button", { name: "Compare" }).click();
  await expect(tides.locator(".diff del", { hasText: "moves" })).toBeVisible();
  await tides.getByRole("button", { name: "Keep mine" }).click();
  await expect(tides).toHaveCount(0);
  await expect.poll(() => mine.log()[0]).toContain("Version kept — Tides");
  expect(mine.read(path)).toContain("moves the sea");

  // The wiki of Bob disappears: the copies stay.
  bob.replace(new Map([["README.md", Buffer.from("Closed")]]));
  await pages.getByRole("button", { name: "Check again" }).click();
  await expect(pages).toContainText("It is not published any more");
  await expect(pages).toContainText("stay as they are");
});

test("brings a page of a public wiki into the one of the reader", async ({ page }) => {
  await openWithBob(page);
  await page.goto("?repo=bob/wiki-public&view=/n/SEA");
  await page.getByRole("link", { name: "Import into “Demo wiki”" }).click();
  await expect(page.locator(".oe-card", { hasText: "The sea" })).toContainText("It goes into");
  await expect(page).toHaveURL(/repo=alice\/eugenia-wiki&view=\/import/);
});
