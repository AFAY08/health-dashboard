/**
 * Earn its place (the owner, 2026-12-13, ADR-094): budgets that only move down. An improvement cuts or merges
 * before it adds; these fail the moment something is added on top instead.
 * - The coach's instructions: read in full every morning a run is ready, so every byte is paid daily.
 * - Dead code: an export no shipping code uses (tests alone don't count) is a feature nobody gets, or one that
 *   got disconnected. Use it, or delete it with its tests.
 * Raising a budget needs the owner's reason in the commit message and the ADR; never raise one to get green.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** analysis/INSTRUCTIONS.md, bytes. 30,882 on 2026-12-13 (ADR-096). */
const INSTRUCTIONS_MAX = 31_000;

describe("budgets (cut before you add)", () => {
  it(`the coach's instructions stay under ${INSTRUCTIONS_MAX} bytes`, () => {
    const n = readFileSync("analysis/INSTRUCTIONS.md").length;
    expect(n, `analysis/INSTRUCTIONS.md is ${n} bytes, over ${INSTRUCTIONS_MAX}: cut or merge a rule before adding one`).toBeLessThanOrEqual(INSTRUCTIONS_MAX);
  });
});

const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? walk(p) : /\.(tsx?|mjs|js)$/.test(f) ? [p] : [];
});
/** Files Next.js or the platform calls by name: their exports are used without an import. */
const FRAMEWORK = /\/(page|layout|route|loading|error|not-found|global-error|template|default|manifest|icon|apple-icon|opengraph-image|robots|sitemap)\.tsx?$|^src\/(proxy|instrumentation)\.ts$/;

describe("no dead code", () => {
  it("every exported function and constant in src/ is used by shipping code (src/, scripts/ or next.config), not only by tests", () => {
    const shipping = [...walk("src"), ...walk("scripts"), "next.config.ts"];
    const words = new Map(shipping.map((f) => [f, new Set(readFileSync(f, "utf8").split(/[^\w$]+/))]));
    const dead: string[] = [];
    for (const f of walk("src")) {
      if (FRAMEWORK.test(f)) continue;
      const src = readFileSync(f, "utf8");
      for (const m of src.matchAll(/^export (?:async )?(?:function|const|let|class) (\w+)/gm)) {
        const name = m[1];
        const usedHere = src.split(/[^\w$]+/).filter((w) => w === name).length > 1;
        const usedElsewhere = [...words].some(([g, w]) => g !== f && w.has(name));
        if (!usedHere && !usedElsewhere) dead.push(`${f}: ${name}`);
      }
    }
    expect(dead, "exports no shipping code uses: use them or delete them with their tests").toEqual([]);
  });
});
