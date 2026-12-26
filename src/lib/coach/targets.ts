/**
 * Targets nobody hits (give-back brief, Part 6; ADR-050): when steps, sleep hours or bedtime were hit
 * on under 20% of the last 28 days, the check-in offers Lower / Drop / Keep, once per target.
 * Protein is left out: the diet plan comes from the diet app. Pure, so the Today badge
 * (`checkinCount`) and the check-in compute the same list.
 */
import { addDays } from "../time";
import { bedtimeMinutes, bedtimeTargetMin } from "../sleep";
import { T } from "./detectors/config";
import type { DayValue, Goals, Night } from "./types";

/** coach_goals.sleep_target_hr is 4-12 h (a check constraint): never offer below it. */
export const SLEEP_MIN_HR = 4;

export type TargetKey = "steps" | "sleep" | "bedtime";

export interface TargetOffer {
  key: TargetKey;
  label: string;
  /** The stored target, as text ("10000", "8", "22:30"). */
  value: string;
  shown: string;
  hit: number;
  counted: number;
  /** What the last 28 days support (their median, rounded toward easier), or null when nothing lower makes sense. */
  lowerTo: string | null;
  lowerShown: string | null;
  /** The button: "Lower to 9,000 steps", "Move to 23:30". */
  lowerLabel: string | null;
}

export interface TargetReview { target: string; value: string; choice: string; decided_on?: string | null }

export interface TargetInput {
  goals: Pick<Goals, "steps_target" | "sleep_target_hr" | "bedtime_target">;
  nights: Night[];
  steps: DayValue[];
  through: string;
  /** Targets already decided: each is offered once, ever. */
  reviewed: TargetReview[];
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
export const clockOf = (min: number) => {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};
const hours = (h: number) => `${Number(h.toFixed(2))} h`;

/** The stored-string form of a target, or null when it isn't set. */
export function targetValue(key: TargetKey, g: TargetInput["goals"]): string | null {
  if (key === "steps") return g.steps_target == null ? null : String(g.steps_target);
  if (key === "sleep") return g.sleep_target_hr == null ? null : String(g.sleep_target_hr);
  return g.bedtime_target ? g.bedtime_target.slice(0, 5) : null;
}

export function targetOffers(input: TargetInput): TargetOffer[] {
  const { days, hitBelow, minCounted } = T.targetReview;
  const from = addDays(input.through, -(days - 1));
  // Keep = never ask again. A lowered (or dropped and re-set) target can come back once 28 days have passed
  // since the decision, judged only on the days after it (refine Part 4, ADR-055).
  const latest = new Map<string, TargetReview>();
  for (const r of input.reviewed) { const had = latest.get(r.target); if (!had || (r.decided_on ?? "") > (had.decided_on ?? "")) latest.set(r.target, r); }
  // The 28-day window then lies wholly after the decision, so the re-offer is judged on the new target's days only.
  const seen = new Set<string>();
  for (const [k, r] of latest) if (r.choice === "keep" || !r.decided_on || addDays(r.decided_on, days) > input.through) seen.add(k);
  const inWindow = (d: string) => d >= from && d <= input.through;
  // One night per day: the longest.
  const byDay = new Map<string, Night>();
  for (const n of input.nights) {
    if (!inWindow(n.day)) continue;
    const had = byDay.get(n.day);
    if (!had || n.total_sleep_hr > had.total_sleep_hr) byDay.set(n.day, n);
  }
  const nights = [...byDay.values()];
  const out: TargetOffer[] = [];
  const push = (key: TargetKey, label: string, shown: string, vals: number[], hitOf: (v: number) => boolean, lower: () => [string, string] | null) => {
    const value = targetValue(key, input.goals);
    if (value == null || seen.has(key) || vals.length < minCounted) return;
    const hit = vals.filter(hitOf).length;
    if (hit / vals.length >= hitBelow) return;
    const l = lower();
    out.push({ key, label, value, shown, hit, counted: vals.length, lowerTo: l?.[0] ?? null, lowerShown: l?.[1] ?? null,
      lowerLabel: l ? `${key === "bedtime" ? "Move to" : "Lower to"} ${l[1]}` : null });
  };

  const st = input.goals.steps_target;
  if (st != null && st > 0) {
    const vals = input.steps.filter((s) => inWindow(s.day) && Number.isFinite(s.value)).map((s) => s.value);
    push("steps", "Steps", `${st.toLocaleString("en-US")} steps`, vals, (v) => v >= st, () => {
      const to = Math.floor(median(vals) / 500) * 500;
      return to > 0 && to < st ? [String(to), `${to.toLocaleString("en-US")} steps`] : null;
    });
  }
  const sl = input.goals.sleep_target_hr;
  if (sl != null && sl > 0) {
    const vals = nights.map((n) => n.total_sleep_hr).filter((h) => Number.isFinite(h) && h > 0);
    push("sleep", "Sleep", hours(sl), vals, (v) => v >= sl, () => {
      const to = Math.floor(median(vals) * 4) / 4;
      return to >= SLEEP_MIN_HR && to < sl ? [String(to), hours(to)] : null;
    });
  }
  const bt = bedtimeTargetMin(input.goals.bedtime_target);
  if (bt != null) {
    const vals = nights.filter((n) => n.sleep_start).map((n) => bedtimeMinutes(n.sleep_start!));
    push("bedtime", "Bedtime", `in bed by ${clockOf(bt)}`, vals, (v) => v <= bt, () => {
      const to = Math.ceil(median(vals) / 15) * 15;
      // Later than now, and still a bedtime (before 4 AM).
      return to > bt && to < 28 * 60 ? [clockOf(to), clockOf(to)] : null;
    });
  }
  return out;
}
