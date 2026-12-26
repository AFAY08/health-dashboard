// Screenshots every dashboard page against the mock Supabase (synthetic data).
// Usage: node scripts/preview/screenshots.mjs <outDir> [baseUrl]
import { createRequire } from "node:module";
import { authCookie as cookie } from "./session.mjs";
const { chromium, devices } = createRequire(import.meta.url)("playwright");

const out = process.argv[2] ?? "preview-shots";
const base = process.argv[3] ?? "http://localhost:3200";
const routes = process.env.ROUTES ? process.env.ROUTES.split(",") : ["/", "/analysis", "/analysis?lift=Bench", "/analysis/health", "/log/workout", "/settings", "/settings/profile", "/settings/training/program", "/settings/training/exercises", "/settings/training", "/settings/obsidian", "/settings/system", "/login"];

const browser = await chromium.launch();
for (const [label, opts] of [["desktop", { viewport: { width: 1440, height: 900 } }], ["phone", { ...devices["iPhone 13"] }]]) {
  const ctx = await browser.newContext({ ...opts, colorScheme: "dark" });
  await ctx.addCookies([cookie]);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  for (const r of routes) {
    if (r === "/login") await ctx.clearCookies();
    const resp = await page.goto(base + r, { waitUntil: "networkidle" });
    await page.waitForTimeout(400);
    const name = `${label}${r === "/" ? "-home" : r.replaceAll("/", "-")}.png`;
    await page.screenshot({ path: `${out}/${name}`, fullPage: true });
    console.log(label, r, resp?.status(), page.url().replace(base, ""));
  }
  if (errors.length) console.log("page errors:", errors);
  await ctx.close();
}
await browser.close();
