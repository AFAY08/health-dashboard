// Writes the coach's notes into an Obsidian vault folder.
// Usage: node scripts/coach/sync-vault.mjs <vault dir> [base url]
// Auth: set COACH_API_TOKEN (the ANALYSIS_API_TOKEN value). In the cloud environment the
// proxy adds it automatically, so the variable can be left unset there; run with
// NODE_USE_ENV_PROXY=1 so Node uses the environment's HTTPS proxy.
// Only files under the folders the API lists in `roots` (Coach/, Project/) are written;
// nothing is deleted; unchanged files are skipped. Windows users: use coach-sync.ps1 instead
// (Settings > Obsidian in the dashboard), which needs no Node.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

const vault = process.argv[2];
const base = process.argv[3] ?? "https://your-app.vercel.app";
if (!vault) { console.error("usage: node scripts/coach/sync-vault.mjs <vault dir> [base url]"); process.exit(2); }

const headers = process.env.COACH_API_TOKEN ? { authorization: `Bearer ${process.env.COACH_API_TOKEN}` } : {};
const res = await fetch(`${base}/api/analysis/vault`, { headers });
if (!res.ok) { console.error(`vault export failed: ${res.status} ${(await res.text()).slice(0, 300)}`); process.exit(1); }
const { roots = [], root, files } = await res.json();
const rootDirs = (roots.length ? roots : [root]).map((r) => resolve(vault, r));
let written = 0, same = 0;
for (const [path, content] of Object.entries(files)) {
  const target = resolve(vault, path);
  if (!rootDirs.some((d) => target.startsWith(d + sep))) { console.error(`skipping unsafe path: ${path}`); continue; }
  if (existsSync(target) && readFileSync(target, "utf8") === content) { same++; continue; }
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
  written++;
}
console.log(`coach vault: ${written} written, ${same} unchanged, in ${(roots.length ? roots : [root]).map((r) => join(vault, r)).join(", ")}`);
