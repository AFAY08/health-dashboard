/**
 * Invariant 1: days are the owner's America/New_York calendar days. `timestamp.slice(0, 10)` is the UTC
 * day (wrong from 7-8 PM Eastern on), so it must never be used on a timestamp: use localDayOf()
 * (src/lib/time.ts). `toISOString().slice(0, 10)` is only right on a date built from a day string at noon UTC.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(p) ? [p] : [];
});
/** Files that do day arithmetic on noon-UTC dates built from a day string (safe by construction). */
const NOON_UTC_ARITHMETIC = new Set(["src/lib/time.ts", "src/lib/coach/plan.ts", "src/lib/coach/vault.ts", "src/lib/ingest/parse.ts"]);

describe("owner-timezone days", () => {
  it("never slices a timestamp to a day", () => {
    const bad: string[] = [];
    for (const f of walk("src")) {
      const src = readFileSync(f, "utf8");
      for (const m of src.matchAll(/[A-Za-z_.!]*_at(?:!|\?)?\.slice\(0,\s*10\)/g)) bad.push(`${f}: ${m[0]}`);
      if (!NOON_UTC_ARITHMETIC.has(f)) for (const m of src.matchAll(/toISOString\(\)\.slice\(0,\s*10\)/g)) bad.push(`${f}: ${m[0]} (use localToday()/localDayOf())`);
    }
    expect(bad).toEqual([]);
  });
});
