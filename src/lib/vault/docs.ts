import "server-only";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

/** Folder in the desktop vault that holds the project docs (the repo's vault/ folder). */
export const DOCS_ROOT = "Project";

/** The repo's vault/ docs as { "Project/…md": markdown }. Bundled via outputFileTracingIncludes. */
export function loadProjectDocs(dir = join(process.cwd(), "vault")): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    let names: string[];
    try { names = readdirSync(d); } catch { return; }
    for (const n of names) {
      if (n.startsWith(".")) continue;
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (n.endsWith(".md")) out[`${DOCS_ROOT}/${relative(dir, p).split(sep).join("/")}`] = readFileSync(p, "utf8");
    }
  };
  walk(dir);
  return out;
}
