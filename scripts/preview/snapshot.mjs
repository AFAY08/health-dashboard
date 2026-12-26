// Behavior snapshot: visible text of every page against the mock Supabase.
// Run before and after a refactor and diff the two files; any difference is a behavior change.
// Usage: node scripts/preview/snapshot.mjs <out.json> [baseUrl]
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { authCookie } from "./session.mjs";
const { chromium } = createRequire(import.meta.url)("playwright");

const out = process.argv[2] ?? "snapshot.json";
const base = process.argv[3] ?? "http://localhost:3200";
const TZ = "America/New_York";
const today = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const addDays = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

const routes = [
  // Three sections (ADR-098): Home, Analytics (Lifts, Health), Settings; the old addresses redirect into them.
  "/", "/analysis", "/analysis?lift=Bench", "/analysis/health", "/analysis/health?days=90", "/analysis/health?days=365",
  `/day/${addDays(today, -1)}`, `/day/${addDays(today, -5)}`, `/day/${today}`, "/day/not-a-date",
  "/coach", "/analysis/sleep", "/log", "/settings", "/settings/profile", "/settings/obsidian", "/settings/system",
  // Workout logger (stateful in the preview: fixtures-workout.mjs).
  "/log/workout", "/log/workout?list=1", "/settings/training/program", "/settings/training",
  // Exercise notes (migration 20261128000003).
  "/settings/training/exercises", "/settings/training/exercises?exercise=Bench",
];

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
await ctx.addCookies([authCookie]);
const page = await ctx.newPage();
const result = {};
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
for (const r of routes) {
  const resp = await page.goto(base + r, { waitUntil: "networkidle" });
  await page.waitForTimeout(300);
  // Open every <details> so hidden tables are compared too.
  await page.evaluate(() => document.querySelectorAll("details").forEach((d) => { d.open = true; }));
  const text = await page.evaluate(() => (document.querySelector("main") ?? document.body).innerText);
  result[r] = { status: resp?.status(), url: page.url().replace(base, ""), text: text.replace(/[ \t]+/g, " ").trim() };
}
await ctx.clearCookies();
const resp = await page.goto(base + "/", { waitUntil: "networkidle" });
result["signed-out /"] = { status: resp?.status(), url: page.url().replace(base, "") };
result.pageErrors = errors;
writeFileSync(out, JSON.stringify(result, null, 1));
await browser.close();
console.log(`wrote ${Object.keys(result).length} entries to ${out}; page errors: ${errors.length}`);
