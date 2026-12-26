// Guards for rows 21-25 of vault/20-Guides/Mistakes to Avoid.md.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(p, "utf8");
/** The source of one exported function, up to the next top-level declaration or doc comment. */
const fn = (src: string, name: string) => {
  const at = src.search(new RegExp(`export (async )?function ${name}\\b|export const ${name}\\b`));
  expect(at, `${name} not found`).toBeGreaterThanOrEqual(0);
  const rest = src.slice(at + 1);
  const end = rest.search(/\n(export |async function |function |const |\/\*\*)/);
  return end < 0 ? rest : rest.slice(0, end);
};
const HEAVY = /\b(coachContext|buildCoach|loadCoachRaw|coachRawCached|coachFor)\b/;

describe("mistakes to avoid: guards", () => {
  it("row 21: sw.js, the feed and the installable files skip the sign-in redirect", () => {
    const m = /matcher:\s*\[\s*"([^"]+)"/.exec(read("src/proxy.ts"))![1];
    for (const p of ["sw.js", "manifest.webmanifest", "api/calendar/", "api/ingest/scheduled", "api/analysis/"]) expect(m).toContain(p);
  });
  it("row 23: the preview starts from a clean .next (a stale one served old CSS)", () => {
    const s = read("scripts/preview/start.sh");
    expect(s.indexOf("rm -rf .next")).toBeGreaterThanOrEqual(0);
    expect(s.indexOf("rm -rf .next")).toBeLessThan(s.indexOf("next dev"));
  });
  it("row 24: the shared layout and the badge never build the coach", () => {
    expect(read("src/app/(app)/layout.tsx")).not.toMatch(HEAVY);
    expect(fn(read("src/lib/queries/coach.ts"), "checkinCount")).not.toMatch(HEAVY);
  });
  it("row 25: the workout page never reads the coach context; set saves never rebuild it", () => {
    expect(read("src/app/(app)/log/workout/page.tsx")).not.toMatch(HEAVY);
    const q = read("src/lib/queries/workout.ts");
    expect(q).not.toMatch(/\bcoachContext\b/);
    expect(fn(q, "loadWorkoutSession")).not.toMatch(HEAVY);
    // The only coach build on the logger (the live Try fallback) bails on a server-action re-render.
    const live = q.slice(q.indexOf("async function withLiveTries"));
    expect(live.indexOf('has("next-action")')).toBeGreaterThan(0);
    expect(live.indexOf('has("next-action")')).toBeLessThan(live.indexOf("buildCoach("));
  });
});
