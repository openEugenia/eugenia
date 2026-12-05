import { expect, test, type Page } from "@playwright/test";
import {
  FAKE_TRANSCRIPT,
  installFakeClaude,
  installFakeGitHub,
  installFakeMistral,
  type FakeRepo,
} from "./fakes.ts";
import { browse, demoRepos, saveSettings, showSideTree, sidebar, TOKEN } from "./fixtures.ts";

test.beforeEach(async ({ page }) => showSideTree(page));

async function openOwner(
  page: Page,
  repos: { privateRepo: FakeRepo; publicRepo: FakeRepo },
  options: { ai?: boolean } = {},
): Promise<void> {
  await installFakeGitHub(page, {
    token: TOKEN,
    repos: [repos.privateRepo, repos.publicRepo],
    raw: [repos.publicRepo],
  });
  await saveSettings(page, {
    token: TOKEN,
    ...(options.ai ? { anthropicKey: "sk-ant-test" } : {}),
  });
  await page.goto("?repo=alice/eugenia-wiki");
  await expect(page.getByRole("heading", { name: "Demo wiki", level: 1 })).toBeVisible();
}

async function commitAll(page: Page): Promise<void> {
  await page.locator(".app-bar").getByTitle("Changes and synchronization").click();
  await expect(page.getByRole("heading", { name: "Changes", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "Save to the repository" }).click();
  await expect(page.getByText("Changes saved to the repository.")).toBeVisible();
}

test.describe("owner", () => {
  test("sees the private wiki and the visibility of each node", async ({ page }) => {
    const repos = await demoRepos();
    await openOwner(page, repos);
    await expect(sidebar(page).getByRole("link", { name: "Philosophy and thought" })).toBeVisible();
    await expect(page.locator(".graph-card__description")).toContainText("Descartes' philosophy");
    await expect(page.locator(".app-bar")).not.toContainText("Read-only");
  });

  test("works from the unified graph alone: select, open the page of a card, act on it", async ({
    page,
  }) => {
    const repos = await demoRepos();
    await openOwner(page, repos);
    const graph = page.locator(".graph-canvas");
    const card = (title: string | RegExp) =>
      graph
        .locator(".react-flow__node")
        .filter({ has: page.locator(".graph-card__title", { hasText: title }) });
    /** Clicks a card, the whole graph shown first (the active card is shown at 100%). */
    const pick = async (title: string | RegExp) => {
      // (A click while the view moves may miss: again, until the card is the active one.)
      await expect(async () => {
        await page.getByRole("button", { name: "Show everything" }).click();
        await card(title).click();
        await expect(card(title).locator(".graph-card.is-selected")).toHaveCount(1, {
          timeout: 2000,
        });
      }).toPass();
    };
    /** The window over the graph: the page of a card, or an activity. */
    const sheet = page.locator("dialog.modal--sheet[open]");
    /** Opens the page of a card (a double click). */
    const open = async (title: string | RegExp) => {
      await card(title).locator(".graph-card__title").dblclick();
      return sheet;
    };
    // The focus is selected: what matters about it — one description, of the knowledge of the
    // wiki — and its input, its commands listed as soon as it has the focus; no button.
    const root = card(/^Demo wiki$/);
    await expect(root.locator(".graph-card__description")).toHaveCount(1);
    await expect(root.locator(".graph-card__description")).toContainText("This is my wiki");
    await expect(root).not.toContainText("Welcome to this demo wiki");
    await expect(root.getByRole("textbox")).toBeVisible();
    await expect(
      root.getByRole("button", { name: /Quiz me|Discussions|Ask|Page|Commands/ }),
    ).toHaveCount(0);
    await expect(root.getByRole("listbox", { name: "Commands" })).toHaveCount(0);
    await root.getByRole("textbox").focus();
    await expect(
      root.getByRole("listbox", { name: "Commands" }).getByRole("option", { name: /^\/category/ }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(root.getByRole("listbox", { name: "Commands" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(graph.getByRole("link", { name: "Edit", exact: true })).toHaveCount(0);
    // The library, right under the root.
    await expect(card(/^Library$/)).toContainText("4 sources");
    let window = await open(/^Demo wiki$/);
    await expect(window.getByRole("heading", { name: "Page · Demo wiki", level: 2 })).toBeVisible();
    await expect(window.getByRole("link", { name: "Edit", exact: true })).toBeVisible();
    await expect(window.getByRole("link", { name: "Questions", exact: true })).toBeVisible();
    // A single window: the page of the card.
    await expect(page.locator("dialog[open]")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    // Only the links of the tree are drawn.
    await expect(graph.locator(".react-flow__edge")).toHaveCount(
      await graph
        .locator(".react-flow__node")
        .count()
        .then((n) => n - 1),
    );
    // A card selected shows its children.
    await pick(/^Religion and beliefs$/);
    await pick(/^Lilith$/);
    await expect(card(/^Lilith$/).locator(".knowledge")).toContainText(
      "female demon of Jewish tradition",
    );
    // The answers given in the quizzes extend the flashcards: how many on the card, each one a
    // card under it, Eugenia's feedback once it is active; all of them on its page.
    const flashcard = card(/^What is the name of the female demon/);
    await expect(flashcard.locator(".graph-card__summary")).toContainText("1 answer · last 30%");
    await pick(/^What is the name of the female demon/);
    const answer = graph.locator(".react-flow__node:has(.graph-card--answer)");
    await expect(answer).toHaveCount(1);
    await expect(answer).toContainText("I think it is Lilita the Pita");
    await expect(answer).toContainText("30%");
    await page.keyboard.press("Space");
    await expect(sheet.locator(".quiz-answer")).toContainText("I think it is Lilita the Pita");
    await expect(sheet.locator(".quiz-answer")).toContainText("The answer is incorrect");
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await page.keyboard.press("ArrowRight");
    await expect(answer.locator(".graph-card.is-selected")).toContainText(
      "The answer is incorrect",
    );
    await expect(page).toHaveURL(/&at=answer:/);
    // …and the quizzes have no card of their own.
    await pick(/^Religion and beliefs$/);
    await expect(card(/^Quiz — /)).toHaveCount(0);
    // A double click opens the page of a card too: everything about it, every action on it.
    await card(/^Lilith$/).dblclick();
    await expect(sheet.getByRole("heading", { name: "Page · Lilith", level: 2 })).toBeVisible();
    await expect(sheet.getByRole("link", { name: "Quick note" })).toBeVisible();
    await expect(sheet.getByText("Embedding vector")).toBeVisible();
    await page.keyboard.press("Escape");
    // Coming back to the graph: the active card is the one left.
    await page.reload();
    await expect(
      graph.locator(".react-flow__node:has(.graph-card.is-selected) .graph-card__title"),
    ).toHaveText("Lilith");

    // A source, in the library, shows the parts of its index; the page of a part proposes its
    // knowledge, added in one click to the category of the source.
    await page.goto("?repo=alice/eugenia-wiki&at=01M6G9KPP03D31H8CGR4EZWQ50");
    await expect(
      graph.locator(".react-flow__node:has(.graph-card.is-selected) .graph-card__title"),
    ).toHaveText("Wikipedia: Black Moon Lilith");
    await expect(card(/^Library$/)).toBeVisible();
    await pick(/^Mean and true Black Moon$/);
    // Its actions are on its page: the card has its input and its commands.
    await expect(
      card(/^Mean and true Black Moon$/).getByRole("button", { name: "Add it to my wiki" }),
    ).toHaveCount(0);
    await expect(card(/^Mean and true Black Moon$/).getByRole("textbox")).toBeVisible();
    window = await open(/^Mean and true Black Moon$/);
    await window.getByRole("button", { name: "Add it to my wiki" }).click();
    await expect(page.getByText("1 knowledge item added to your wiki.")).toBeVisible();
    expect(repos.privateRepo.log()[0]).toBe(
      'Knowledge "Difference between mean and true Black Moon", from "Wikipedia: Black Moon Lilith"',
    );
    await page.keyboard.press("Escape");
    // (A graph of a branch, of an earlier version: the graph, that branch active.)
    await page.goto("?repo=alice/eugenia-wiki&view=/graph&root=01M6BSZRC0GMZD0N3KYADANR5K");
    await expect(page).toHaveURL(/\?repo=alice\/eugenia-wiki&at=01M6BSZRC0GMZD0N3KYADANR5K$/);
    await expect(page.getByRole("heading", { name: "Demo wiki", level: 1 })).toBeVisible();
    await expect(page.getByRole("link", { name: /^Up to "/ })).toHaveCount(0);
    await pick(/^Astronomy$/);
    await expect(card("Difference between mean and true Black Moon")).toBeVisible();

    // The dialogs of a page open over it; the graph stays.
    await pick(/^Black Moon$/);
    window = await open(/^Black Moon$/);
    await window.getByRole("button", { name: "Move" }).click();
    await expect(page.getByRole("dialog", { name: /^Move "Black Moon" under/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: /^Move "Black Moon" under/ })).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);

    // The menu: everything else the app does, from the graph.
    await page.getByRole("button", { name: "Menu" }).click();
    const menu = page.getByRole("dialog", { name: "Menu" });
    for (const name of ["Library", "Discussions", "Dashboard", "Settings", "Quick note"]) {
      await expect(menu.getByRole("link", { name, exact: true })).toBeVisible();
    }
    // Its search: the results in a window over the graph, in the address.
    const url = page.url();
    await menu.getByRole("searchbox", { name: "Search the wiki" }).fill("Lilith");
    await page.keyboard.press("Enter");
    const results = page.getByRole("dialog", { name: "Search" });
    await expect(results.getByRole("link", { name: /^Lilith/ }).first()).toBeVisible();
    await expect(page).toHaveURL(/\?repo=alice\/eugenia-wiki&at=[^&]+&open=\/search%3Fq%3DLilith$/);
    await results.getByRole("button", { name: "Back to the graph" }).click();
    await expect(results).toBeHidden();
    await expect(page).toHaveURL(url);

    // No legend, no overview: the cards say what they are.
    await expect(page.locator(".graph-legend")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Overview" })).toHaveCount(0);

    // The side tree is optional, and stays hidden once hidden…
    await page.getByRole("button", { name: "Hide the side tree" }).click();
    await expect(sidebar(page)).toBeHidden();
    await page.reload();
    await expect(page.getByRole("heading", { name: "Demo wiki", level: 1 })).toBeVisible();
    await expect(sidebar(page)).toBeHidden();
    await page.getByRole("button", { name: "Show the side tree" }).click();
    await expect(sidebar(page)).toBeVisible();
    // …and hidden at first: the graph is enough.
    await page.evaluate(() => localStorage.removeItem("eugenia:sidebar"));
    await page.reload();
    await expect(page.getByRole("heading", { name: "Demo wiki", level: 1 })).toBeVisible();
    await expect(sidebar(page)).toBeHidden();
  });

  test("moves through the graph with the keyboard, the active card centered at its real size", async ({
    page,
  }) => {
    const repos = await demoRepos();
    await openOwner(page, repos);
    const graph = page.locator(".graph-canvas");
    const card = (title: RegExp) =>
      graph
        .locator(".react-flow__node")
        .filter({ has: page.locator(".graph-card__title", { hasText: title }) });
    const root = card(/^Demo wiki$/);
    const religion = card(/^Religion and beliefs$/);
    const active = graph.locator(".react-flow__node:has(.graph-card.is-selected)");
    const title = active.locator(".graph-card__title");
    const activeTitle = () => title.textContent();
    const middle = async (node: ReturnType<typeof card>) => {
      const box = (await node.boundingBox())!;
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };
    /** Vertical spread of the centers of these cards (0: on one horizontal line). */
    const spread = async (...nodes: ReturnType<typeof card>[]) => {
      const ys = await Promise.all(nodes.map(async (n) => (await middle(n)).y));
      return Math.max(...ys) - Math.min(...ys);
    };
    /** Distance from the center of the active card to the center of the graph. */
    const offCenter = async () => {
      const box = (await graph.boundingBox())!;
      const at = await middle(active);
      return Math.hypot(at.x - (box.x + box.width / 2), at.y - (box.y + box.height / 2));
    };
    /** Size shown over real size of the active card (1: 100%). */
    const scale = () =>
      active.evaluate((el) => el.getBoundingClientRect().width / (el as HTMLElement).offsetWidth);
    const centered = async () => {
      await expect.poll(offCenter).toBeLessThan(2);
      await expect.poll(scale).toBeCloseTo(1, 2);
    };

    await expect(title).toHaveText("Demo wiki");
    await centered();
    // Right: into the children; down and up: between them; left: back to the parent.
    await page.keyboard.press("ArrowRight");
    await expect(title).not.toHaveText("Demo wiki");
    const first = (await activeTitle())!;
    await page.keyboard.press("ArrowDown");
    await expect(title).not.toHaveText(first);
    await centered();
    await expect.poll(() => spread(root, active)).toBeLessThan(1.5);
    await page.keyboard.press("ArrowUp");
    await expect(title).toHaveText(first);
    await page.keyboard.press("ArrowLeft");
    await expect(title).toHaveText("Demo wiki");
    // The child last visited comes back first.
    await page.keyboard.press("ArrowRight");
    await expect(title).toHaveText(first);

    /** Down, then up, through the siblings of the active card until this one. */
    const reach = async (name: string) => {
      for (let i = 0; i < 8 && (await activeTitle()) !== name; i++)
        await page.keyboard.press("ArrowDown");
      for (let i = 0; i < 8 && (await activeTitle()) !== name; i++)
        await page.keyboard.press("ArrowUp");
      await expect(title).toHaveText(name);
    };
    await reach("Religion and beliefs");
    // Only the branch, the siblings of the active card and its children are shown.
    await expect(card(/^Science$/)).toHaveCount(1);
    await expect(card(/^Astronomy$/)).toHaveCount(0);
    // Its siblings stay right above and below it, however many children it has.
    const gap = async () => {
      const a = (await active.boundingBox())!;
      const others = await graph.locator(".react-flow__node:not(:has(.is-selected))").all();
      const boxes = await Promise.all(others.map((n) => n.boundingBox()));
      const column = boxes.filter((b) => b && Math.abs(b.x - a.x) < 1);
      return Math.min(
        ...column.map((b) => Math.max(b!.y - (a.y + a.height), a.y - (b!.y + b!.height))),
      );
    };
    await expect.poll(gap).toBeLessThan(20);
    await page.keyboard.press("ArrowRight");
    await expect(title).not.toHaveText("Religion and beliefs");
    await expect(card(/^Science$/)).toHaveCount(0);
    // From the root down to the active card: one straight line, drawn stronger.
    await expect.poll(() => spread(root, religion, active)).toBeLessThan(1.5);
    await expect(graph.locator(".graph-edge.is-branch")).toHaveCount(2);
    await centered();

    // Space: the page of the active card, in a window over the graph.
    const name = (await activeTitle())!;
    await page.keyboard.press("Space");
    const window = page.getByRole("dialog", { name: `Page · ${name}` });
    await expect(window).toBeVisible();
    await expect(window.getByRole("heading", { name, level: 1 })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(window).toBeHidden();
    // M: the menu of the wiki, its search field first.
    await page.keyboard.press("m");
    const menu = page.getByRole("dialog", { name: "Menu" });
    await expect(menu.getByRole("searchbox", { name: "Search the wiki" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await page.keyboard.press("ArrowLeft");
    await expect(title).toHaveText("Religion and beliefs");

    // A card clicked becomes the active one, centered too.
    await page.getByRole("button", { name: "Show everything" }).click();
    const science = card(/^Science$/);
    await science.click();
    await expect(title).toHaveText("Science");
    await centered();
    await expect.poll(() => spread(root, science)).toBeLessThan(1.5);
    // A single layout: no choice of it.
    await expect(page.getByRole("button", { name: "Concentric" })).toHaveCount(0);
  });

  test("does every activity from the graph: edit, quiz, extract, browse, follow a link", async ({
    page,
  }) => {
    const repos = await demoRepos();
    await openOwner(page, repos);
    const graph = page.locator(".graph-canvas");
    const card = (title: RegExp) =>
      graph
        .locator(".react-flow__node")
        .filter({ has: page.locator(".graph-card__title", { hasText: title }) });
    const title = graph.locator(
      ".react-flow__node:has(.graph-card.is-selected) .graph-card__title",
    );
    /** The address of the graph alone: its active card, no window open. */
    const graphAlone = /\?repo=alice\/eugenia-wiki&at=[^&]+$/;
    /** The window over the graph: the page of a card, or an activity. */
    const sheet = page.locator("dialog.modal--sheet[open]");
    const back = () => sheet.getByRole("button", { name: "Back to the graph" }).click();
    /** Makes a card active (the whole graph shown first), then opens its page (space bar). */
    const open = async (name: RegExp) => {
      await page.getByRole("button", { name: "Show everything" }).click();
      await card(name).click();
      await page.keyboard.press("Space");
      await expect(sheet.getByRole("heading", { name, level: 1 })).toBeVisible();
      return sheet;
    };

    // Edit from the page of a card: the editor in its place, then back to the card.
    await (await open(/^History$/)).getByRole("link", { name: "Edit", exact: true }).click();
    await expect(sheet.getByRole("heading", { name: "Edit · History", level: 2 })).toBeVisible();
    await sheet.locator(".cm-content").click();
    await page.keyboard.type("The great dates of history.");
    await sheet.getByRole("button", { name: "Save", exact: true }).click();
    await expect(sheet).toHaveCount(0);
    await expect(title).toHaveText("History");
    await expect(card(/^History$/)).toContainText("The great dates of history.");
    await expect(page).toHaveURL(/\?repo=alice\/eugenia-wiki&at=01M6CEJY409R5NH5S6H1J8AM6Q$/);

    // A quiz, as a conversation in the window; Escape does not lose it.
    await (
      await open(/^Religion and beliefs$/)
    )
      .getByRole("link", { name: "Quiz", exact: true })
      .click();
    await expect(
      sheet.getByRole("heading", { name: "Quiz · Religion and beliefs", level: 2 }),
    ).toBeVisible();
    await sheet.getByLabel(/Self-assessment/).check();
    await sheet.getByRole("button", { name: "Start" }).click();
    await expect(sheet.getByRole("button", { name: "Reveal the answer" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sheet.getByRole("button", { name: "Reveal the answer" })).toBeVisible();
    await back();

    // An extraction proposed from a category.
    await (
      await open(/^Religion and beliefs$/)
    )
      .getByRole("link", { name: "Extract knowledge from a text" })
      .click();
    await expect(
      sheet.getByRole("heading", { name: "Extract knowledge · Religion and beliefs", level: 2 }),
    ).toBeVisible();
    await back();

    // A link in the page of a card moves the graph to the card it names, across branches.
    await open(/^Religion and beliefs$/);
    await page.keyboard.press("Escape");
    const lilith = await open(/^Lilith$/);
    await lilith.getByRole("link", { name: "Black Moon", exact: true }).click();
    await expect(sheet).toHaveCount(0);
    await expect(title).toHaveText("Black Moon");
    await expect(card(/^Astronomy$/)).toHaveCount(1);
    await expect(card(/^Religion and beliefs$/)).toHaveCount(0);

    // The library from the menu; a source in it: the graph moves to it.
    await page.keyboard.press("m");
    await page.getByRole("dialog", { name: "Menu" }).getByRole("link", { name: "Library" }).click();
    await expect(sheet.getByRole("heading", { name: "Library", level: 2 })).toBeVisible();
    await sheet
      .getByRole("link", { name: /^Wikipedia: Lilith/ })
      .first()
      .click();
    await expect(sheet).toHaveCount(0);
    await expect(title).toHaveText("Wikipedia: Lilith");
    // (Every source is in the library, under the root.)
    await expect(card(/^Library$/)).toHaveCount(1);

    // Its page, over the graph.
    await page.keyboard.press("Space");
    await expect(
      sheet.getByRole("heading", { name: "Page · Wikipedia: Lilith", level: 2 }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(page).toHaveURL(graphAlone);
  });

  test("keeps the graph in the address: its active card, the page or the activity open", async ({
    page,
  }) => {
    const repos = await demoRepos();
    await openOwner(page, repos);
    const graph = page.locator(".graph-canvas");
    const card = (title: RegExp) =>
      graph
        .locator(".react-flow__node")
        .filter({ has: page.locator(".graph-card__title", { hasText: title }) });
    const title = graph.locator(
      ".react-flow__node:has(.graph-card.is-selected) .graph-card__title",
    );
    const sheet = page.locator("dialog.modal--sheet[open]");
    const heading = (name: string) => sheet.getByRole("heading", { name, level: 2 });
    const religion = "01M6B8TE80FWZWZ9A13320JP2Z";
    const history = "01M6CEJY409R5NH5S6H1J8AM6Q";
    const at = (id: string, rest = "") => new RegExp(`\\?repo=alice/eugenia-wiki&at=${id}${rest}$`);

    // The active card is in the address; moving through the graph adds no step to the history.
    await page.getByRole("button", { name: "Show everything" }).click();
    await card(/^Religion and beliefs$/).click();
    await expect(page).toHaveURL(at(religion));
    await page.keyboard.press("ArrowRight");
    await expect(title).not.toHaveText("Religion and beliefs");
    await expect(page).not.toHaveURL(at(religion));
    await page.keyboard.press("ArrowLeft");
    await expect(page).toHaveURL(at(religion));

    // The page of a card too: Back closes it, Forward opens it again.
    await page.keyboard.press("Space");
    await expect(heading("Page · Religion and beliefs")).toBeVisible();
    await expect(page).toHaveURL(at(religion, `&open=/n/${religion}`));
    await page.goBack();
    await expect(sheet).toHaveCount(0);
    await expect(page).toHaveURL(at(religion));
    await page.goForward();
    await expect(heading("Page · Religion and beliefs")).toBeVisible();

    // An activity from it: one more step.
    await sheet.getByRole("link", { name: "Quiz", exact: true }).click();
    await expect(heading("Quiz · Religion and beliefs")).toBeVisible();
    await expect(page).toHaveURL(at(religion, `&open=/n/${religion}/quiz`));
    // Back, step by step: the page, the graph.
    await page.goBack();
    await expect(heading("Page · Religion and beliefs")).toBeVisible();
    await page.goBack();
    await expect(sheet).toHaveCount(0);
    await expect(page).toHaveURL(at(religion));
    // Forward again; closing goes back to the graph at once, leaving no step behind.
    await page.goForward();
    await page.goForward();
    await expect(heading("Quiz · Religion and beliefs")).toBeVisible();
    await sheet.getByRole("button", { name: "Back to the graph" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page).toHaveURL(at(religion));

    // Following a link is a step of the history: Back returns to the card left.
    await page.getByRole("button", { name: "Show everything" }).click();
    await card(/^Lilith$/).click();
    await page.keyboard.press("Space");
    await sheet.getByRole("link", { name: "Black Moon", exact: true }).click();
    await expect(title).toHaveText("Black Moon");
    await page.goBack();
    await expect(title).toHaveText("Lilith");
    await expect(sheet).toHaveCount(0);

    // Shared links: a card with its page open; an activity, its card active behind it.
    await page.goto(`?repo=alice/eugenia-wiki&at=${religion}&open=/n/${religion}`);
    await expect(heading("Page · Religion and beliefs")).toBeVisible();
    await expect(title).toHaveText("Religion and beliefs");
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(page).toHaveURL(at(religion));
    await page.goto(`?repo=alice/eugenia-wiki&open=/n/${history}/edit`);
    await expect(heading("Edit · History")).toBeVisible();
    await expect(title).toHaveText("History");
    await sheet.getByRole("button", { name: "Back to the graph" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page).toHaveURL(at(history));

    // A link of an earlier version, after a #, leads where it did.
    await page.goto(`?repo=alice/eugenia-wiki#/n/${religion}`);
    await expect(page).toHaveURL(new RegExp(`\\?repo=alice/eugenia-wiki&view=/n/${religion}$`));
    await expect(
      page.getByRole("heading", { name: "Religion and beliefs", level: 1 }),
    ).toBeVisible();
  });

  test("writes to Eugenia from the active card: discuss, answer, quiz, commands", async ({
    page,
  }) => {
    // (The discussions are saved every minute: the clock is moved on.)
    await page.clock.install();
    const repos = await demoRepos();
    await installFakeClaude(page, { score: 0.6, reply: "Lilith is a demon of Jewish tradition." });
    await openOwner(page, repos, { ai: true });
    const graph = page.locator(".graph-canvas");
    const card = (title: RegExp) =>
      graph
        .locator(".react-flow__node")
        .filter({ has: page.locator(".graph-card__title", { hasText: title }) });
    const title = graph.locator(
      ".react-flow__node:has(.graph-card.is-selected) .graph-card__title",
    );
    const pick = async (name: RegExp) => {
      // (A click while the view moves may miss: again, until the card is the active one.)
      await expect(async () => {
        await page.getByRole("button", { name: "Show everything" }).click();
        await card(name).click();
        await expect(title).toHaveText(name, { timeout: 2000 });
      }).toPass();
    };
    const sheet = page.locator("dialog.modal--sheet[open]");
    const back = () => sheet.getByRole("button", { name: "Back to the graph" }).click();

    // Enter puts the cursor in the input of the active card; Escape gives the keys back to the
    // graph, and what was typed stays with the card.
    await expect(title).toHaveText("Demo wiki");
    await page.keyboard.press("Enter");
    const root = card(/^Demo wiki$/).getByRole("textbox", {
      name: "Write to Eugenia about Demo wiki",
    });
    await expect(root).toBeFocused();
    await page.keyboard.type("A draft");
    await page.keyboard.press("ArrowLeft");
    await expect(title).toHaveText("Demo wiki");
    await page.keyboard.press("Escape");
    await expect(root).not.toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(title).not.toHaveText("Demo wiki");
    await page.keyboard.press("ArrowLeft");
    await expect(root).toHaveValue("A draft");
    await root.fill("");

    // A page: Enter writes to Eugenia about it — a conversation under the page, the message, then
    // her answer under it, in the same graph.
    await pick(/^Religion and beliefs$/);
    await pick(/^Lilith$/);
    const lilith = card(/^Lilith$/).getByRole("textbox", { name: "Write to Eugenia about Lilith" });
    await lilith.fill("Who is Lilith?");
    await lilith.press("Enter");
    await page.getByRole("button", { name: "Understood, send" }).click();
    await expect(graph.locator(".message-card--user").last()).toContainText("Who is Lilith?");
    await expect(graph.locator(".message-card--eugenia").last()).toContainText(
      "Lilith is a demon of Jewish tradition.",
    );
    // The page, its conversation and its messages on one branch, from left to right.
    await expect(card(/^Who is Lilith\?$/)).toBeVisible();
    const left = async (locator: ReturnType<typeof card>) => (await locator.boundingBox())!.x;
    await expect
      .poll(async () => (await left(card(/^Who is Lilith\?$/))) - (await left(card(/^Lilith$/))))
      .toBeGreaterThan(0);
    // Under the page, its discussions are folded: a logo and their number; D unfolds them.
    await pick(/^Lilith$/);
    const discussions = graph.locator(".react-flow__node:has(.graph-card--group)", {
      hasText: "2 discussions",
    });
    await expect(discussions).toBeVisible();
    await expect(card(/^Who is Lilith\?$/)).toHaveCount(0);
    await page.locator(".react-flow__node:has(.graph-card.is-selected)").focus();
    await page.keyboard.press("d");
    await expect(card(/^Who is Lilith\?$/)).toBeVisible();

    // A flashcard: the input takes the answer, judged at once, recorded, and shown under it.
    await pick(/^What is the name of the female demon/);
    const flashcard = card(/^What is the name of the female demon/);
    await flashcard.getByRole("textbox", { name: /^Your answer to / }).fill("Lilith");
    await flashcard.getByRole("textbox", { name: /^Your answer to / }).press("Enter");
    const judged = graph.locator(".graph-card--answer.is-selected");
    await expect(judged).toContainText("60%");
    await expect(judged).toContainText("Very good, that is the expected answer.");
    await expect(judged.locator(".graph-card__title")).toHaveText("Lilith");
    await expect(graph.locator(".graph-card--answer")).toHaveCount(2);
    // Saved with the other discussions, within a minute.
    await page.clock.fastForward(61_000);
    await expect.poll(() => repos.privateRepo.log()[0]).toBe("Discussions");
    const quiz = repos.privateRepo
      .paths()
      .find((p) => p.startsWith("discussions/") && p.includes("quiz-lilith"))!;
    expect(repos.privateRepo.read(quiz)).toContain('"role": "feedback", "score": 0.6');

    // A category: its quiz from its commands, listed once its input has the focus, started at once.
    await pick(/^Religion and beliefs$/);
    const religion = card(/^Religion and beliefs$/);
    await religion.getByRole("textbox").focus();
    await religion
      .getByRole("listbox", { name: "Commands" })
      .getByRole("option", { name: /^\/quiz Review the 3 flashcards/ })
      .click();
    await expect(
      sheet.getByRole("heading", { name: "Quiz · Religion and beliefs", level: 2 }),
    ).toBeVisible();
    await expect(sheet.getByLabel("Your answer")).toBeVisible();
    await expect(sheet.getByRole("button", { name: "Start" })).toHaveCount(0);
    await back();

    // The commands, listed as soon as `/` is typed: `/note`, then the note itself.
    const input = religion.getByRole("textbox", {
      name: "Write to Eugenia about Religion and beliefs",
    });
    await input.focus();
    await page.keyboard.type("/");
    const commands = religion.getByRole("listbox", { name: "Commands" });
    for (const name of [
      "/quiz",
      "/ask",
      "/note",
      "/import",
      "/source",
      "/category",
      "/knowledge",
      "/extract",
      "/edit",
      "/page",
    ]) {
      await expect(commands.getByRole("option", { name: new RegExp(`^${name}`) })).toBeVisible();
    }
    await page.keyboard.type("no");
    await expect(commands.getByRole("option")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(input).toHaveValue("/note ");
    await page.keyboard.type("Read the Zohar");
    await page.keyboard.press("Enter");
    await expect(
      sheet.getByRole("heading", { name: /^(Quick note|Discussion)/, level: 2 }),
    ).toBeVisible();
    await expect(sheet.locator(".message--user")).toContainText("Read the Zohar");
    await back();
    // `/` from the graph: the input, its commands listed.
    await page.locator(".react-flow__node:has(.graph-card.is-selected)").focus();
    await page.keyboard.press("/");
    await expect(input).toBeFocused();
    await expect(commands).toBeVisible();
    await page.keyboard.type("pa");
    await page.keyboard.press("Enter");
    await expect(
      sheet.getByRole("heading", { name: "Page · Religion and beliefs", level: 2 }),
    ).toBeVisible();
    await page.keyboard.press("Escape");

    // A long text pasted into a category: its knowledge may be extracted.
    const text = Array.from(
      { length: 8 },
      (_, i) => `Paragraph ${i + 1} about the demons of the Jewish tradition.`,
    ).join("\n");
    await input.fill(text);
    await input.evaluate((el, pasted) => {
      const data = new DataTransfer();
      data.setData("text/plain", pasted);
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
    }, text);
    // (The card grows with the text and the offer, and moves to its new place first.)
    const offer = religion.getByRole("button", { name: "Extract its knowledge" });
    await expect
      .poll(async () => {
        const before = JSON.stringify(await offer.boundingBox());
        await page.waitForTimeout(300);
        return before === JSON.stringify(await offer.boundingBox());
      })
      .toBe(true);
    await offer.click();
    await expect(
      sheet.getByRole("heading", { name: "Extract knowledge · Religion and beliefs", level: 2 }),
    ).toBeVisible();
    await expect(sheet.getByLabel("Text", { exact: true })).toHaveValue(text);
  });

  test("converses in the extension of a page: a tree of messages, one file each, saved every minute", async ({
    page,
  }) => {
    await page.clock.install();
    const repos = await demoRepos();
    await installFakeClaude(page, { reply: "In the legends, Lilith refuses to obey Adam." });
    await openOwner(page, repos, { ai: true });
    const lilith = "01M6DP0H707WPFZNQATGBZG5SB";
    const graph = page.locator(".graph-canvas");
    const card = (title: RegExp) =>
      graph
        .locator(".react-flow__node")
        .filter({ has: page.locator(".graph-card__title", { hasText: title }) });
    const title = graph.locator(
      ".react-flow__node:has(.graph-card.is-selected) .graph-card__title",
    );
    const pick = async (name: RegExp) => {
      // (A click while the view moves may miss: again, until the card is the active one.)
      await expect(async () => {
        await page.getByRole("button", { name: "Show everything" }).click();
        await card(name).click();
        await expect(title).toHaveText(name, { timeout: 2000 });
      }).toPass();
    };
    const message = (text: string | RegExp) =>
      graph.locator(".react-flow__node:has(.message-card)").filter({ hasText: text });
    const active = graph.locator(".react-flow__node:has(.message-card.is-selected)");
    const left = async (m: ReturnType<typeof message>) => (await m.boundingBox())!.x;
    const top = async (m: ReturnType<typeof message>) => (await m.boundingBox())!.y;

    /** The discussions of the active page, unfolded (D), then one of them. */
    const discussion = async (name: RegExp) => {
      await page.locator(".react-flow__node:has(.graph-card.is-selected)").focus();
      await page.keyboard.press("d");
      await pick(name);
    };
    // A discussion in the discussions of its page, followed by its messages (the conversation of
    // the demo, one file of the earlier format), one level at a time, from left to right.
    await pick(/^Religion and beliefs$/);
    await pick(/^Lilith$/);
    await discussion(/^Lilith and the Black Moon$/);
    await expect(graph.locator(".is-talking, .talk-banner")).toHaveCount(0);
    const question = message("What is the link between Lilith and the Black Moon?");
    const answer = message(/In astrology, the "Black Moon"/);
    const thanks = message("Thanks, I will keep the distinction");
    await expect(question).toBeVisible();
    // Only the children of the active card.
    await expect(answer).toHaveCount(0);
    // The arrow keys go along the messages, and back.
    await page.keyboard.press("ArrowRight");
    await expect(active).toContainText("What is the link");
    await expect(answer).toBeVisible();
    await expect(thanks).toHaveCount(0);
    await expect.poll(async () => (await left(answer)) - (await left(question))).toBeGreaterThan(0);
    await page.keyboard.press("ArrowRight");
    await expect(active).toContainText("In astrology");
    await expect(thanks).toBeVisible();
    await expect.poll(async () => (await left(thanks)) - (await left(answer))).toBeGreaterThan(0);
    await expect(page).toHaveURL(/&at=message:/);
    // The whole thread stays grey, like its discussion.
    const accent = (m: typeof question) =>
      m.locator(".message-card").evaluate((el) => getComputedStyle(el).borderLeftColor);
    expect(await accent(answer)).toBe(await accent(thanks));

    // A reply under Eugenia's answer: a branch beside "Thanks…", and Eugenia answers it.
    await active
      .getByRole("textbox", { name: "Reply to this message" })
      .fill("And in the legends?");
    await active.getByRole("textbox", { name: "Reply to this message" }).press("Enter");
    await page.getByRole("button", { name: "Understood, send" }).click();
    await expect(message("In the legends, Lilith refuses")).toBeVisible();
    await expect(active).toContainText("In the legends, Lilith refuses");
    // Back to the reply: the other answer to Eugenia's message ("Thanks…") above or below it.
    await page.keyboard.press("ArrowLeft");
    await expect(active).toContainText("And in the legends?");
    const reply = message("And in the legends?");
    await expect(thanks).toBeVisible();
    // (Once the cards have moved to their place.)
    await expect
      .poll(async () => Math.abs((await left(reply)) - (await left(thanks))))
      .toBeLessThan(2);
    await expect
      .poll(async () => Math.abs((await top(reply)) - (await top(thanks))))
      .toBeGreaterThan(20);
    // Another answer of Eugenia to the same message, beside hers: a command.
    const input = active.getByRole("textbox", { name: "Reply to this message" });
    await input.fill("/ag");
    await input.press("Enter");
    await expect(message("In the legends, Lilith refuses")).toHaveCount(2);

    // On the page itself: a new conversation, under it.
    await pick(/^Lilith$/);
    await page.keyboard.press("Enter");
    await page.keyboard.type("Who wrote the Alphabet of Ben Sira?");
    await page.keyboard.press("Enter");
    await expect(message("Who wrote the Alphabet of Ben Sira?")).toBeVisible();
    await expect(message("In the legends, Lilith refuses")).toHaveCount(1);
    await expect(card(/^Who wrote the Alphabet of Ben Sira\?$/)).toBeVisible();

    // Nothing saved yet; within a minute, every message is, one file each.
    expect(repos.privateRepo.log()[0]).not.toBe("Discussions");
    await page.clock.fastForward(61_000);
    await expect.poll(() => repos.privateRepo.log()[0]).toBe("Discussions");
    const paths = repos.privateRepo.paths();
    // The discussion of the earlier format, converted: a folder of the same name.
    expect(paths).not.toContain("discussions/2026-11-12-1800-lilith-and-the-black-moon.md");
    const old = paths.filter((p) =>
      p.startsWith("discussions/2026-11-12-1800-lilith-and-the-black-moon/"),
    );
    expect(old).toHaveLength(1 + 3 + 1 + 2);
    const read = (p: string) => repos.privateRepo.read(p)!;
    const idOf = (text: string) => /\nid: (\w+)\n/.exec(text)![1]!;
    const files = old.filter((p) => !p.endsWith("/index.md")).map(read);
    const asked = files.find((f) => f.includes("And in the legends?"))!;
    const astrology = files.find((f) => f.includes("In astrology"))!;
    expect(asked).toContain(`parent: ${idOf(astrology)}`);
    expect(files.filter((f) => f.includes(`parent: ${idOf(asked)}`))).toHaveLength(2);
    // The new conversation, about the page.
    const started = paths.filter((p) => p.includes("who-wrote-the-alphabet-of-ben-sira/"));
    expect(started).toHaveLength(3);
    expect(read(started.find((p) => p.endsWith("/index.md"))!)).toContain(`about: ${lilith}`);

    // The window of a conversation shows one of its branches, and offers the others.
    await pick(/^Lilith$/);
    await discussion(/^Lilith and the Black Moon$/);
    await page.keyboard.press("Space");
    const sheet = page.locator("dialog.modal--sheet[open]");
    await expect(sheet).toContainText("This conversation branches (3 branches)");
  });

  test("folds the sources and the discussions of a card, shows what an index proposes, moves and deletes", async ({
    page,
  }) => {
    const repos = await demoRepos();
    await openOwner(page, repos);
    const religion = "01M6B8TE80FWZWZ9A13320JP2Z";
    const graph = page.locator(".graph-canvas");
    const card = (title: RegExp) =>
      graph
        .locator(".react-flow__node")
        .filter({ has: page.locator(".graph-card__title", { hasText: title }) });
    const title = graph.locator(
      ".react-flow__node:has(.graph-card.is-selected) .graph-card__title",
    );
    const pick = async (name: RegExp) => {
      // (A click while the view moves may miss: again, until the card is the active one.)
      await expect(async () => {
        await page.getByRole("button", { name: "Show everything" }).click();
        await card(name).click();
        await expect(title).toHaveText(name, { timeout: 2000 });
      }).toPass();
    };
    const groups = graph.locator(".react-flow__node:has(.graph-card--group)");
    const top = async (l: ReturnType<typeof card>) => (await l.boundingBox())!.y;

    // A category: its sources folded above its sub-elements, its discussions below.
    await pick(/^Religion and beliefs$/);
    const sources = groups.filter({ hasText: "2 sources" });
    await expect(sources).toBeVisible();
    await expect.poll(() => top(sources)).toBeLessThan(await top(card(/^Lilith$/)));
    // Each sub-element tells what it holds: a logo and a number for each kind.
    await expect(card(/^Lilith$/).getByLabel("2 flashcards", { exact: true })).toBeVisible();
    await expect(card(/^Lilith$/).getByLabel(/^\d+ sources?$/)).toBeVisible();
    // S unfolds the sources: each one with its whole tree, the parts of its index.
    await expect(card(/^Article on Lilith$/)).toHaveCount(0);
    await page.locator(".react-flow__node:has(.graph-card.is-selected)").focus();
    await page.keyboard.press("s");
    await expect(card(/^Article on Lilith$/)).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`&at=sources:${religion}$`));
    await pick(/^Wikipedia: Lilith$/);
    await expect(page).toHaveURL(new RegExp(`&at=sources:${religion}~01`));
    // (Its index, read there as in the library.)
    await expect(card(/^Wikipedia: Lilith$/)).toContainText("originating from Mesopotamian");
    await expect(card(/^Religion and beliefs$/)).toBeVisible();
    await expect(card(/^Library$/)).toHaveCount(0);
    await page.reload();
    await expect(title).toHaveText("Wikipedia: Lilith");

    // The knowledge an index proposes, under the part that proposes it, its flashcard under it:
    // added to the wiki in one click.
    await page.goto("?repo=alice/eugenia-wiki&at=01M6G9KPP03D31H8CGR4EZWQ50");
    await pick(/^Mean and true Black Moon$/);
    const proposal = card(/^Difference between mean and true Black Moon$/);
    await expect(proposal).toContainText("To add, with its flashcard");
    await pick(/^Difference between mean and true Black Moon$/);
    await expect(proposal).toContainText("averaged orbit");
    await expect(
      card(/^What is the difference between the mean and true Black Moon\?$/),
    ).toContainText("Flashcard to add");
    await proposal.getByRole("button", { name: "Add it to my wiki" }).click();
    await expect(page.getByText("1 knowledge item added to your wiki.")).toBeVisible();
    // Added: the same knowledge item as in the wiki, in its place under the part of the index,
    // with its flashcard — active.
    await expect(title).toHaveText("Difference between mean and true Black Moon");
    await expect(page).toHaveURL(/&at=01M6G9KPP03D31H8CGR4EZWQ50%23mean-and-true-black-moon~01/);
    const added = card(/^Difference between mean and true Black Moon$/);
    await expect(added.locator(".graph-card--knowledge")).toHaveCount(1);
    await expect(
      graph.locator(".react-flow__node:has(.graph-card--flashcard)", {
        hasText: "What is the difference between the mean and true Black Moon?",
      }),
    ).toBeVisible();
    // A quiz from the part of the index, or from the source: the same knowledge, reviewed there.
    await pick(/^Mean and true Black Moon$/);
    const part = card(/^Mean and true Black Moon$/).getByRole("textbox");
    await part.fill("/quiz");
    await part.press("Enter");
    const sheet = page.locator("dialog.modal--sheet[open]");
    await expect(
      sheet.getByRole("heading", {
        name: "Quiz — Wikipedia: Black Moon Lilith › Mean and true Black Moon",
        level: 1,
      }),
    ).toBeVisible();
    await expect(sheet.getByLabel("Your answer")).toBeVisible();
    await sheet.getByRole("button", { name: "Back to the graph" }).click();
    await pick(/^Wikipedia: Black Moon Lilith$/);
    const source = card(/^Wikipedia: Black Moon Lilith$/).getByRole("textbox");
    await source.focus();
    await card(/^Wikipedia: Black Moon Lilith$/)
      .getByRole("option", { name: /^\/quiz Review the \d+ flashcards? of “Wikipedia: Black Moon/ })
      .click();
    await expect(
      sheet.getByRole("heading", { name: "Quiz — Wikipedia: Black Moon Lilith", level: 1 }),
    ).toBeVisible();
    await sheet.getByRole("button", { name: "Back to the graph" }).click();

    // Every card can start a discussion: a knowledge item to add too (about its source; without
    // an AI, a note).
    await pick(/^A slow cycle$/);
    await pick(/^Duration of the Black Moon's zodiac cycle$/);
    const note = card(/^Duration of the Black Moon's zodiac cycle$/).getByRole("textbox", {
      name: "Note on Duration of the Black Moon's zodiac cycle",
    });
    await note.fill("Check this figure");
    await note.press("Enter");
    await expect(page.getByText("Note saved on “Wikipedia: Black Moon Lilith”.")).toBeVisible();
    await pick(/^Wikipedia: Black Moon Lilith$/);
    await expect(groups.filter({ hasText: "1 discussion" })).toBeVisible();
    expect(repos.privateRepo.log()[0]).toBe(
      'Knowledge "Difference between mean and true Black Moon", from "Wikipedia: Black Moon Lilith"',
    );

    // /move: the destination chosen in a window, then confirmed.
    await page.goto("?repo=alice/eugenia-wiki&at=01M6B5CJM0EDQQYQ3XR5ZN1ACK");
    await pick(/^History$/);
    const input = card(/^History$/).getByRole("textbox");
    await input.fill("/move");
    await input.press("Enter");
    const picker = page.getByRole("dialog", { name: 'Move "History" under…' });
    await picker.getByLabel("Page title").fill("Philosophy");
    await picker.getByRole("option", { name: /^Philosophy and thought/ }).click();
    await page.getByRole("button", { name: "Move", exact: true }).click();
    await expect(page.getByText("Page moved (waiting to be saved).")).toBeVisible();
    await expect(title).toHaveText("History");
    await expect(card(/^Philosophy and thought$/)).toBeVisible();
    // /delete: confirmed; its parent becomes the active card.
    await input.fill("/delete");
    await input.press("Enter");
    await page
      .getByRole("dialog", { name: "Delete the page" })
      .getByRole("button", { name: "Delete" })
      .click();
    await expect(page.getByText("Page deleted (waiting to be saved).")).toBeVisible();
    await expect(title).toHaveText("Philosophy and thought");
    await expect(card(/^History$/)).toHaveCount(0);
  });

  test("without an AI, the input of a card saves a note, and a flashcard is graded by the user", async ({
    page,
  }) => {
    await page.clock.install();
    const repos = await demoRepos();
    await openOwner(page, repos);
    const graph = page.locator(".graph-canvas");
    const card = (title: RegExp) =>
      graph
        .locator(".react-flow__node")
        .filter({ has: page.locator(".graph-card__title", { hasText: title }) });
    const pick = async (name: RegExp) => {
      // (A click while the view moves may miss: again, until the card is the active one.)
      await expect(async () => {
        await page.getByRole("button", { name: "Show everything" }).click();
        await card(name).click();
        await expect(card(name).locator(".graph-card.is-selected")).toHaveCount(1, {
          timeout: 2000,
        });
      }).toPass();
    };

    // Enter saves a note on the page, at once: it is then a card under it.
    await pick(/^Religion and beliefs$/);
    const note = card(/^Religion and beliefs$/).getByRole("textbox", {
      name: "Note on Religion and beliefs",
    });
    await note.fill("Read the Zohar");
    await note.press("Enter");
    await expect(page.getByText("Note saved on “Religion and beliefs”.")).toBeVisible();
    // In the discussions of the page (D unfolds them).
    await page.keyboard.press("Escape");
    await page.keyboard.press("d");
    await expect(card(/^Read the Zohar$/)).toBeVisible();
    // A conversation of one message: its folder, its index, the file of the message.
    await page.clock.fastForward(61_000);
    await expect.poll(() => repos.privateRepo.log()[0]).toBe("Discussions");
    const files = repos.privateRepo
      .paths()
      .filter((p) => p.startsWith("discussions/") && p.includes("read-the-zohar"));
    expect(files).toHaveLength(2);
    const index = files.find((p) => p.endsWith("/index.md"))!;
    expect(repos.privateRepo.read(index)).toContain("kind: note");
    const message = files.find((p) => p.endsWith("-user.md"))!;
    expect(repos.privateRepo.read(message)).toContain("type: message");
    expect(repos.privateRepo.read(message)).toContain("Read the Zohar");

    // A flashcard: the expected answer shown, the user grades the answer.
    await pick(/^Lilith$/);
    await pick(/^What is the name of the female demon/);
    const flashcard = card(/^What is the name of the female demon/);
    await flashcard.getByRole("textbox", { name: /^Your answer to / }).fill("Lilith");
    await flashcard.getByRole("textbox", { name: /^Your answer to / }).press("Enter");
    const grading = flashcard.getByRole("group", { name: "Grade your answer" });
    await expect(grading).toContainText("Expected answer");
    await grading.getByRole("button", { name: "1 — known" }).click();
    // Recorded, and shown under the flashcard.
    const latest = graph.locator(".graph-card--answer.is-selected");
    await expect(latest).toContainText("100%");
    await expect(latest).toContainText("Lilith");
    await expect(latest).toContainText("self-assessment");

    // "I don't know": a command shows the expected answer, to grade oneself.
    await pick(/^What is the name of the female demon/);
    const input = flashcard.getByRole("textbox", { name: /^Your answer to / });
    await input.fill("/reveal");
    await input.press("Enter");
    await expect(flashcard.getByRole("group", { name: "Grade your answer" })).toContainText(
      "Expected answer",
    );
  });

  test("switches from the public repository to the private one", async ({ page }) => {
    const repos = await demoRepos();
    await installFakeGitHub(page, {
      token: TOKEN,
      repos: [repos.privateRepo, repos.publicRepo],
      raw: [repos.publicRepo],
    });
    await saveSettings(page, { token: TOKEN });
    await page.goto("?repo=alice/eugenia-wiki-public");
    await expect(sidebar(page).getByRole("link", { name: "Philosophy and thought" })).toBeVisible();
  });

  test("edits a page and saves it in one commit", async ({ page }) => {
    const repos = await demoRepos();
    await openOwner(page, repos);
    await sidebar(page).getByRole("link", { name: "History" }).click();
    await page.getByRole("link", { name: "Edit", exact: true }).click();
    await page.locator(".cm-content").click();
    await page.keyboard.type("The great dates of history.");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.locator("main")).toContainText("The great dates of history.");
    await expect(page.locator(".app-bar")).toContainText("1 change(s) to save");
    await commitAll(page);
    expect(repos.privateRepo.read("wiki/history/index.md")).toContain(
      "The great dates of history.",
    );
    expect(repos.privateRepo.log()[0]).toBe('Edit "History"');
  });

  test("renames a page: folder renamed and incoming links rewritten", async ({ page }) => {
    const repos = await demoRepos();
    await openOwner(page, repos);
    await page.goto("?repo=alice/eugenia-wiki&view=/n/01M6GAPFZ0FMHD7Q6JQAKK3PHP/edit");
    await page.getByLabel("Title", { exact: true }).fill("Orbital apogee");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Orbital apogee", level: 1 })).toBeVisible();
    await commitAll(page);
    const paths = repos.privateRepo.paths();
    expect(paths).toContain("wiki/science/astronomy/orbital-apogee/index.md");
    expect(paths).not.toContain("wiki/science/astronomy/apogee/index.md");
    // Its flashcard follows the renamed folder.
    expect(paths).toContain(
      "wiki/science/astronomy/orbital-apogee/what-is-the-name-of-the-point-of/index.md",
    );
    expect(repos.privateRepo.read("wiki/science/astronomy/black-moon/index.md")).toContain(
      "(../orbital-apogee/index.md)",
    );
  });

  test("creates a private atomic knowledge item, its first flashcard and its source", async ({
    page,
  }) => {
    const repos = await demoRepos();
    await openOwner(page, repos);
    await page.goto(
      "?repo=alice/eugenia-wiki&view=/n/01M6CEJY409R5NH5S6H1J8AM6Q/new&type=knowledge",
    );
    await page.getByLabel("Title", { exact: true }).fill("Battle of Marignano");
    await page.locator(".cm-content").first().click();
    await page.keyboard.type("The Battle of Marignano took place in 1515.");
    await page.getByRole("button", { name: "New source", exact: true }).click();
    await page.getByLabel("Title of the new source").fill("History of France");
    await page.getByLabel("Kind of source").selectOption("book");
    await page.getByLabel("Location in the source").fill("ch. 4");
    await page.getByLabel("Question").fill("In what year did the Battle of Marignano take place?");
    await page.getByLabel("Expected answer").fill("1515");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Battle of Marignano", level: 1 }),
    ).toBeVisible();
    await expect(page.locator(".flashcard-list")).toContainText("In what year");
    await commitAll(page);
    const text = repos.privateRepo.read("wiki/history/battle-of-marignano/index.md")!;
    expect(text).toContain("type: knowledge");
    expect(text).toContain("visibility: private");
    expect(text).toMatch(/sources:\n {2}- ref: \w+\n {4}locator: ch\. 4/);
    const card = repos.privateRepo
      .paths()
      .find(
        (p) =>
          p.startsWith("wiki/history/battle-of-marignano/") &&
          p !== "wiki/history/battle-of-marignano/index.md",
      );
    expect(repos.privateRepo.read(card!)).toContain("## Expected answer\n1515");
    expect(repos.privateRepo.read(card!)).not.toContain("visibility:");
    expect(repos.privateRepo.read("library/history-of-france/index.md")).toContain("kind: book");
  });

  test("self-assessed quiz: the review is saved", async ({ page }) => {
    const repos = await demoRepos();
    await openOwner(page, repos);
    await page.goto("?repo=alice/eugenia-wiki&view=/n/01M6B8TE80FWZWZ9A13320JP2Z/quiz");
    await page.getByLabel(/Self-assessment/).check();
    await page.getByRole("button", { name: "Start" }).click();
    await page.getByRole("button", { name: "Reveal the answer" }).click();
    await page.getByRole("button", { name: /1 — known/ }).click();
    // Below the feedback: the card opens or is edited in another tab, without leaving the quiz.
    const edit = page.getByRole("link", { name: "Edit the card" });
    await expect(edit).toHaveAttribute(
      "href",
      /^\?repo=alice\/eugenia-wiki&view=\/n\/[^/&]+\/edit$/,
    );
    await expect(edit).toHaveAttribute("target", "_blank");
    await page.getByRole("button", { name: "Next question" }).click();
    await page.getByRole("button", { name: "Reveal the answer" }).click();
    await page.getByRole("button", { name: /0 — to review/ }).click();
    // Three flashcards in the branch, two of them on the "Lilith" knowledge item.
    await page.getByRole("button", { name: "Next question" }).click();
    await page.getByRole("button", { name: "Reveal the answer" }).click();
    await page.getByRole("button", { name: /1 — known/ }).click();
    await page.getByRole("button", { name: "Finish" }).click();
    await expect(page.getByText("Quiz finished")).toBeVisible();
    await expect(page.getByText("Changes saved to the repository.")).toBeVisible();
    const quiz = repos.privateRepo
      .paths()
      .find(
        (p) =>
          p.startsWith("discussions/") &&
          p.includes("quiz-religion-and-beliefs") &&
          !p.startsWith("discussions/2026-11-10-1030"),
      );
    expect(quiz).toBeTruthy();
    const text = repos.privateRepo.read(quiz!)!;
    expect(text).toContain("kind: quiz");
    expect(text).toContain('"role": "feedback", "score": 1, "self": true');
    expect(text).toContain('"score": 0, "self": true');
    // The answers given are in the flashcards, the latest first.
    await page.goto("?repo=alice/eugenia-wiki&view=/n/01M6BC89W0J04TZ0V9ZXT186H6");
    const answers = page.locator(".quiz-answers .quiz-answer");
    await expect(answers).toHaveCount(2);
    await expect(answers.first()).toContainText("self-assessment");
    await expect(answers.last()).toContainText("I think it is Lilita the Pita");
    await expect(answers.last()).toContainText("The answer is incorrect");
  });

  test("offline: changes are queued, then sent when the network is back", async ({
    page,
    context,
  }) => {
    const repos = await demoRepos();
    await openOwner(page, repos);
    // Without a service worker (disabled during tests), the views must be loaded before going offline.
    await page.locator(".app-bar").getByTitle("Changes and synchronization").click();
    await expect(page.getByRole("heading", { name: "Changes", level: 1 })).toBeVisible();
    await sidebar(page).getByRole("link", { name: "History" }).click();
    await page.getByRole("link", { name: "Edit", exact: true }).click();
    await expect(page.locator(".cm-content")).toBeVisible();
    await context.setOffline(true);
    await page.locator(".cm-content").click();
    await page.keyboard.type("Written offline.");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.locator(".app-bar").getByTitle("Changes and synchronization").click();
    await page.getByRole("button", { name: "Queue (offline)" }).click();
    await expect(page.getByRole("heading", { name: "Queued" })).toBeVisible();
    expect(repos.privateRepo.read("wiki/history/index.md")).not.toContain("Written offline.");
    await context.setOffline(false);
    await expect(page.getByText("Changes saved to the repository.")).toBeVisible();
    expect(repos.privateRepo.read("wiki/history/index.md")).toContain("Written offline.");
  });

  test("makes a page public or private in one click on its icon", async ({ page }) => {
    const repos = await demoRepos();
    await openOwner(page, repos);
    const graph = page.locator(".graph-canvas");
    const card = (title: RegExp) =>
      graph
        .locator(".react-flow__node")
        .filter({ has: page.locator(".graph-card__title", { hasText: title }) });
    const title = graph.locator(
      ".react-flow__node:has(.graph-card.is-selected) .graph-card__title",
    );
    // "Cogito" is private, under a private category.
    await page.getByRole("button", { name: "Show everything" }).click();
    await card(/^Philosophy and thought$/).click();
    await page.keyboard.press("ArrowRight");
    await expect(title).toHaveText("Cogito");
    // Its icon in the graph: public at once, with the category above it; nothing else to do.
    await card(/^Cogito$/)
      .getByRole("button", { name: 'Make "Cogito" public' })
      .click();
    await expect(
      page.getByText('"Cogito" made public, with 1 page above it (waiting to be saved).'),
    ).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(
      card(/^Cogito$/).getByRole("button", { name: 'Make "Cogito" private' }),
    ).toBeVisible();
    await expect(
      card(/^Philosophy and thought$/).getByRole("button", {
        name: 'Make "Philosophy and thought" private',
      }),
    ).toBeVisible();
    await expect(title).toHaveText("Cogito");
    await commitAll(page);
    expect(repos.privateRepo.read("wiki/philosophy-and-thought/index.md")).toContain(
      "visibility: public",
    );
    expect(repos.privateRepo.read("wiki/philosophy-and-thought/cogito/index.md")).toContain(
      "visibility: public",
    );
    // The flashcard inherits from its knowledge item, without its own visibility.
    expect(
      repos.privateRepo.read(
        "wiki/philosophy-and-thought/cogito/what-phrase-does-descartes-put/index.md",
      ),
    ).not.toContain("visibility:");

    // On the page, its badge: private again, with its whole branch.
    await page.goto("?repo=alice/eugenia-wiki&view=/n/01M6C7Q6W06NJ8J9ABSTVJ73S5");
    await page.getByRole("button", { name: 'Make "Philosophy and thought" private' }).click();
    await expect(
      page.getByText(
        /^"Philosophy and thought" made private, with \d+ public pages? of its branch/,
      ),
    ).toBeVisible();
    await commitAll(page);
    expect(repos.privateRepo.read("wiki/philosophy-and-thought/index.md")).toContain(
      "visibility: private",
    );
    expect(repos.privateRepo.read("wiki/philosophy-and-thought/cogito/index.md")).toContain(
      "visibility: private",
    );
  });

  test("browses the library and the knowledge drawn from a source", async ({ page }) => {
    const repos = await demoRepos();
    await openOwner(page, repos);
    await sidebar(page).getByRole("tab", { name: "Library" }).click();
    await sidebar(page).getByRole("link", { name: "Article on Lilith" }).click();
    await expect(page.getByRole("heading", { name: "Article on Lilith", level: 1 })).toBeVisible();
    await expect(page.locator(".notice")).toContainText("article.pdf");
    // A private source: only its bibliographic record is published.
    await expect(page.locator("main")).toContainText("only its bibliographic record");
    const used = page.locator("section", { hasText: "Knowledge drawn from this source" });
    await expect(used.getByRole("link", { name: "Lilith", exact: true })).toBeVisible();
    await expect(used.getByRole("link", { name: "Lilith, Adam's first wife" })).toBeVisible();
    await page.goto("?repo=alice/eugenia-wiki&view=/library&kind=book");
    await expect(page.locator(".library-item")).toHaveCount(1);
    await expect(page.locator(".library-item")).toContainText("René Descartes");
    // A knowledge item without a source is reported.
    await expect(page.locator(".oe-alert", { hasText: "needing a source" })).toContainText(
      "First exoplanet",
    );
  });

  test("files the sources in the categories: counters in the tree, filtered views", async ({
    page,
  }) => {
    const repos = await demoRepos();
    await openOwner(page, repos);
    await page.goto("?repo=alice/eugenia-wiki&view=/n/01M6B8TE80FWZWZ9A13320JP2Z");
    const sources = page.locator("section", { hasText: "Add a source" });
    await expect(sources.getByRole("link", { name: "Article on Lilith" })).toBeVisible();
    await expect(sources.getByRole("link", { name: "Wikipedia: Lilith" })).toBeVisible();
    // In the tree, each branch counts its sources and discussions, discreetly.
    const row = (title: string) =>
      sidebar(page).locator(".tree-row", {
        has: page.getByRole("link", { name: title, exact: true }),
      });
    await expect(
      row("Demo wiki").getByRole("link", { name: "Sources of this branch: 4" }),
    ).toBeVisible();
    await expect(
      row("Demo wiki").getByRole("link", { name: "Discussions of this branch: 4" }),
    ).toBeVisible();
    await row("Religion and beliefs")
      .getByRole("link", { name: "Sources of this branch: 2" })
      .click();
    await expect(page.getByRole("heading", { name: "Library", level: 1 })).toBeVisible();
    await expect(page.locator(".library-item")).toHaveCount(2);
    await expect(sidebar(page).locator(".side-panel__filter")).toContainText(
      "In Religion and beliefs",
    );
    await sidebar(page).getByRole("tab", { name: "Wiki" }).click();
    await row("Religion and beliefs")
      .getByRole("link", { name: "Discussions of this branch: 2" })
      .click();
    await expect(page.getByRole("heading", { name: "Discussions", level: 1 })).toBeVisible();
    await expect(page.locator(".discussion-item")).toHaveCount(2);
    await expect(page.locator(".discussion-item").first()).toContainText(
      "Lilith and the Black Moon",
    );

    // A source page: where it is filed.
    await page.goto("?repo=alice/eugenia-wiki&view=/n/01M6BK4140P9T3R69AH4Y8K1PA");
    await expect(page.locator(".breadcrumb")).toContainText("Religion and beliefs");
    await expect(page.locator(".source-filing")).toContainText(
      "Filed in Demo wiki › Religion and beliefs",
    );

    // Filing a source elsewhere: one commit, the library follows.
    await page.goto("?repo=alice/eugenia-wiki&view=/n/01M6NACZ40H8ERX9S8220DYTMW");
    await page.locator(".source-filing").getByRole("button", { name: "Change" }).click();
    await page.getByLabel("Page title").fill("History");
    await page.getByRole("option", { name: /History/ }).click();
    await expect(page.getByText("Changes saved to the repository.")).toBeVisible();
    expect(repos.privateRepo.read("library/discourse-on-the-method/index.md")).toContain(
      "category: 01M6CEJY409R5NH5S6H1J8AM6Q",
    );
    await page.goto("?repo=alice/eugenia-wiki&view=/library&category=01M6CEJY409R5NH5S6H1J8AM6Q");
    await expect(page.locator(".library-item")).toHaveCount(1);
    await expect(page.locator(".library-item")).toContainText("In History");
  });

  test("browses the index of a source like the wiki", async ({ page }) => {
    const repos = await demoRepos();
    await openOwner(page, repos);
    await page.goto("?repo=alice/eugenia-wiki&view=/n/01M6G9KPP03D31H8CGR4EZWQ50");
    const index = page.locator("#source-index");
    await expect(index).toContainText("Up to date");
    await expect(index).toContainText("a mathematical point in the lunar orbit");
    await expect(index.locator(".child-card")).toHaveCount(4);
    // The proposed knowledge is not in the wiki: the user adds it if they wish.
    await expect(index.getByRole("button", { name: /Add these 6 items to my wiki/ })).toBeVisible();
    await expect(index.getByRole("link", { name: "Review first" })).toBeVisible();
    await index.locator(".child-card", { hasText: "A slow cycle" }).click();

    // A section: a page of its own, in the hierarchy of the wiki and of the source.
    await expect(page.getByRole("heading", { name: "A slow cycle", level: 1 })).toBeVisible();
    await expect(page.locator(".breadcrumb")).toContainText(
      "Demo wiki › Science › Astronomy › Wikipedia: Black Moon Lilith",
    );
    await expect(page.locator("main")).toContainText("nine years");
    // The library panel shows the index of the source, with the open section.
    const panel = sidebar(page);
    await expect(panel.getByRole("tab", { name: "Library" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(panel.locator(".tree-row.is-current")).toContainText("A slow cycle");
    await page
      .locator(".section-nav")
      .getByRole("link", { name: /The name/ })
      .click();
    await expect(page.getByRole("heading", { name: "The name", level: 1 })).toBeVisible();
    await panel.getByRole("link", { name: "A point, not a body" }).click();
    await expect(
      page.getByRole("heading", { name: "A point, not a body", level: 1 }),
    ).toBeVisible();
  });

  test("gathers all the discussions, filterable by kind", async ({ page }) => {
    const repos = await demoRepos();
    await openOwner(page, repos);
    await sidebar(page).getByRole("tab", { name: "Discussions" }).click();
    await expect(sidebar(page)).toContainText("Lilith and the Black Moon");
    await page.goto("?repo=alice/eugenia-wiki&view=/discussions");
    await expect(page.locator(".discussion-item")).toHaveCount(4);
    await page.getByRole("button", { name: /Quick note/ }).click();
    await expect(page.locator(".discussion-item")).toHaveCount(1);
    await page.locator(".discussion-item").click();
    await expect(page.getByRole("heading", { name: "51 Pegasi b", level: 1 })).toBeVisible();
    await expect(page.locator(".conversation")).toContainText("needs a source");
    // The knowledge extracted from the note points back to its original discussion.
    await page.goto("?repo=alice/eugenia-wiki&view=/n/01M6M29CX0YR71WFM59B6FRX44");
    await expect(page.getByText("Extracted from the discussion")).toBeVisible();
    // A quiz can be read again, not continued.
    await page.goto("?repo=alice/eugenia-wiki&view=/discussions&kind=quiz");
    await page.locator(".discussion-item").click();
    await expect(page.getByRole("link", { name: /Start another quiz/ })).toBeVisible();
    await expect(page.getByLabel("Your message")).toHaveCount(0);
  });
});

test.describe("Eugenia (simulated AI)", () => {
  test("regenerates a stale description, reviewed before the commit", async ({ page }) => {
    const repos = await demoRepos();
    const calls = await installFakeClaude(page, {
      summary: "New description of astronomy.",
    });
    await openOwner(page, repos, { ai: true });
    // A change makes the description of "Astronomy" stale.
    await page.goto("?repo=alice/eugenia-wiki&view=/n/01M6GAPFZ0FMHD7Q6JQAKK3PHP/edit");
    await page.locator(".cm-content").first().click();
    await page.keyboard.press("End");
    await page.keyboard.type(" It is the opposite of the perigee.");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.locator(".knowledge")).toContainText("the opposite of the perigee");
    await page.goto("?repo=alice/eugenia-wiki&view=/summaries&root=01M6BSZRC0GMZD0N3KYADANR5K");
    await page.getByRole("button", { name: /Regenerate the branch/ }).click();
    await page.getByRole("button", { name: "Understood, send" }).click();
    await expect(page.getByLabel("New description")).toHaveValue("New description of astronomy.");
    await page.getByRole("button", { name: "Accept" }).click();
    await page.getByRole("button", { name: "Save to the repository" }).click();
    await expect(page.getByText("Changes saved to the repository.")).toBeVisible();
    expect(repos.privateRepo.read("wiki/science/astronomy/_summary.md")).toContain(
      "New description of astronomy.",
    );
    expect(calls[0]!.model).toBe("claude-opus-5-5");
    expect(calls[0]!.messages[0]!.content).toContain("Title: Astronomy");
  });

  test("extracts knowledge from a pasted text into the categories Eugenia proposes, in one commit", async ({
    page,
  }) => {
    const repos = await demoRepos();
    const calls = await installFakeClaude(page, {
      highlights: ["Hypatia was a Greek mathematician", "She taught in Alexandria"],
      category: "Alexandrian scholars",
    });
    await openOwner(page, repos, { ai: true });
    await page.goto("?repo=alice/eugenia-wiki&view=/n/01M6B8TE80FWZWZ9A13320JP2Z/extract");
    await page.getByRole("tab", { name: "Paste a text" }).click();
    await page.getByLabel("Source title").fill("Notes on Hypatia");
    await page
      .getByLabel("Text", { exact: true })
      .fill("Hypatia was a Greek mathematician. She taught in Alexandria in the 4th century.");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Highlight with Eugenia" }).click();
    await page.getByRole("button", { name: "Understood, send" }).click();
    await expect(page.locator(".source-text mark")).toHaveCount(2);
    await page.getByRole("button", { name: "Propose knowledge" }).click();
    await expect(page.getByRole("heading", { name: "2 knowledge items to create" })).toBeVisible();
    // Eugenia files the knowledge of the document together, in a new category.
    const category = page.getByLabel("Title of the new category");
    await expect(category).toHaveValue("Alexandrian scholars");
    await expect(page.locator(".planned-category")).toContainText("2 knowledge items");
    await category.fill("Scholars of Alexandria");
    await expect(page.locator(".proposal select").first()).toContainText(
      "Demo wiki > Religion and beliefs > Scholars of Alexandria (new)",
    );
    const categorize = calls.find((c) => c.messages[0]!.content.includes("<document>"))!;
    expect(categorize.system).toContain("Wikipedia");
    expect(categorize.messages[0]!.content).toContain("Title: Notes on Hypatia");
    await page.getByRole("button", { name: "Create 2 knowledge items" }).click();
    await expect(page.getByRole("heading", { name: "2 knowledge items created" })).toBeVisible();
    await expect(page.getByText("In 1 new category:")).toBeVisible();
    await expect(page.getByText("Changes saved to the repository.")).toBeVisible();
    // The pasted text becomes a library source, cited by the knowledge.
    const source = repos.privateRepo.read("library/notes-on-hypatia/index.md")!;
    expect(source).toContain("type: source");
    const id = /^id: (\S+)$/m.exec(source)![1]!;
    expect(
      repos.privateRepo.read("wiki/religion-and-beliefs/scholars-of-alexandria/index.md"),
    ).toContain("title: Scholars of Alexandria");
    const knowledge = repos.privateRepo.read(
      "wiki/religion-and-beliefs/scholars-of-alexandria/knowledge-1/index.md",
    )!;
    expect(knowledge).toContain("type: knowledge");
    expect(knowledge).toContain(`extracted_from: ${id}`);
    expect(knowledge).toContain(`- ref: ${id}`);
    const card = repos.privateRepo
      .paths()
      .find((p) =>
        p.startsWith("wiki/religion-and-beliefs/scholars-of-alexandria/knowledge-1/question-1"),
      );
    expect(repos.privateRepo.read(card!)).toContain("type: flashcard");
    expect(repos.privateRepo.log()[0]).toBe(
      'Extraction: 2 knowledge items from "Notes on Hypatia"',
    );
    // Common hierarchy: the new source is filed where its knowledge goes.
    const categoryId = /^id: (\S+)$/m.exec(
      repos.privateRepo.read("wiki/religion-and-beliefs/scholars-of-alexandria/index.md")!,
    )![1]!;
    expect(source).toContain(`category: ${categoryId}`);
  });

  test("questions search the sources filed in the categories, down to the sections of their index", async ({
    page,
  }) => {
    const repos = await demoRepos();
    const source = "01M6G9KPP03D31H8CGR4EZWQ50";
    const section = `${source}#mean-and-true-black-moon`;
    const calls = await installFakeClaude(page, {
      // Goes down into the source filed in the category, then reads a section of its index.
      exploration: () => ({ explore: [source], read: [section], enough: false }),
      reply: `Astrologers compute a mean and a true Black Moon [Mean and true](eugenia:${section}).`,
    });
    await openOwner(page, repos, { ai: true });
    await page.goto("?repo=alice/eugenia-wiki&view=/n/01M6BSZRC0GMZD0N3KYADANR5K/ask");
    await page.getByLabel("Your question").fill("How is the Black Moon computed?");
    await page.getByRole("button", { name: "Ask Eugenia" }).click();
    await page.getByRole("button", { name: "Understood, send" }).click();
    const log = page.locator(".steps-log");
    await expect(log).toContainText('Goes down into "Wikipedia: Black Moon Lilith"');
    await expect(log).toContainText('Reads "Mean and true Black Moon"');
    await expect(page.locator(".oe-card")).toContainText("a mean and a true Black Moon");
    const based = page.locator("section", { hasText: "Based on" });
    const link = based.getByRole("link", { name: "Mean and true Black Moon" });
    await expect(link).toHaveAttribute(
      "href",
      `?repo=alice/eugenia-wiki&view=/n/${source}&s=mean-and-true-black-moon`,
    );
    // The answer is based on what was read, and only on it.
    const answer = calls.at(-1)!;
    expect(answer.system).toContain("using only what you have read");
    expect(answer.messages[0]!.content).toContain("averaged orbit");
    // The cited section opens as a page of the index of its source.
    await link.click();
    await expect(
      page.getByRole("heading", { name: "Mean and true Black Moon", level: 1 }),
    ).toBeVisible();
  });

  test("indexes sources in the background, with the chosen model, while browsing", async ({
    page,
  }) => {
    const repos = await demoRepos();
    const mistral = await installFakeMistral(page, { chatDelayMs: 1500 });
    await openOwner(page, repos);
    await page.goto("?repo=alice/eugenia-wiki&view=/settings");
    await page.getByLabel("Mistral API key").fill("mistral-test");
    // The models of the indexing: Mistral Small without reasoning by default.
    await expect(page.getByLabel(/Mistral Small — without reasoning/)).toBeChecked();
    // One key for every use: the conversations too, the search by meaning, the transcription.
    await expect(page.getByLabel("Conversations and tasks").locator("option:checked")).toHaveText(
      "Automatic — Mistral Medium (Mistral)",
    );
    await expect(
      page.getByLabel("Transcription of recordings").locator("option:checked"),
    ).toHaveText("Automatic — Voxtral Mini Transcribe (Mistral)");
    await page.getByRole("button", { name: "Save the settings" }).click();
    // First AI configuration (Eugenia now talks with Mistral): question about private nodes.
    await page.getByRole("button", { name: "No, use my provider" }).click();
    await expect(page.getByText("Settings saved.")).toBeVisible();

    await page.goto("?repo=alice/eugenia-wiki&view=/tasks");
    await expect(page.getByRole("heading", { name: "Eugenia's tasks", level: 1 })).toBeVisible();
    // The demo sources are already indexed.
    await expect(page.locator(".index-status--current")).toHaveCount(4);
    await expect(page.getByRole("button", { name: "Index 0 sources" })).toBeDisabled();
    await page.getByLabel("Indexing model").selectOption({ label: "Ministral 8B" });
    await page
      .locator(".library-item", { hasText: "Wikipedia: Lilith" })
      .getByRole("button", { name: "Index again" })
      .click();
    await expect(page.locator(".task-list")).toContainText("Index of Wikipedia: Lilith");
    // The user keeps browsing (a link, the app is not reloaded): the progress shows in the app bar.
    await sidebar(page).getByRole("link", { name: "Religion and beliefs" }).click();
    await expect(page).toHaveURL(
      /\?repo=alice\/eugenia-wiki&view=\/n\/01M6B8TE80FWZWZ9A13320JP2Z$/,
    );
    await expect(page.locator(".app-bar").getByText("Indexing 0/1")).toBeVisible();
    await expect(page.getByText('"Wikipedia: Lilith" is indexed.')).toBeVisible();
    await expect(page.locator(".app-bar").getByText(/Indexing/)).toHaveCount(0);
    expect(mistral.chat).toEqual([{ model: "ministral-8b-latest", title: "Wikipedia: Lilith" }]);
    expect(repos.privateRepo.log()[0]).toBe('Index of "Wikipedia: Lilith"');
    expect(repos.privateRepo.read("library/wikipedia-lilith/_index/main-idea/index.md")).toContain(
      "**Wikipedia: Lilith**: Article of the collaborative encyclopedia",
    );
    // The proposed knowledge stays in the index: nothing is added to the wiki.
    expect(repos.privateRepo.paths().filter((p) => p.includes("main-idea-of"))).toEqual([]);
    // With search by meaning set up, the sections are embedded in the same commit.
    expect(
      repos.privateRepo.read("library/wikipedia-lilith/_index/_embeddings.json"),
    ).toBeDefined();
  });

  test("the library under the root: its quick search, the originals, a recording transcribed", async ({
    page,
  }) => {
    const repos = await demoRepos();
    const mistral = await installFakeMistral(page);
    await openOwner(page, repos);
    // A Mistral key: everything Eugenia does, the transcription of recordings included.
    await page.goto("?repo=alice/eugenia-wiki&view=/settings");
    await page.getByLabel("Mistral API key").fill("mistral-test");
    await page.getByRole("button", { name: "Save the settings" }).click();
    await page.getByRole("button", { name: "No, use my provider" }).click();
    await expect(page.getByText("Settings saved.")).toBeVisible();
    await page.goto("?repo=alice/eugenia-wiki");
    const graph = page.locator(".graph-canvas");
    const card = (title: RegExp) =>
      graph
        .locator(".react-flow__node")
        .filter({ has: page.locator(".graph-card__title", { hasText: title }) });
    const title = graph.locator(
      ".react-flow__node:has(.graph-card.is-selected) .graph-card__title",
    );
    const pick = async (name: RegExp) => {
      // (A click while the view moves may miss: again, until the card is the active one.)
      await expect(async () => {
        await page.getByRole("button", { name: "Show everything" }).click();
        await card(name).click();
        await expect(title).toHaveText(name, { timeout: 2000 });
      }).toPass();
    };
    const sources = graph.locator(".react-flow__node:has(.graph-card--source)");

    // The library, every source under it; its quick search keeps those it finds.
    await pick(/^Library$/);
    await expect(sources).toHaveCount(4);
    const search = card(/^Library$/).getByRole("textbox", { name: "Search the library" });
    await search.fill("black moon");
    await expect(sources).toHaveCount(1);
    await expect(card(/^Library$/)).toContainText("1 of 4 sources");
    // Enter: the first source found, with the parts of its index and its original.
    await search.press("Enter");
    await expect(title).toHaveText("Wikipedia: Black Moon Lilith");
    await expect(
      graph.locator(".react-flow__node:has(.graph-card--section)").first(),
    ).toBeVisible();
    await expect(
      card(/^Wikipedia: Black Moon Lilith$/).getByRole("link", { name: "en.wikipedia.org" }),
    ).toHaveAttribute("href", "https://en.wikipedia.org/wiki/Black_Moon_Lilith");
    // Back in the library: Escape clears the search.
    await page.keyboard.press("ArrowLeft");
    await expect(title).toHaveText("Library");
    await search.focus();
    await page.keyboard.press("Escape");
    await expect(sources).toHaveCount(4);
    // A source with its file: the file, within reach.
    await pick(/^Article on Lilith$/);
    await expect(
      card(/^Article on Lilith$/).getByRole("button", { name: "article.pdf" }),
    ).toBeVisible();
    await expect(
      card(/^Article on Lilith$/).getByRole("link", { name: "example.org" }),
    ).toBeVisible();

    // A recording added from the library: transcribed into plain text — the recording itself is
    // not kept —, saved in one commit, then indexed like any other source.
    await page.keyboard.press("ArrowLeft");
    await expect(title).toHaveText("Library");
    await search.focus();
    const chooser = page.waitForEvent("filechooser");
    await card(/^Library$/)
      .getByRole("option", { name: /^\/import Add a recording, a PDF or a text/ })
      .click();
    await (
      await chooser
    ).setFiles({
      name: "Lecture_on_Lilith.mp3",
      mimeType: "audio/mpeg",
      buffer: Buffer.from([0x49, 0x44, 0x33, 1, 2, 3, 4]),
    });
    // A private recording goes to Mistral: the warning, once.
    await page.getByRole("button", { name: "Understood, send" }).click();
    await expect(page.getByText('"Lecture on Lilith" is in your library.')).toBeVisible();
    await expect(title).toHaveText("Lecture on Lilith");
    const lecture = card(/^Lecture on Lilith$/);
    await expect(lecture).toContainText("Audio");
    await expect(lecture.getByRole("button", { name: "Listen to the recording" })).toHaveCount(0);
    expect(mistral.transcriptions).toEqual([
      { model: "voxtral-mini-latest", name: "Lecture_on_Lilith.mp3" },
    ]);
    expect(repos.privateRepo.log()).toContain("Source — Lecture on Lilith");
    const page_ = repos.privateRepo.read("library/lecture-on-lilith/index.md")!;
    expect(page_).toContain("kind: audio");
    expect(page_).not.toContain("file:");
    expect(page_).toContain(FAKE_TRANSCRIPT);
    expect(
      repos.privateRepo
        .paths()
        .filter((p) => p.startsWith("library/lecture-on-lilith/") && !p.includes("/_index/")),
    ).toEqual(["library/lecture-on-lilith/index.md"]);
    // Indexed in the background, from its text.
    await expect(page.getByText('"Lecture on Lilith" is indexed.')).toBeVisible();
    expect(mistral.chat.map((c) => c.title)).toContain("Lecture on Lilith");
    await expect(lecture).toContainText("This lecture is about the Black Moon.");
  });

  test("reviews the knowledge proposed by the index, filed in the category of the source", async ({
    page,
  }) => {
    const repos = await demoRepos();
    await installFakeClaude(page);
    await openOwner(page, repos, { ai: true });
    await page.goto("?repo=alice/eugenia-wiki&view=/n/01M6G9KPP03D31H8CGR4EZWQ50");
    await page.getByRole("link", { name: "Review first" }).click();
    // Only the categories of the branch of the source ("Astronomy", public) are sent: no
    // private content, no confirmation.
    // No highlighting: the proposals of the index are ready to review, in categories.
    await expect(page.getByRole("heading", { name: "6 knowledge items to create" })).toBeVisible();
    await expect(page.locator(".proposal").first()).toContainText("Black Moon");
    await page.getByRole("button", { name: "Create 6 knowledge items" }).click();
    await expect(page.getByRole("heading", { name: "6 knowledge items created" })).toBeVisible();
    await expect(page.getByText("Changes saved to the repository.")).toBeVisible();
    const created = repos.privateRepo
      .paths()
      .filter(
        (p) =>
          p.endsWith("/index.md") &&
          repos.privateRepo.read(p)!.includes("extracted_from: 01M6G9KPP03D31H8CGR4EZWQ50"),
      );
    expect(created).toHaveLength(6);
    // The knowledge of a source stays in its category ("Astronomy") or below it.
    expect(created.every((p) => p.startsWith("wiki/science/astronomy/"))).toBe(true);
  });

  test("adds one proposed knowledge item to the wiki in one click, without review", async ({
    page,
  }) => {
    const repos = await demoRepos();
    await installFakeClaude(page);
    await openOwner(page, repos, { ai: true });
    await page.goto(
      "?repo=alice/eugenia-wiki&view=/n/01M6G9KPP03D31H8CGR4EZWQ50&s=mean-and-true-black-moon",
    );
    await page
      .getByRole("button", { name: 'Add "Difference between mean and true Black Moon" to my wiki' })
      .click();
    await expect(page.getByText("1 knowledge item added to your wiki.")).toBeVisible();
    await expect(
      page.locator(".proposed-knowledge").getByRole("link", { name: "In your wiki" }),
    ).toBeVisible();
    const knowledge = repos.privateRepo
      .paths()
      .find(
        (p) =>
          p.endsWith("/index.md") &&
          repos.privateRepo.read(p)!.includes("title: Difference between mean and true Black Moon"),
      )!;
    expect(knowledge.startsWith("wiki/science/astronomy/")).toBe(true);
    const text = repos.privateRepo.read(knowledge)!;
    expect(text).toContain("extracted_from: 01M6G9KPP03D31H8CGR4EZWQ50");
    expect(text).toContain("- ref: 01M6G9KPP03D31H8CGR4EZWQ50");
    // With its first flashcard.
    const folder = knowledge.slice(0, -"index.md".length);
    expect(
      repos.privateRepo
        .paths()
        .some(
          (p) =>
            p.startsWith(folder) &&
            p !== knowledge &&
            repos.privateRepo.read(p)!.includes("type: flashcard"),
        ),
    ).toBe(true);
    expect(repos.privateRepo.log()[0]).toBe(
      'Knowledge "Difference between mean and true Black Moon", from "Wikipedia: Black Moon Lilith"',
    );
  });

  test("re-evaluates the stale descriptions in the background, without asking for each one", async ({
    page,
  }) => {
    const repos = await demoRepos();
    await installFakeClaude(page, { summary: "Description written in the background." });
    await installFakeGitHub(page, {
      token: TOKEN,
      repos: [repos.privateRepo, repos.publicRepo],
      raw: [repos.publicRepo],
    });
    await saveSettings(page, { token: TOKEN, anthropicKey: "sk-ant-test", autoSummarize: true });
    await page.goto("?repo=alice/eugenia-wiki");
    // A change makes the description of "Astronomy", then of its ancestors, stale.
    await page.goto("?repo=alice/eugenia-wiki&view=/n/01M6GAPFZ0FMHD7Q6JQAKK3PHP/edit");
    await page.locator(".cm-content").first().click();
    await page.keyboard.press("End");
    await page.keyboard.type(" It is the opposite of the perigee.");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.locator(".knowledge")).toContainText("the opposite of the perigee");
    await page.locator(".app-bar").getByTitle("Changes and synchronization").click();
    await page.getByRole("button", { name: "Save to the repository" }).click();
    // Once everything is saved, Eugenia re-evaluates the descriptions on her own.
    await page.getByRole("button", { name: "Understood, send" }).click();
    await browse(page, "?repo=alice/eugenia-wiki&view=/tasks");
    await expect(page.getByText("Every description of your sub-wikis is up to date.")).toBeVisible({
      timeout: 20_000,
    });
    const log = repos.privateRepo.log();
    expect(log).toContain('Description of "Astronomy"');
    expect(log).toContain('Description of "Science"');
    // From the deepest sub-wiki to the root.
    expect(log.indexOf('Description of "Astronomy"')).toBeGreaterThan(
      log.indexOf('Description of "Science"'),
    );
    expect(repos.privateRepo.read("wiki/science/astronomy/_summary.md")).toContain(
      "Description written in the background.",
    );
  });

  test("suggests subcategories and creates the chosen one", async ({ page }) => {
    const repos = await demoRepos();
    await installFakeClaude(page);
    await openOwner(page, repos, { ai: true });
    await page.goto("?repo=alice/eugenia-wiki&view=/n/01M6B8TE80FWZWZ9A13320JP2Z");
    // The whole branch is public: no confirmation for sending private content.
    await page.getByRole("button", { name: "Suggest subcategories" }).click();
    await expect(page.getByText("Groups the mythological figures.")).toBeVisible();
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await expect(page.getByText('Category "Mythologies" created')).toBeVisible();
    await commitAll(page);
    expect(repos.privateRepo.read("wiki/religion-and-beliefs/mythologies/index.md")).toContain(
      "title: Mythologies",
    );
  });

  test("quiz evaluated by Eugenia: official answer and links to the card below the feedback", async ({
    page,
  }) => {
    const repos = await demoRepos();
    await installFakeClaude(page, { score: 0.6 });
    await openOwner(page, repos, { ai: true });
    await page.goto("?repo=alice/eugenia-wiki&view=/n/01M6B8TE80FWZWZ9A13320JP2Z/quiz");
    await page.getByRole("button", { name: "Start" }).click();
    await page.getByLabel("Your answer").fill("Lilith");
    await page.getByRole("button", { name: "Answer", exact: true }).click();
    const reference = page.locator(".message__reference");
    await expect(reference.getByText("Expected answer", { exact: true })).toBeVisible();
    await expect(reference.getByText("Knowledge", { exact: true })).toBeVisible();
    await expect(reference).toContainText("Lilith");
    await expect(reference.getByRole("link", { name: "Open the card" })).toHaveAttribute(
      "target",
      "_blank",
    );
    await expect(reference.getByRole("link", { name: "Edit the card" })).toHaveAttribute(
      "href",
      /^\?repo=alice\/eugenia-wiki&view=\/n\/[^/&]+\/edit$/,
    );
  });

  test("search by meaning: indexing in one commit, then pages close to a question", async ({
    page,
  }) => {
    const repos = await demoRepos();
    const mistral = await installFakeMistral(page);
    await openOwner(page, repos);
    await page.goto("?repo=alice/eugenia-wiki&view=/settings");
    await page.getByLabel("Mistral API key").fill("mistral-test");
    await page.getByRole("button", { name: "Save the settings" }).click();
    // A Mistral key is enough for Eugenia: the question about private nodes comes at once.
    await page.getByRole("button", { name: "No, use my provider" }).click();
    await expect(page.getByText("Settings saved.")).toBeVisible();

    await page.goto("?repo=alice/eugenia-wiki&view=/search");
    await page.getByLabel("By meaning").check();
    // Categories, knowledge and sources (flashcards repeat their knowledge item), discussions
    // (except quizzes) and the sections of the source indexes: 16 + 3 + 4.
    await expect(page.getByText("0 / 23 elements indexed")).toBeVisible();
    await expect(page.getByText("23 elements to index")).toBeVisible();
    await page.getByRole("button", { name: "Index 23 elements" }).click();
    // Private pages go to Mistral: same confirmation as for Eugenia.
    await page.getByRole("button", { name: "Understood, send" }).click();
    await expect(page.getByText("Changes saved to the repository.")).toBeVisible();
    await expect(page.getByText("23 / 23 elements indexed")).toBeVisible();
    expect(repos.privateRepo.log()[0]).toBe("Semantic index: 23 element(s)");
    expect(
      JSON.parse(repos.privateRepo.read("wiki/religion-and-beliefs/lilith/_embedding.json")!),
    ).toMatchObject({ format: "eugenia-embedding", model: "mistral-embed", dimensions: 64 });
    expect(
      JSON.parse(
        repos.privateRepo.read("library/wikipedia-black-moon-lilith/_index/_embeddings.json")!,
      ),
    ).toMatchObject({ format: "eugenia-embeddings", model: "mistral-embed" });
    expect(
      repos.privateRepo.paths().filter((p) => p.startsWith("discussions/_embeddings/")),
    ).toHaveLength(3);
    expect(mistral.embeddings).toHaveLength(1);

    await page
      .locator(".page")
      .getByLabel("Search", { exact: true })
      .fill("What is the name of the point of an orbit farthest from the Earth?");
    const results = page.locator(".link-list > li");
    await expect(results.first()).toContainText("closeness");
    await expect(results.first().locator("a strong")).toHaveText("Apogee");
    expect(mistral.embeddings).toHaveLength(2);

    // Each indexed element gives access to its vector.
    await page.goto(
      "?repo=alice/eugenia-wiki&view=/n/01M6G9KPP03D31H8CGR4EZWQ50&s=mean-and-true-black-moon",
    );
    await page.locator(".embedding-panel > summary").click();
    await expect(page.locator(".embedding-panel")).toContainText("64 values · mistral-embed");
    await expect(page.locator(".embedding-panel")).toContainText("up to date");
    await expect(page.locator(".embedding-values > li")).toHaveCount(64);
    await page.goto("?repo=alice/eugenia-wiki&view=/n/01M6G9KPP03D31H8CGR4EZWQ50");
    await page.locator(".embedding-panel > summary").click();
    await expect(page.locator(".embedding-values > li")).toHaveCount(64);
  });

  test("quick note: Eugenia answers right away, the note is saved in the discussions", async ({
    page,
  }) => {
    const repos = await demoRepos();
    const calls = await installFakeClaude(page, {
      reply: "1. **Hypatia** taught in Alexandria. Remember to source it.",
    });
    await openOwner(page, repos, { ai: true });
    await sidebar(page).getByRole("tab", { name: "Discussions" }).click();
    await sidebar(page).getByRole("link", { name: "Note", exact: true }).click();
    await expect(page.getByRole("heading", { name: "New quick note", level: 1 })).toBeVisible();
    await page.getByLabel("Your message").fill("Hypatia taught in Alexandria.");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await page.getByRole("button", { name: "Understood, send" }).click();
    await expect(page.locator(".message--eugenia")).toContainText("Remember to source it.");
    expect(calls.at(-1)!.system).toContain("quick note");
    expect(calls.at(-1)!.system).toContain("<library>");
    await page.getByRole("button", { name: "Finish" }).click();
    await expect(page.getByRole("heading", { name: "Discussions", level: 1 })).toBeVisible();
    await expect(page.getByText("Changes saved to the repository.")).toBeVisible();
    // One file per message, beside the index of the conversation.
    const files = repos.privateRepo
      .paths()
      .filter((p) => p.startsWith("discussions/") && p.includes("hypatia"));
    expect(files.map((p) => p.slice(p.lastIndexOf("/") + 1).replace(/^[\d-]+/, "")).sort()).toEqual(
      ["eugenia.md", "index.md", "user.md"],
    );
    const text = files.map((p) => repos.privateRepo.read(p)!).join("\n");
    expect(text).toContain("kind: note");
    expect(text).toContain("Remember to source it.");
  });

  test("a discussion answers from the wiki, and records what the answer is based on", async ({
    page,
  }) => {
    const repos = await demoRepos();
    const lilith = "01M6DP0H707WPFZNQATGBZG5SB";
    const calls = await installFakeClaude(page, {
      exploration: () => ({
        explore: ["01M6B8TE80FWZWZ9A13320JP2Z"],
        read: [lilith],
        enough: false,
      }),
      reply: `Your wiki says [Lilith](eugenia:${lilith}) is a demon of Jewish tradition.`,
    });
    await openOwner(page, repos, { ai: true });
    await page.goto(`?repo=alice/eugenia-wiki&view=/n/${lilith}/discuss`);
    await page.getByLabel("Your message").fill("Who is Lilith?");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await page.getByRole("button", { name: "Understood, send" }).click();
    const reply = page.locator(".message--eugenia").last();
    await expect(reply).toContainText("demon of Jewish tradition");
    await expect(reply.locator(".message__sources")).toContainText("Based on Lilith");
    const discussion = calls.at(-1)!;
    expect(discussion.system).toContain("based only on the user's wiki");
    expect(discussion.system).toContain(`<knowledge>\n### Lilith (knowledge, ${lilith})`);
    await page.getByRole("button", { name: "Finish" }).click();
    await expect(page.getByText("Changes saved to the repository.")).toBeVisible();
    // Eugenia's answer, in its own file: what it is based on, the message it answers.
    const files = repos.privateRepo
      .paths()
      .filter((p) => p.startsWith("discussions/") && p.includes("who-is-lilith"));
    const answer = repos.privateRepo.read(files.find((p) => p.endsWith("-eugenia.md"))!)!;
    expect(answer).toContain(`based_on:\n  - ${lilith}`);
    expect(answer).toMatch(/\nparent: \w{26}\n/);
  });

  test("proposes new flashcards for a knowledge item", async ({ page }) => {
    const repos = await demoRepos();
    await installFakeClaude(page);
    await openOwner(page, repos, { ai: true });
    await page.goto("?repo=alice/eugenia-wiki&view=/n/01M6GA4610GKWKVM8WDX8DG6R2");
    // Public knowledge item: no confirmation for sending private content.
    await page.getByRole("button", { name: "Propose flashcards" }).click();
    await expect(page.getByLabel("Question").first()).toHaveValue(
      "Which point do astrologers call Lilith?",
    );
    await page.getByRole("button", { name: "Add the selected flashcards" }).click();
    await expect(page.getByText("Changes saved to the repository.")).toBeVisible();
    await expect(page.locator(".flashcard-list > li")).toHaveCount(2);
    const added = repos.privateRepo
      .paths()
      .find((p) => p.startsWith("wiki/science/astronomy/black-moon/which-point"))!;
    expect(repos.privateRepo.read(added)).toContain("## Expected answer\nThe Black Moon");
  });
});
