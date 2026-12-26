import { describe, expect, it } from "vitest";
import type { Db } from "@/lib/db";
import { decideReady, hasCoachRun, LAST_CALL_HOUR, loadReadinessFresh } from "@/lib/analysis/ready";

const file = (modified_time: string, status = "ingested") => ({ name: "HealthAutoExport-2026-11-28.json", status, modified_time });

describe("decideReady (the hourly analysis gate)", () => {
  it("waits while yesterday's file isn't in", () => {
    const r = decideReady("2026-11-28", [], false, 9);
    expect(r.ready).toBe(false);
    expect(r.reason).toContain("Waiting");
  });
  it("runs once a complete file (written after its day ended, Eastern) is ingested", () => {
    // 9:11 AM ET on Nov 29
    const r = decideReady("2026-11-28", [file("2026-11-29T14:11:33Z")], false, 9);
    expect(r).toMatchObject({ ready: true, health_file: { complete: true } });
  });
  it("a partial file exported during the day itself doesn't count", () => {
    // 9:11 AM ET on Nov 28: half a day of Nov 28
    const r = decideReady("2026-11-28", [file("2026-11-28T14:11:33Z")], false, 10);
    expect(r).toMatchObject({ ready: false, health_file: { complete: false } });
    // 11:30 PM ET on Nov 28 is still Nov 28 in Eastern time, even though it's Nov 29 in UTC
    expect(decideReady("2026-11-28", [file("2026-11-29T04:30:00Z")], false, 10).ready).toBe(false);
  });
  it("the newest ingested version decides; failed or pending ones are ignored", () => {
    expect(decideReady("2026-11-28", [file("2026-11-28T14:00:00Z"), file("2026-11-29T14:00:00Z")], false, 9).ready).toBe(true);
    expect(decideReady("2026-11-28", [file("2026-11-29T14:00:00Z", "pending")], false, 9).ready).toBe(false);
  });
  it("never runs twice; the last call coaches without the file", () => {
    expect(decideReady("2026-11-28", [file("2026-11-29T14:11:33Z")], true, 9)).toMatchObject({ ready: false, already_coached: true });
    expect(decideReady("2026-11-28", [], false, LAST_CALL_HOUR)).toMatchObject({ ready: true });
    expect(decideReady("2026-11-28", [], false, LAST_CALL_HOUR).reason).toContain("missing");
  });
});

/** A db whose raw_files / analyses answers come from functions, so an "ingest" can change them. */
const fakeDb = (files: () => unknown[], analyses: () => unknown[]) => ({
  from: (table: string) => {
    const q: { select: () => typeof q; eq: () => typeof q; then: (r: (v: unknown) => unknown) => unknown } = {
      select: () => q, eq: () => q,
      then: (r) => r({ data: table === "raw_files" ? files() : analyses(), error: null }),
    };
    return q;
  },
}) as unknown as Db;

describe("loadReadinessFresh (ingest on demand, no wait for the tick)", () => {
  const now = new Date("2026-11-29T13:55:00Z"); // 8:55 AM ET on Nov 29 -> through = Nov 28
  const landed = { name: "HealthAutoExport-2026-11-28.json", status: "ingested", modified_time: "2026-11-29T13:50:00Z" };

  it("ingests when the file isn't in, then decides again", async () => {
    let stored: unknown[] = [];
    let ran = 0;
    const r = await loadReadinessFresh(fakeDb(() => stored, () => []), async () => { ran++; stored = [landed]; }, now);
    expect(ran).toBe(1);
    expect(r).toMatchObject({ ready: true, ingested_now: true, health_file: { complete: true } });
  });
  it("stays not-ready when the file hasn't reached Drive either", async () => {
    const r = await loadReadinessFresh(fakeDb(() => [], () => []), async () => {}, now);
    expect(r).toMatchObject({ ready: false, ingested_now: true });
  });
  it("does not ingest when it is already ready or already coached", async () => {
    let ran = 0;
    const ingest = async () => { ran++; };
    expect((await loadReadinessFresh(fakeDb(() => [landed], () => []), ingest, now)).ready).toBe(true);
    const coached = await loadReadinessFresh(fakeDb(() => [], () => [{ output: { coach: { headline: "h" } } }]), ingest, now);
    expect(coached).toMatchObject({ ready: false, already_coached: true });
    expect(ran).toBe(0);
  });
  it("a failed ingest never blocks the answer", async () => {
    const r = await loadReadinessFresh(fakeDb(() => [], () => []), async () => { throw new Error("drive down"); }, now);
    expect(r).toMatchObject({ ready: false, ingest_error: "drive down" });
  });
});

describe("hasCoachRun (a plain analysis doesn't count as coached)", () => {
  it("only an analysis with a coach block counts", () => {
    expect(hasCoachRun(null)).toBe(false);
    expect(hasCoachRun([])).toBe(false);
    expect(hasCoachRun([{ output: { summary: "s" } }, { output: null }])).toBe(false);
    expect(hasCoachRun([{ output: { summary: "s" } }, { output: { summary: "s", coach: { headline: "h" } } }])).toBe(true);
  });
});
