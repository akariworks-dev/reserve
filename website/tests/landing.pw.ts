import { expect, test } from "@playwright/test";

test("the demo releases, confirms, remembers and resets slots locally", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/")) requests.push(request.url());
  });
  await page.goto("/");
  const demo = page.locator("booking-demo");
  const button = (name: string) => demo.getByRole("button", { name, exact: true });
  const selected = demo.locator(".days button[aria-pressed=true]");
  const date = await selected.getAttribute("aria-label");
  await button("Next week").click();
  await expect(selected).not.toHaveAttribute("aria-label", date!);
  await button("Previous week").click();
  await expect(selected).toHaveAttribute("aria-label", date!);
  await demo.locator(".days button").nth(4).click();
  const slot = await demo.locator(".times button:enabled").first().innerText();
  await button(slot).click();
  await button("Hold slot").click();
  await expect(demo.getByRole("heading")).toHaveText("Slot held");
  await expect(demo.locator(".when")).toContainText(slot);
  await button("Release").click();
  await expect(button(slot)).toBeEnabled();
  await button(slot).click();
  await button("Hold slot").click();
  await button("Confirm booking").click();
  await expect(demo.getByRole("heading")).toHaveText("Booking confirmed");
  await button("Book another").click();
  await expect(button(slot)).toBeDisabled();
  await button("Reset demo").click();
  await demo.locator(".days button").nth(4).click();
  await expect(button(slot)).toBeEnabled();
  expect(requests).toEqual([]);
});

test("an expired hold returns to selection", async ({ page }) => {
  await page.clock.install();
  await page.goto("/");
  await page.getByRole("button", { name: "Hold slot" }).click();
  await page.clock.fastForward(31_000);
  await expect(page.getByText("Hold expired")).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirm booking" })).toBeHidden();
});

test("the client import can be copied and documentation is searchable", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  await page.getByLabel("Import example").selectOption({ label: "Client" });
  await page.getByLabel("Copy import").click();
  await expect(page.getByText("Copied!")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("reservation-engine/api");
  await page.locator("starlight-theme-select select").selectOption("light");
  await page.getByRole("link", { name: "Get started" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.locator("h1")).toHaveText("Getting Started");
  await page.locator("[data-open-modal]").click();
  await page.locator("dialog input").fill("booking policies");
  await page.locator('dialog a[href*="/policies/"]').first().click();
  await expect(page.locator("h1")).toHaveText("Booking policies");
});

test("small screens retain navigation, demo and readable content", async ({ page }) => {
  await page.goto("/");
  for (const width of [320, 375, 768, 820, 1080, 1300]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(page.getByRole("button", { name: "Hold slot" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await page.setViewportSize({ width: 375, height: 812 });
  await page.getByRole("button", { name: "Navigation menu" }).click();
  await page.locator("#navigation").getByRole("link", { name: "REST API" }).click();
  await expect(page.locator("h1")).toHaveText("REST API");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});
