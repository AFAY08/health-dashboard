import { describe, expect, it, vi } from "vitest";
import { failOnError, pageAll } from "@/lib/coach/load";

describe("pageAll: PostgREST's 1,000-row cap must not truncate the coach's input", () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ i }));
  it("reads every page until a short one", async () => {
    const all = rows(2005), asked: [number, number][] = [];
    const r = await pageAll<{ i: number }>(async (a, b) => { asked.push([a, b]); return { data: all.slice(a, b + 1), error: null }; });
    expect(r.error).toBeNull();
    expect(r.data).toHaveLength(2005);
    expect(r.data![2004]).toEqual({ i: 2004 });
    expect(asked).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
  });
  it("one request when everything fits", async () => {
    let n = 0;
    const r = await pageAll<{ i: number }>(async () => { n++; return { data: rows(3), error: null }; });
    expect(r.data).toHaveLength(3);
    expect(n).toBe(1);
  });
  it("an error on any page is returned, not swallowed", async () => {
    let n = 0;
    const r = await pageAll<{ i: number }>(async () => (++n === 2 ? { data: null, error: { message: "boom" } } : { data: rows(1000), error: null }));
    expect(r).toEqual({ data: null, error: { message: "boom" } });
  });
});

describe("failOnError", () => {
  it("names the failed query", () => {
    expect(() => failOnError({ sets: { error: null }, nights: { error: { message: "down" } } })).toThrow("coach input: nights: down");
  });
  it("passes when nothing failed", () => {
    expect(() => failOnError({ sets: { error: null } })).not.toThrow();
  });
});

describe("loadCoachRaw: strict for the analysis API, lenient for the dashboard", () => {
  // The signed-in dashboard user can't read app_config (permission denied); that must never take the page down.
  const fakeDb = (denied: string) => {
    const query = (table: string) => {
      const res = table === denied ? { data: null, error: { message: `permission denied for table ${table}` } } : { data: [] as unknown[], error: null };
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "gt", "gte", "lt", "lte", "in", "is", "not", "or", "order", "limit", "range"]) q[m] = () => q;
      q.maybeSingle = async () => ({ ...res, data: table === denied ? null : null });
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve(res).then(ok);
      return q;
    };
    return { from: (t: string) => query(t), rpc: async () => ({ data: null, error: null }) } as never;
  };
  it("the dashboard (default) renders with what it can read, and logs the failure", async () => {
    const { loadCoachRaw } = await import("@/lib/coach/load");
    const { buildCoach } = await import("@/lib/coach");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const raw = await loadCoachRaw(fakeDb("app_config"), "2026-11-28");
      expect(() => buildCoach(raw)).not.toThrow();
      expect(raw.dayOne).toBeUndefined();                              // falls back to the configured day one
      expect(log).toHaveBeenCalledWith("coach input: cfg: permission denied for table app_config");
    } finally { log.mockRestore(); }
  });
  it("the analysis API (strict) refuses to coach on a failed read", async () => {
    const { loadCoachRaw } = await import("@/lib/coach/load");
    await expect(loadCoachRaw(fakeDb("app_config"), "2026-11-28", { strict: true })).rejects.toThrow("coach input: cfg: permission denied for table app_config");
  });
});

describe("active data flags are always paged", () => {
  // Active flags never expire on their own (a one-time reorder adds one per lift), so a plain read would
  // silently stop at 1,000 and v7, the coach and the day page would treat flagged data as clean.
  it("every read of uncleared data_flags goes through pageAll with a range", async () => {
    const { readFileSync, readdirSync, statSync } = await import("node:fs");
    const { join } = await import("node:path");
    const files: string[] = [];
    const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(p)) files.push(p); } };
    walk("src");
    const bad: string[] = [];
    for (const f of files) {
      readFileSync(f, "utf8").split("\n").forEach((line, i) => {
        if (line.includes('from("data_flags").select(') && line.includes('.is("cleared_at", null)') && !(line.includes("pageAll") && line.includes(".range("))) bad.push(`${f}:${i + 1}`);
      });
    }
    expect(bad).toEqual([]);
  });
});

describe("the coach's counted series: pages go out together, every row once", () => {
  it("2,626 rows come back whole, in one batch of requests", async () => {
    const { fakeDb } = await import("./helpers/fake-db");
    const { loadCoachRaw } = await import("@/lib/coach/load");
    const { addDays } = await import("@/lib/time");
    const through = "2026-12-10", names = Array.from({ length: 38 }, (_, i) => `m${String(i).padStart(2, "0")}`);
    const rows = [];
    for (let d = 0; d < 69; d++) for (const m of names) rows.push({ day: addDays(through, -d), metric: m, value: d });
    rows.push(...rows.slice(0, 4).map((r) => ({ ...r, metric: `${r.metric}x` })));
    const raw = await loadCoachRaw(fakeDb({ metrics_counted: rows }), through);
    const got = Object.values(raw.metrics as Record<string, unknown[]>).reduce((n, xs) => n + xs.length, 0);
    expect(rows.length).toBe(2626);
    expect(got).toBe(2626);
  });
});

describe("a night with no total is missing, not 0 hours", () => {
  it("loadCoachRaw drops a night whose total_sleep_hr is null", async () => {
    const { fakeDb } = await import("./helpers/fake-db");
    const { loadCoachRaw } = await import("@/lib/coach/load");
    const raw = await loadCoachRaw(fakeDb({ sleep_sessions: [
      { day: "2026-12-09", total_sleep_hr: null, sleep_start: null },
      { day: "2026-12-10", total_sleep_hr: 7.5, sleep_start: "2026-12-10T04:00:00Z" },
    ] }), "2026-12-10");
    expect((raw.nights as { day: string; total_sleep_hr: number }[]).map((n) => [n.day, n.total_sleep_hr])).toEqual([["2026-12-10", 7.5]]);
  });
});
