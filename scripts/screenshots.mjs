/**
 * Captures the README screenshots from a running app (docs/screenshots/*.png).
 *
 *   npm run dev            # frontend, plus `cd backend && npm run dev`
 *   npm run screenshots    # APP_URL=http://localhost:5173 by default
 *
 * Uses your installed Chrome (CHROME_PATH to override). The demo must have a recording in
 * backend/demo so the report replays the same way every time.
 */
import puppeteer from "puppeteer-core";
import { mkdirSync } from "node:fs";

const URL = process.env.APP_URL ?? "http://localhost:5173/";
const OUT = new globalThis.URL("../docs/screenshots/", import.meta.url).pathname;
const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
mkdirSync(OUT, { recursive: true });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ready = (page) =>
  page.waitForFunction(() => document.querySelector("h1.headline") && !document.querySelector("[aria-busy=true]") && document.querySelectorAll(".chip").length > 0, {
    timeout: 60000,
  });

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--hide-scrollbars"] });
try {
  // Desktop: steps mid-replay, the finished dashboard, the full report, a chat answer, the rail.
  let ctx = await browser.createBrowserContext();
  let page = await ctx.newPage();
  await page.setViewport({ width: 1440, height: 960, deviceScaleFactor: 2 });
  await page.goto(URL);
  await page.waitForFunction(() => document.querySelectorAll(".step").length >= 3, { timeout: 30000 });
  await wait(400);
  await page.screenshot({ path: `${OUT}agent-steps.png` });
  await ready(page);
  await wait(1500); // charts animate in
  await page.screenshot({ path: `${OUT}dashboard.png` });
  await page.screenshot({ path: `${OUT}report-full.png`, fullPage: true });

  await page.setViewport({ width: 1440, height: 1240, deviceScaleFactor: 2 });
  await page.click(".chip");
  await page.waitForFunction(() => [...document.querySelectorAll(".source")].some((e) => e.textContent === "Recorded answer"), { timeout: 30000 });
  await wait(800);
  await page.$eval(".msg--user", (el) => el.scrollIntoView({ block: "start" }));
  await (await page.$("aside.assistant")).screenshot({ path: `${OUT}chat.png` });
  await (await page.$(".rail")).screenshot({ path: `${OUT}data-quality.png` });
  await ctx.close();

  // Phone width.
  ctx = await browser.createBrowserContext();
  page = await ctx.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.goto(URL);
  await ready(page);
  await wait(1200);
  await page.screenshot({ path: `${OUT}mobile.png` });
  await ctx.close();
  console.log(`Saved screenshots to ${OUT}`);
} finally {
  // browser.close() can hang on macOS after many contexts; don't let it block the script.
  await Promise.race([browser.close(), wait(3000)]);
  process.exit(0);
}
