/** Wikis written by an earlier version of Eugenia (format 2), and what was published from them. */
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { FakeRepo, installFakeGitHub, readDirectory } from "./fakes.ts";
import { DEMO_DIR, saveSettings, showSideTree, sidebar, TOKEN } from "./fixtures.ts";

const FIXTURES = join(import.meta.dirname, "..", "..", "cli", "test", "fixtures");

test.beforeEach(async ({ page }) => showSideTree(page));

test("the owner converts the wiki, in one commit, then goes on with it", async ({ page }) => {
  const before = readDirectory(join(FIXTURES, "format-2"));
  const repo = new FakeRepo("alice/eugenia-wiki", before);
  await installFakeGitHub(page, { token: TOKEN, repos: [repo], raw: [] });
  await saveSettings(page, { token: TOKEN });
  await page.goto("?repo=alice/eugenia-wiki");
  await expect(page.getByRole("button", { name: "Convert the wiki" })).toBeVisible();
  await expect(page.locator(".page")).toContainText("written by an earlier version of Eugenia");
  // Nothing is written until the owner asks for it.
  expect(repo.log()).toEqual(["Initial"]);

  await page.getByRole("button", { name: "Convert the wiki" }).click();
  await expect(page.getByRole("heading", { name: "Demo wiki", level: 1 })).toBeVisible();
  await expect(page.getByText("Changes saved to the repository.")).toBeVisible();
  expect(repo.log()).toEqual(["Eugenia: conversion to format 3", "Initial"]);
  // The same files as the demo wiki, converted with the command line.
  const after = readDirectory(DEMO_DIR);
  expect(repo.paths()).toEqual([...after.keys()].sort());
  expect(repo.read("wiki/religion-and-beliefs/lilith/index.md")).toBe(
    after.get("wiki/religion-and-beliefs/lilith/index.md")!.toString("utf8"),
  );

  // The discussions, the answers of the quizzes and the index of the sources are still there.
  await page.goto("?repo=alice/eugenia-wiki&view=/n/01M6BC89W0J04TZ0V9ZXT186H6");
  await expect(page.locator(".quiz-answers .quiz-answer")).toContainText(
    "I think it is Lilita the Pita",
  );
  await page.goto("?repo=alice/eugenia-wiki&view=/discussions");
  await page
    .locator("main")
    .getByRole("link", { name: /Lilith and the Black Moon/ })
    .click();
  await expect(page.locator(".message")).toHaveCount(3);
  await page.goto("?repo=alice/eugenia-wiki&view=/tasks");
  await expect(page.locator(".index-status--current")).toHaveCount(4);
});

test("a public wiki published by an earlier version is read as it is", async ({ page }) => {
  const files = readDirectory(join(FIXTURES, "format-2-public"));
  const repo = new FakeRepo("alice/eugenia-wiki-public", files, false);
  await installFakeGitHub(page, { token: "unused", repos: [repo], raw: [repo] });
  await page.goto("?repo=alice/eugenia-wiki-public");
  await expect(page.getByRole("heading", { name: "Demo wiki", level: 1 })).toBeVisible();
  await expect(
    page.getByText("about the figure of Lilith in Jewish tradition", { exact: false }),
  ).toBeVisible();
  await expect(sidebar(page)).not.toContainText("Philosophy");
  // A knowledge item, its sources (one is only a record), a section of an index.
  await page.goto("?repo=alice/eugenia-wiki-public&view=/n/01M6DP0H707WPFZNQATGBZG5SB");
  await expect(page.locator(".knowledge")).toContainText("female demon of Jewish tradition");
  const sources = page.locator("section", {
    has: page.getByRole("heading", { name: "References", level: 2 }),
  });
  await expect(sources.getByRole("link", { name: "Wikipedia: Lilith" })).toBeVisible();
  await expect(sources).toContainText("Record only");
  await page.goto(
    "?repo=alice/eugenia-wiki-public&view=/n/01M6G9KPP03D31H8CGR4EZWQ50&s=mean-and-true-black-moon",
  );
  await expect(
    page.getByRole("heading", { name: "Mean and true Black Moon", level: 1 }),
  ).toBeVisible();
  expect(repo.log()).toEqual(["Initial"]);
});
