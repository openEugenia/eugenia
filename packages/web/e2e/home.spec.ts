/** The first page of the app, before any wiki is opened. */
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";

/** Contrast between the color of a text and the background of the banner (WCAG). */
const contrast = (page: Page, selector: string): Promise<number> =>
  page.locator(selector).evaluate((element) => {
    const context = document.createElement("canvas").getContext("2d", {
      willReadFrequently: true,
    })!;
    const luminance = (color: string): number => {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].map((byte) => {
        const value = byte / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      }) as [number, number, number];
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const text = luminance(getComputedStyle(element).color);
    const banner = luminance(getComputedStyle(element.closest(".oe-hero")!).backgroundColor);
    return (Math.max(text, banner) + 0.05) / (Math.min(text, banner) + 0.05);
  });

for (const colorScheme of ["light", "dark"] as const)
  test(`the dark banner can be read in the ${colorScheme} theme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.goto("");
    await expect(page.getByRole("heading", { name: "Eugenia", level: 1 })).toBeVisible();
    for (const text of ["h1", ".oe-eyebrow", ".oe-tagline", ".home__lead"])
      expect(await contrast(page, `.oe-hero ${text}`), text).toBeGreaterThan(4.5);
  });

test("the home page tells the version of the app", async ({ page }) => {
  const file = new URL("../package.json", import.meta.url);
  const { version } = JSON.parse(await readFile(file, "utf8")) as { version: string };
  await page.goto("");
  await expect(page.getByText(`version ${version}`)).toBeVisible();
});
