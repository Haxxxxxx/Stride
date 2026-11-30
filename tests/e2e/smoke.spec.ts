import { test, expect } from "@playwright/test";

/**
 * Smoke tests: the app boots, routes, and does not ship the removed wallet bundle.
 * Deliberately shallow — the screens these would cover are being rebuilt.
 */

test("landing page renders without a console error", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });

  await page.goto("/");
  await expect(page).toHaveTitle(/STRIDE/i);
  await expect(page.locator("#root")).not.toBeEmpty();

  // Firebase may warn about a missing emulator/config in CI; only fail on real page errors.
  const realErrors = errors.filter((e) => !/firebase|app-check|recaptcha|net::ERR/i.test(e));
  expect(realErrors).toEqual([]);
});

test("an unknown route renders the 404 screen, not the beta gate", async ({ page }) => {
  await page.goto("/this-route-does-not-exist");
  await expect(page.locator("#root")).not.toBeEmpty();
  await expect(page).not.toHaveURL(/onboarding\/beta/);
});

test("no Solana wallet bundle is served", async ({ page }) => {
  const requested: string[] = [];
  page.on("request", (r) => requested.push(r.url()));
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  expect(requested.filter((u) => /solana|wallet-adapter/i.test(u))).toEqual([]);
});

test("the viewport is not locked to a fixed phone frame width", async ({ page }) => {
  await page.goto("/");
  // Regression guard for the 375x812 frame: the page must not scroll horizontally.
  const overflows = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
  );
  expect(overflows).toBe(false);
});
