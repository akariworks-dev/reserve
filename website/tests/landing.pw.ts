import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import payloadAdapter from "../../packages/payload/package.json" with { type: "json" };
import { engineVersion, version } from "../src/data/release";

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
  await expect(demo.getByRole("heading")).toHaveText(`${slot} is on hold.`);
  await expect(demo.locator(".when")).toContainText(slot);
  await button("Release").click();
  await expect(button(slot)).toBeEnabled();
  await button(slot).click();
  await button("Hold slot").click();
  await button("Confirm booking").click();
  await expect(demo.getByRole("heading")).toHaveText("Room booked.");
  const confirmation = demo.getByText("It nods. Somehow.");
  await expect(confirmation).toBeVisible();
  await expect(demo.getByRole("timer")).toBeHidden();
  await expect(demo.getByText("409 slot_taken")).toBeHidden();
  await button("Book another").click();
  await expect(button(slot)).toBeDisabled();
  await button("Hold slot").click();
  await expect(confirmation).toBeHidden();
  await expect(demo.getByRole("timer")).toBeVisible();
  await button("Reset demo").click();
  await demo.locator(".days button").nth(4).click();
  await expect(button(slot)).toBeEnabled();
  expect(requests).toEqual([]);
});

test("the 10:30 hold blocks a competing request until it expires", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.clock.install();
  await page.goto("/");
  await page.getByRole("link", { name: "Try the demo" }).click();
  await expect(page).toHaveURL(/\/#demo$/);
  const demo = page.getByRole("region", { name: "Meeting room booking demo" });
  await expect(demo).toBeInViewport();
  await expect(demo).toBeFocused();
  const slot = demo.getByRole("button", { name: "10:30" });
  await expect(slot).toHaveAttribute("aria-pressed", "true");
  const start = new Date(Number(await slot.getAttribute("value"))).toISOString();
  await demo.getByRole("button", { name: "Hold slot" }).click();
  const conflict = demo.getByRole("link", { name: "409 slot_taken" });
  await expect(conflict).toBeVisible();
  await expect(demo.getByText("Second request ·")).toBeVisible();
  await expect(conflict).toHaveAttribute("href", "/slot-holds/#one-slot-two-people");
  await demo.getByRole("button", { name: "Copy hold request" }).click();
  await expect(demo.getByText("Copied!")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    `await api.holds.create({ key, plan: { steps: [{ id: 'visit', resourceIds: [resource], serviceId: service, startTime: '${start}' }] } })`,
  );
  await page.clock.fastForward(31_000);
  await expect(page.getByText("Hold expired")).toBeVisible();
  await expect(slot).toBeEnabled();
  await expect(page.getByRole("button", { name: "Confirm booking" })).toBeHidden();
});

test("install and import commands can be copied and documentation is searchable", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  const picker = page.getByLabel("Install or import");
  const download = "@akariworks/reserve@" + version;
  await expect(page.locator("engine-install code")).toHaveText(`npm i ${download}`);
  await picker.selectOption({ label: "pnpm" });
  await page.getByLabel("Copy install command").click();
  await expect(page.getByText("Copied!")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`pnpm add ${download}`);
  await picker.selectOption({ label: "Client" });
  await expect(page.getByText("Copied!")).toBeHidden();
  await page.getByLabel("Copy import").click();
  await expect(page.getByText("Copied!")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("@akariworks/reserve-sdk");
  await picker.selectOption({ label: "Policies (2.0)" });
  await expect(page.locator("engine-install code")).toHaveText("import { bookingWindow } from '@akariworks/reserve/extensions'");
  await page.locator("starlight-theme-select select").selectOption("light");
  await page.getByRole("link", { name: "Quick start" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.locator("h1")).toHaveText("Getting started");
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
  await page.setViewportSize({ width: 320, height: 640 });
  await page.getByRole("button", { name: "Hold slot" }).click();
  await expect(page.getByRole("button", { name: "Copy hold request" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.getByRole("button", { name: "Navigation menu" }).click();
  await page.locator("#navigation").getByRole("link", { name: "REST API" }).click();
  await expect(page.locator("h1")).toHaveText("REST API");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test("the changelog links to a checked release and the launch checklist", async ({ page, request }) => {
  await page.goto("/");
  await page.getByRole("link", { name: `What’s new in v${engineVersion}` }).click();
  await expect(page.locator("h1")).toHaveText("Changelog");
  const archive = "/releases/reservation-engine-5.0.0-rc.1.tgz";
  const file = await request.get(archive);
  expect(file.ok()).toBe(true);
  const digest = createHash("sha256").update(await file.body()).digest("hex");
  const checksum = await request.get(`${archive}.sha256`);
  expect((await checksum.text()).trim()).toBe(`${digest}  ${archive.split("/").pop()}`);
  await page.getByRole("link", { name: "Review the production checklist" }).click();
  await expect(page).toHaveURL(/production\/$/);
});

test("guides link to metrics and preserve the roadmap bookmark", async ({ page }) => {
  await page.goto("/guides/");
  await page.locator("main").getByRole("link", { name: "Metrics", exact: true }).click();
  await expect(page.locator("h1")).toHaveText(`Metrics and queue health`);
  await expect(page.locator("main")).toContainText("inspectOutbox");
  await page.goto("/roadmap/");
  await expect(page).toHaveURL(/getting-started\/#before-going-live$/);
});

test("the workshop, cleanup and shared calendar examples enforce capacity", async ({ page }) => {
  await page.goto("/#capacity");
  const demo = page.locator("reserve-scenario:visible");
  const result = demo.getByRole("status");
  await demo.getByLabel("5 guests").check();
  await expect(result).toContainText("Group fits");
  await demo.getByLabel("6 guests").check();
  await expect(result).toContainText("One seat short");
  await page.locator('a[href="#buffers"]').click();
  await demo.getByLabel("30 min").check();
  await expect(result).toContainText("Next start at 10:30");
  await demo.getByLabel("0 min", { exact: true }).check();
  await expect(result).toContainText("Next start at 10:00");
  await page.locator('a[href="#resources"]').click();
  await demo.getByLabel("10:00").check();
  await expect(result).toContainText("Room A is busy");
  await demo.getByLabel("11:00").check();
  await expect(result).toContainText("Coach is busy");
  await demo.getByLabel("11:30").check();
  await expect(result).toContainText("Both available");
  await page.goBack();
  await expect(result).toContainText("Next start at 10:00");
});

test("notice includes the cutoff and repeated wall times have distinct instants", async ({ page }) => {
  await page.goto("/#notice");
  const demo = page.locator("reserve-scenario:visible");
  const result = demo.getByRole("status");
  await demo.getByLabel("2 hours").check();
  await expect(result).toContainText("2 available");
  await demo.getByLabel("4 hours").check();
  await expect(result).toContainText("No available slots");
  await page.locator('a[href="#zones"]').click();
  await expect(result).toContainText("00:15 UTC");
  await expect(demo.locator(".visual")).toContainText("02:15 GMT+2");
  await demo.getByLabel("Second 02:15").check();
  await expect(result).toContainText("01:15 UTC");
  await expect(demo.locator(".visual")).toContainText("02:15 GMT+1");
});

test("example links work on small screens and the calendar folds", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("/");
  await page.locator("#toggle").click();
  await expect(page.locator("#stack")).toHaveAttribute("aria-pressed", "false");
  await page.locator("#stack").click();
  await expect(page.locator("#stack")).toHaveAttribute("aria-pressed", "true");
  for (const id of ["capacity", "buffers", "notice", "resources", "zones", "demo"]) {
    await page.locator(`.directory a[href="#${id}"]`).click();
    await expect(page.locator("#panel-" + id)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  }
});

test("the collapsed tile covers only day 14", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.locator("#toggle").click();
  for (const width of [1440,390]) {
    await page.setViewportSize({width,height:900});
    const cell = await page.locator('[data-day="14"]').boundingBox();
    const tile = await page.locator('#stack .face').boundingBox();
    for (const key of ["x","y","width","height"] as const) {
      expect(Math.abs(cell![key] - tile![key])).toBeLessThan(0.1);
    }
    await expect(page.locator('#stack .edge').first()).toHaveCSS("transform", "matrix(1, 0, 0, 0, 0, 0)");
  }
});

test("stable install and release notes match the engine", async ({page}) => {
  await page.goto("/");
  await expect(page.locator(".brand .version")).toContainText(version);
  await page.getByRole("link", { name: /Install Reserve from npm/ }).click();
  await expect(page.locator("main #install-from-npm")).toBeVisible();
  await expect(page.locator("main")).toContainText("@akariworks/reserve@" + version);
  await page.goto("/payload/");
  const compatibility = page.locator("main table tbody tr");
  const peers = payloadAdapter.peerDependencies.payload.split(" || ");
  await expect(compatibility).toHaveCount(peers.length);
  for (const peer of peers) {
    const row = compatibility.filter({ hasText: "payload@" + peer });
    await expect(row.getByRole("cell")).toHaveText([
      "payload@" + peer, "@payloadcms/db-postgres@" + peer, "@payloadcms/db-sqlite@" + peer,
    ]);
  }
  await expect(page.locator("nav.sidebar")).not.toContainText("Payload 3 plugin");
  await page.goto("/changelog/");
  await expect(page.locator("main")).toContainText("Standalone engine " + engineVersion);
  await expect(page.locator("main")).not.toContainText("Payload 3 plugin");
});

test("the stable guide links series operations and both storage adapters", async ({ page }) => {
  await page.goto("/guides/");
  await expect(page.getByRole("main").getByRole("link", { name: "upgrade notes" }))
    .toHaveAttribute("href", "/engine-migrations/#moving-to-" + version.replaceAll(".", ""));
  await expect(page.getByRole("main").getByRole("link", { name: version + " upgrade guide" }))
    .toHaveAttribute("href", "/engine-migrations/#moving-to-" + version.replaceAll(".", ""));
  await page.locator("main table").getByRole("link", { name: "Waitlists" }).click();
  await expect(page.locator("h1")).toHaveText("Waitlists");
  await expect(page.locator("main")).toContainText("@akariworks/reserve-waitlist@" + version);
  await expect(page.locator("main")).toContainText("worker.drain");
  await page.goto("/guides/");
  await page.locator("main table").getByRole("link", { name: "Recurring bookings" }).click();
  await expect(page.locator("h1")).toHaveText("Recurring bookings");
  await expect(page.locator("main")).toContainText("Stable · " + version);
  await expect(page.locator("main")).toContainText("installSeries(pool)");
  await expect(page.locator("main")).toContainText("reservationSeriesPlugin");
  await expect(page.locator("main tbody tr")).toHaveCount(8);
  await page.locator("main").getByRole("link", { name: "booking operations" }).click();
  await page.locator("main").getByRole("link", { name: version + " series API" }).click();
  await expect(page).toHaveURL(/\/recurrence\/#edit-a-series$/);
});
