/**
 * The wind-down push says what tonight is for (ADR-087): the late-night test's "Tonight counts" line, else tomorrow's
 * session, and a running bedtime commitment's score while it can still be kept. Synthetic data.
 */
import { describe, expect, it } from "vitest";
import { PUSH_BODY_MAX, pushDue, tonightLines, windDownBody } from "@/lib/push";
import type { Commitment } from "@/lib/coach/types";
import type { Db } from "@/lib/db";

const et = (day: string, hm: string) => new Date(`${day}T${hm}:00-05:00`);
const bed: Commitment = { id: "c1", created_on: "2026-12-10", domain: "sleep", text: "Be in bed by 00:00 every night, Thu Dec 10 to Wed Dec 16.",
  target: "in bed by 00:00 on 7 of 7 nights", check_on: "2026-12-17", status: "open", status_source: null, outcome: null, area_id: null } as Commitment;
const counts = "Tonight counts: Anterior tomorrow. The late-night test needs 5 more sessions after an on-time night (1 of 6 so far).";

describe("the wind-down body (ADR-087)", () => {
  it("nothing known: the plain text, unchanged", () => {
    expect(windDownBody("00:00")).toBe("In bed by 00:00. Screens off, lights low.");
    expect(windDownBody("00:00", { counts: null, tomorrow: null, score: null })).toBe("In bed by 00:00. Screens off, lights low.");
  });
  it("tomorrow's session, and the score while it can still be kept", () => {
    expect(windDownBody("00:00", { counts: null, tomorrow: "Anterior", score: null })).toBe("In bed by 00:00. Anterior tomorrow. Screens off, lights low.");
    expect(windDownBody("00:00", { counts: null, tomorrow: "Posterior", score: "2 of 3 nights on time so far (needs 5 of 7)." }))
      .toBe("In bed by 00:00. Posterior tomorrow. 2 of 3 nights on time so far (needs 5 of 7). Screens off, lights low.");
  });
  it("the late-night test's line wins over the bare session, and the closing line goes first when it is long", () => {
    expect(windDownBody("00:00", { counts, tomorrow: "Anterior", score: null })).toBe(`In bed by 00:00. ${counts} Screens off, lights low.`);
    const long = windDownBody("00:00", { counts, tomorrow: "Anterior", score: "2 of 3 nights on time so far (needs 5 of 7)." });
    expect(long.startsWith(`In bed by 00:00. ${counts} 2 of 3`)).toBe(true);
    expect(long).not.toContain("Screens off");
    for (const b of [windDownBody("00:00", { counts: null, tomorrow: "Anterior", score: "2 of 3 nights on time so far (needs 5 of 7)." })]) expect(b.length).toBeLessThanOrEqual(PUSH_BODY_MAX);
  });
  it("pushDue still decides when; the lines only change what it says", () => {
    const base = { goalBedtime: "00:00", open: [bed], testRunning: false, lastSentOn: null };
    expect(pushDue({ ...base, now: et("2026-12-13", "23:10"), lines: { counts, tomorrow: "Anterior", score: null } })).toBeNull();
    expect(pushDue({ ...base, now: et("2026-12-13", "23:15"), lines: { counts: null, tomorrow: "Anterior", score: null } }))
      .toEqual({ title: "Wind down", body: "In bed by 00:00. Anterior tomorrow. Screens off, lights low." });
  });
});

describe("tonightLines never throws", () => {
  it("every read failing (as Supabase reports it: an error result) gives no lines, so the plain text goes out", async () => {
    // Any chain of calls (.from().select().eq()…) resolves to { data: null, error }.
    const failing: unknown = new Proxy(function () { /* callable */ }, {
      get: (_t, k) => (k === "then" ? (res: (v: unknown) => void) => res({ data: null, error: { message: "db down" }, count: null }) : failing),
      apply: () => failing,
    });
    const orig = console.error;
    console.error = () => {};
    let lines;
    try { lines = await tonightLines(failing as Db, "2026-12-13", [bed]); } finally { console.error = orig; }
    expect(lines === null || (lines.counts === null && lines.tomorrow === null && lines.score === null)).toBe(true);
    expect(windDownBody("00:00", lines)).toBe("In bed by 00:00. Screens off, lights low.");
  });
});
