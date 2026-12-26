import { describe, expect, it, vi } from "vitest";
import { dayAlerts, MISSING_FILE_ALERT_HOUR } from "@/lib/queries/pipeline";

const base = { yesterday: "2026-11-28", hasFile: false, hasNote: false };
describe("dayAlerts", () => {
  it("says nothing while the morning sync window is still open", () => {
    expect(dayAlerts({ ...base, hour: 9 })).toEqual([]);
    expect(dayAlerts({ ...base, hour: MISSING_FILE_ALERT_HOUR - 1 })).toEqual([]);
  });
  it("after the last coach call, a missing file says the day was skipped", () => {
    const [a] = dayAlerts({ ...base, hour: MISSING_FILE_ALERT_HOUR });
    expect(a).toContain("2026-11-28");
    expect(a).toContain("skipped");
  });
  it("a file with no note is its own alert", () => {
    expect(dayAlerts({ ...base, hasFile: true, hour: 14 })[0]).toContain("hasn't written");
  });
  it("file and note both there: no alert", () => {
    expect(dayAlerts({ ...base, hasFile: true, hasNote: true, hour: 14 })).toEqual([]);
  });
});

// A fake client: `denied` tables answer "permission denied"; raw_files counts hold `files` rows.
const fakeDb = (denied: string[], files = 0) => {
  const query = (table: string) => {
    const bad = denied.includes(table);
    const rows = table === "raw_files" ? Array.from({ length: files }, (_, i) => ({ kind: "health", status: "ingested", i })) : [];
    let range: [number, number] | null = null;
    const res = () => bad ? { data: null, error: { message: `permission denied for table ${table}` }, count: null }
      : { data: range ? rows.slice(range[0], range[1] + 1) : rows.slice(0, 1000), error: null, count: 0 };
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "gt", "gte", "lt", "lte", "in", "is", "not", "or", "order", "limit"]) q[m] = () => q;
    q.range = (a: number, b: number) => { range = [a, b]; return q; };
    q.maybeSingle = async () => ({ ...res(), data: null });
    q.then = (ok: (v: unknown) => unknown) => Promise.resolve(res()).then(ok);
    return q;
  };
  return { from: (t: string) => query(t), rpc: async () => ({ data: null, error: null }) } as never;
};

describe("pipelineAlerts: a failed read is not a missing file", () => {
  it("a day_coverage read that fails says the check couldn't run, never 'nothing ingested'", async () => {
    const { pipelineAlerts } = await import("@/lib/queries/pipeline");
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const texts = (await pipelineAlerts(fakeDb(["day_coverage"]))).map((a) => a.text);
    expect(texts.some((t) => t.includes("No health data has been ingested"))).toBe(false);
    expect(texts.some((t) => t.includes("skipped"))).toBe(false);
    expect(texts.some((t) => t.includes("Couldn't check the data pipeline"))).toBe(true);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });
  it("reads that work still give the real alert", async () => {
    const { pipelineAlerts } = await import("@/lib/queries/pipeline");
    const texts = (await pipelineAlerts(fakeDb([]))).map((a) => a.text);
    expect(texts).toContain("No health data has been ingested yet.");
    expect(texts.some((t) => t.includes("Couldn't check"))).toBe(false);
  });
});

describe("pipelineOverview: file counts page past the 1,000-row cap", () => {
  it("counts every file, not the first 1,000", async () => {
    const { pipelineOverview } = await import("@/lib/queries/pipeline");
    const o = await pipelineOverview(fakeDb([], 2345));
    expect(o.count("health", "ingested")).toBe(2345);
    expect(o.ingested).toBe(2345);
  });
});

describe("failedReads", () => {
  it("logs and names each failed read, ignores the rest", async () => {
    const { failedReads } = await import("@/lib/queries/read");
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(failedReads("x", { a: { error: null }, b: { error: { message: "boom" } }, c: null })).toEqual(["b"]);
    expect(err).toHaveBeenCalledWith("x: b: boom");
    err.mockRestore();
  });
});
