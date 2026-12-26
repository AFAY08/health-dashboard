/** The coach input trim (ADR-038): smaller, nothing the coach reads is lost, the shared coach untouched. */
import { describe, expect, it } from "vitest";
import { compactCoachInput, compactSqlInput, HISTORY_WEIGHT_KEYS, historySinceDayOne, INPUT_EXPOSURES, INPUT_FULL_NOTES, roundFloats } from "@/lib/analysis/compact";

const exp = (i: number) => ({ day: `2026-11-${String(i + 1).padStart(2, "0")}`, e1rm: 200 + i });
const coach = Object.freeze({
  lifts: [{ exercise: "Bench", exposures: Array.from({ length: 12 }, (_, i) => exp(i)), last: exp(11), previous: exp(10), lastComparable: exp(11), signal: { read: "up" } }],
  detectors: { flags: [{ key: "a" }], all: [{ key: "a" }, { key: "b" }], notShown: [{ key: "b" }], reminders: [] },
  flagReview: { latestNotices: [{ id: "n1", evidence: [1], refs: [2] }], notices: [{ id: "n1", title: "t", feedback: "wrong", evidence: [1], refs: [2] }] },
  recent_notes: Array.from({ length: 10 }, (_, i) => ({ through_date: `2026-12-${String(10 - i).padStart(2, "0")}`, headline: `h${i}`, note_md: `## Today\n${i}` })),
  memory: { content: "m" },
});

describe("compactCoachInput", () => {
  const out = compactCoachInput(coach as unknown as Record<string, unknown>) as unknown as typeof coach & { lifts: { exposuresTotal: number }[] };
  it("keeps each lift's last exposures and its count, drops duplicate copies", () => {
    expect(out.lifts[0].exposures).toHaveLength(INPUT_EXPOSURES);
    expect(out.lifts[0].exposures.at(-1)).toEqual(exp(11));
    expect(out.lifts[0].exposuresTotal).toBe(12);
    expect(out.lifts[0]).not.toHaveProperty("last");
    expect(out.lifts[0]).not.toHaveProperty("previous");
    expect(out.lifts[0].lastComparable).toEqual(exp(11));
    expect(out.lifts[0].signal).toEqual({ read: "up" });
  });
  it("drops lists the coach is never told about, keeps the ones it reads", () => {
    expect(out.detectors).not.toHaveProperty("all");
    expect(out.detectors).not.toHaveProperty("notShown");
    expect(out.detectors.flags).toEqual([{ key: "a" }]);
  });
  it("keeps what past flags said and the lifter's mark; today's run keeps its evidence", () => {
    expect(out.flagReview.notices[0]).toEqual({ id: "n1", title: "t", feedback: "wrong" });
    expect(out.flagReview.latestNotices[0]).toHaveProperty("evidence");
  });
  it("keeps the newest notes whole and older ones as headlines (the already-coached check still works)", () => {
    expect(out.recent_notes.slice(0, INPUT_FULL_NOTES).every((n) => n.note_md)).toBe(true);
    expect(out.recent_notes.slice(INPUT_FULL_NOTES).every((n: Record<string, unknown>) => !("note_md" in n) && !!n.headline)).toBe(true);
    expect(out.recent_notes[0].note_md).toBeTruthy();
    expect(out.memory).toEqual({ content: "m" });
  });
  it("never mutates the shared coach", () => {
    expect(coach.lifts[0].exposures).toHaveLength(12);
    expect(coach.detectors.all).toHaveLength(2);
  });
});

describe("weight since day one only (ADR-045, ADR-078)", () => {
  const w = { weigh_ins: 4, weight_avg_lb: 160, weight_first_lb: 160, weight_last_lb: 162, weight_slope_lb_wk: 3.3 };
  const history = { weeks: [{ from: "2026-11-16", to: "2026-11-22", nights: 7, ...w }, { from: "2026-11-23", to: "2026-11-29", ...w }, { from: "2026-11-30", to: "2026-12-06", ...w }],
    months: [{ from: "2026-11-01", to: "2026-11-30", ...w }], quarters: [] };
  const c = Object.freeze({ weight: { dayOne: "2026-11-27" }, history });
  const out = compactCoachInput(c as unknown as Record<string, unknown>) as unknown as { history: typeof history };
  it("drops weight from a period that starts before day one, keeps its other numbers", () => {
    for (const k of HISTORY_WEIGHT_KEYS) {
      expect(out.history.weeks[0]).not.toHaveProperty(k);
      expect(out.history.weeks[1]).not.toHaveProperty(k);
      expect(out.history.months[0]).not.toHaveProperty(k);
    }
    expect((out.history.weeks[0] as Record<string, unknown>).nights).toBe(7);
  });
  it("keeps a day-one period's weigh-ins but never a slope", () => {
    expect(out.history.weeks[2]).toMatchObject({ weigh_ins: 4, weight_avg_lb: 160, weight_last_lb: 162 });
    expect(out.history.weeks[2]).not.toHaveProperty("weight_slope_lb_wk");
  });
  it("with no day one known, drops every period's weight", () => {
    const h = historySinceDayOne(history, null) as typeof history;
    expect(h.weeks.every((p) => !("weigh_ins" in p))).toBe(true);
  });
  it("the SQL input loses its ungated weight summaries, nothing else", () => {
    const sql = Object.freeze({ training_v7: { weight_trend: { change_lb: 0.4 }, philosophy: { version: "v7", hash: "h", text: "# Training Philosophy v7" } }, baselines: { weight_body_mass: { avg_90: 157 }, sleep_hours: { avg_28: 7 } }, days: [] });
    const o = compactSqlInput(sql) as unknown as typeof sql;
    // The v7 text is fetched on its own (ADR-094): the input keeps its version, hash and where to get it.
    expect(o.training_v7).toEqual({ philosophy: { version: "v7", hash: "h", text_url: "https://your-app.vercel.app/api/analysis/v7" } });
    expect(o.baselines).toEqual({ sleep_hours: { avg_28: 7 } });
    expect(o.days).toEqual([]);
    expect(sql.training_v7).toHaveProperty("weight_trend");
    expect(sql.training_v7.philosophy).toHaveProperty("text");
  });
});

describe("roundFloats", () => {
  it("float noise to 6 significant digits; integers, strings, nulls and dates as they were", () => {
    const d = new Date("2026-12-12T12:00:00Z");
    expect(roundFloats({ scale: 158.50018849644425, steps: 4883.502933554031, p: 0.000123456789, n: 12, day: "2026-12-11", x: null, a: [7.464285714285714], d }))
      .toEqual({ scale: 158.5, steps: 4883.5, p: 0.000123457, n: 12, day: "2026-12-11", x: null, a: [7.46429], d });
  });
});
