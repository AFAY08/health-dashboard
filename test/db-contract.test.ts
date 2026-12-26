/**
 * The app <-> database contract, checked statically so a model can't break the app by guessing:
 * - every `.from("x")` / `.rpc("f")` in src/ exists in the migrations;
 * - every one of them is listed in scripts/db/owner-access.test.sql (owner-readable or admin-only),
 *   which the SQL suite then proves as the signed-in owner role. A new table or function must be added there.
 * Why: the dashboard runs as the owner (RLS, not the admin key); a table or function the owner can't reach
 * fails silently or crashes a page, and the preview mock never shows it.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const walk = (dir: string, ext: RegExp): string[] => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? walk(p, ext) : ext.test(p) ? [p] : [];
});
const names = (re: RegExp) => {
  const out = new Set<string>();
  for (const f of walk("src", /\.(ts|tsx)$/)) for (const m of readFileSync(f, "utf8").matchAll(re)) out.add(m[1]);
  return out;
};
const migrations = walk("supabase/migrations", /\.sql$/).map((f) => readFileSync(f, "utf8")).join("\n");
const contract = readFileSync("scripts/db/owner-access.test.sql", "utf8");
const list = (marker: string) => {
  const m = new RegExp(`-- @${marker}\\s*\\n\\s*\\w+ text\\[\\] := array\\[([^\\]]*)\\]`).exec(contract);
  if (!m) throw new Error(`marker @${marker} not found in scripts/db/owner-access.test.sql`);
  return new Set([...m[1].matchAll(/'([a-z_0-9]+)'/g)].map((x) => x[1]));
};

const tables = names(/\.from\("([a-z_0-9]+)"\)/g);
const rpcs = names(/\.rpc\("([a-z_0-9]+)"/g);

describe("database contract", () => {
  it("every table or view the code reads exists in a migration", () => {
    const missing = [...tables].filter((t) => !new RegExp(`create\\s+(or replace\\s+)?(table|view|materialized view)\\s+(if not exists\\s+)?(public\\.)?${t}\\b`, "i").test(migrations));
    expect(missing).toEqual([]);
  });
  it("every function the code calls exists in a migration", () => {
    const missing = [...rpcs].filter((f) => !new RegExp(`create\\s+(or replace\\s+)?function\\s+(public\\.)?${f}\\s*\\(`, "i").test(migrations));
    expect(missing).toEqual([]);
  });
  it("every table is in the owner-access contract (add it to scripts/db/owner-access.test.sql)", () => {
    const known = new Set([...list("ownerTables"), ...list("adminOnlyTables")]);
    expect([...tables].filter((t) => !known.has(t))).toEqual([]);
  });
  it("every function is in the owner-access contract (add it to scripts/db/owner-access.test.sql)", () => {
    const known = new Set([...list("ownerRpcs"), ...list("adminOnlyRpcs")]);
    expect([...rpcs].filter((f) => !known.has(f))).toEqual([]);
  });
  it("the contract doesn't list things the code no longer uses", () => {
    const stale = [...list("ownerTables"), ...list("adminOnlyTables")].filter((t) => !tables.has(t))
      .concat([...list("ownerRpcs"), ...list("adminOnlyRpcs")].filter((f) => !rpcs.has(f)));
    expect(stale).toEqual([]);
  });
});
