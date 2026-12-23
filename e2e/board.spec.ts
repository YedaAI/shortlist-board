// End to end at 360 px on the production build with the production CSP.
// Checks: no CSP violation, no console error, no horizontal page scroll, and the
// core journeys (create, filter, compare, map pin, share, vote) in a real browser.
import { expect, test, type Page } from "@playwright/test";

/** Set when the suite runs against a deployed site (playwright.config.ts). */
const LIVE = Boolean(process.env.E2E_BASE_URL);

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

async function guard(page: Page) {
  const problems: string[] = [];
  const tileReferers: (string | null)[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(`console: ${m.text()}`);
  });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => {
      (window as unknown as { __csp: string[] }).__csp ??= [];
      (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`);
    });
  });
  // Map tiles: a local 1×1 PNG, so the test does not load the public tile server.
  // The OSM tile policy needs a Referer from web pages, so record what the browser sends.
  await page.route("https://tile.openstreetmap.org/**", async (r) => {
    tileReferers.push(await r.request().headerValue("referer"));
    await r.fulfill({ status: 200, contentType: "image/png", body: PNG });
  });
  const check = async () => {
    const csp = await page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? []);
    expect(csp, "CSP violations").toEqual([]);
    expect(problems, "console errors").toEqual([]);
    const { sw, cw } = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
    expect(sw, "no horizontal page scroll at 360 px").toBeLessThanOrEqual(cw);
  };
  return Object.assign(check, { tileReferers });
}

test("table paste → board: filter, compare, no AI needed", async ({ page }) => {
  const check = await guard(page);
  await page.goto("/");
  // A table paste never calls the model, so this journey also runs on the live demo.
  if (!LIVE) await expect(page.getByText("The demo AI is off.")).toBeVisible();
  await check();
  await page.getByLabel("Board name").fill("Flats");
  await page.getByLabel("Options (up to 30)").fill("Name,Price,Beds,Pets,Available\nCasa Azul,$120,2,yes,2026-12-12\nLoft Verde,$95,1,no,2026-12-01\nQuinta Sol,$210,4,yes,2027-01-05");
  await page.getByRole("button", { name: "2. Build my board" }).click();
  await expect(page.getByText("You can edit")).toBeVisible();
  await expect(page.getByRole("row")).toHaveCount(4);
  await check();

  await page.getByRole("button", { name: "Add filter" }).click();
  const form = page.getByRole("form", { name: "Filter" });
  await form.getByLabel("Attribute").selectOption({ label: "Price" });
  await form.getByLabel("Condition").selectOption({ label: "<" });
  await form.getByLabel("Value").fill("150");
  await form.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByRole("button", { name: "Edit filter: Price < 150" })).toBeVisible();
  await expect(page.getByRole("row")).toHaveCount(3);

  await page.getByLabel("Select Casa Azul").check();
  await page.getByLabel("Select Loft Verde").check();
  await page.getByRole("button", { name: "Compare selected (2)" }).click();
  await expect(page.getByRole("heading", { name: "Compare 2 options" })).toBeVisible();
  await expect(page.getByText("Best").first()).toBeVisible();
  await check();

  // The filter was saved with the board: a reload keeps it.
  await page.reload();
  await expect(page.getByRole("button", { name: "Edit filter: Price < 150" })).toBeVisible();
  await check();
});

test("manual entry → map pin → share → a viewer votes", async ({ page, browser }) => {
  if (LIVE) {
    const response = await page.request.get("/api/config");
    expect(response.ok()).toBe(true);
    const { demoAi } = await response.json();
    test.skip(demoAi, "the manual fallback requires the demo AI to be off and must avoid a paid call");
  }
  const check = await guard(page);
  await page.goto("/");
  await page.getByLabel("Options (up to 30)").fill("Casa Azul — $120 a night, 2 bedrooms.\n\nLoft Verde — $95 a night, near the beach.");
  await page.getByRole("button", { name: "2. Build my board" }).click();
  await expect(page.getByRole("alert")).toContainText("No AI is available");
  await page.getByRole("button", { name: "Save and fill in by hand" }).click();
  await expect(page.getByText("You can edit")).toBeVisible();

  await page.getByRole("button", { name: "Edit Address of Casa Azul — $120 a night, 2 bedrooms." }).click();
  await page.getByLabel("New value for Address").fill("5 Rua Nova, Lisboa");
  await page.getByLabel("New value for Address").press("Enter");
  await expect(page.getByText("Saved.")).toBeVisible();

  await page.getByRole("button", { name: "Place pin" }).first().click();
  await expect(page.getByText("Click the map to place the pin.")).toBeVisible();
  await page.getByTestId("map").click({ position: { x: 150, y: 150 } });
  await expect(page.getByText("(pin placed by hand)")).toBeVisible();
  await expect(page.locator(".leaflet-marker-icon")).toHaveCount(1);
  // The page keeps Referrer-Policy: no-referrer, but tile requests send the origin only.
  expect(check.tileReferers.length, "tile requests").toBeGreaterThan(0);
  expect(new Set(check.tileReferers), "tile Referer is the app origin").toEqual(new Set([new URL("/", page.url()).href]));
  await expect(page.locator(".leaflet-control-attribution a")).toHaveAttribute("href", "https://www.openstreetmap.org/copyright");
  await check();

  const shareUrl = await page.getByLabel("Group link (view and vote)").inputValue();
  expect(shareUrl).toMatch(/\/b#[A-Za-z0-9_-]{22}$/);
  await check();

  const viewerCtx = await browser.newContext({ viewport: { width: 360, height: 740 } });
  const viewer = await viewerCtx.newPage();
  const viewerCheck = await guard(viewer);
  await viewer.goto(shareUrl);
  await expect(viewer.getByText("View and vote")).toBeVisible();
  await expect(viewer.getByRole("heading", { name: "Share and vote" })).toHaveCount(0);
  await viewer.getByLabel("Your name for votes").fill("Bo");
  await viewer.getByRole("button", { name: "Save name" }).click();
  await viewer.getByRole("button", { name: /^Vote for Casa Azul/ }).click();
  await expect(viewer.getByRole("button", { name: /^Vote for Casa Azul/ })).toHaveAttribute("aria-pressed", "true");
  await expect(viewer.getByRole("button", { name: /^Vote for Casa Azul/ })).toContainText("1");
  await viewerCheck();
  await viewerCtx.close();
});

test("privacy note and terms open from the footer under the production CSP", async ({ page }) => {
  const check = await guard(page);
  await page.goto("/");
  await page.getByRole("contentinfo").getByRole("link", { name: "Privacy" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Privacy note" })).toBeVisible();
  // The heading can render before the stylesheet arrives. A blocked stylesheet leaves the default font.
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).fontFamily)).toContain("system-ui");
  await check();
  await page.getByRole("link", { name: "Demo terms" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Demo terms" })).toBeVisible();
  await check();
});
