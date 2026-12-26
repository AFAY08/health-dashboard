/** Sleep, activity and notes as context for training advice (not standalone targets). */
import { bedtimeMinutes, bedtimeTargetMin } from "../sleep";
import { mean, stdev } from "../stats";
import { addDays } from "../time";
import { gate, type DayValue, type Gate, type Night, type NoteRow } from "./types";

export const TIME_OFF = ["Sick", "Injury/Pain", "Travel"];

export interface SleepContext {
  gate: Gate;
  avg7: number | null; avg14: number | null; target: number | null;
  nightsAtTarget14: number; nights14: number;
  /** Hours short of the target over the tracked nights: target × nights − hours slept, never below 0 (one definition everywhere, ADR-052). */
  debt7Hr: number | null; debt14Hr: number | null;
  /** Hours slept over the tracked nights of the last 7, and how many nights that is. */
  total7Hr: number | null; nights7: number;
  /** Copy this sentence: the week's sleep against the target, computed here so the coach never does the sum. */
  line7: string | null;
  bedtimeMedianMin: number | null; bedtimeTargetMin: number | null; bedtimeSdMin: number | null;
  /** Copy these: the 14-night median bedtime as HH:MM, and how many of the tracked nights started after midnight / after the target. */
  bedtimeMedian: string | null; bedNights14: number; afterMidnight14: number; afterTarget14: number | null;
  /** The target in Settings can't be a bedtime (04:00-18:59, e.g. 12:00 noon typed for midnight); it's ignored. */
  bedtimeTargetInvalid: boolean;
  /** Some of these nights are from before day one (a baseline, like vitals): say "low confidence". */
  lowConfidence: boolean;
}
export interface ActivityContext { avgSteps7: number | null; avgSteps28: number | null; target: number | null }

const median = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** Sleep is a vital: nights before day one count as a low-confidence baseline (ADR-014), never as a pattern. */
export function sleepContext(nights: Night[], through: string, target: number | null, bedtimeTarget: string | null, dayOne?: string): SleepContext {
  const in14 = nights.filter((n) => n.day > addDays(through, -14) && n.day <= through);
  const in7 = in14.filter((n) => n.day > addDays(through, -7));
  const beds = in14.filter((n) => n.sleep_start).map((n) => bedtimeMinutes(n.sleep_start as string));
  return {
    gate: gate("sleep_context", "Sleep context", in14.length, 7, "nights in the last 14"),
    avg7: mean(in7.map((n) => Number(n.total_sleep_hr))), avg14: mean(in14.map((n) => Number(n.total_sleep_hr))), target,
    nightsAtTarget14: target ? in14.filter((n) => Number(n.total_sleep_hr) >= target).length : 0, nights14: in14.length,
    debt7Hr: target ? debt(in7, target) : null, debt14Hr: target ? debt(in14, target) : null,
    total7Hr: in7.length ? r1(sum(in7)) : null, nights7: in7.length, line7: sleepLine(in7, target),
    bedtimeMedianMin: median(beds), bedtimeTargetMin: bedtimeTargetMin(bedtimeTarget), bedtimeSdMin: stdev(beds),
    bedtimeMedian: median(beds) === null ? null : clock(median(beds) as number), bedNights14: beds.length,
    afterMidnight14: beds.filter((b) => b > 1440).length,
    afterTarget14: bedtimeTargetMin(bedtimeTarget) === null ? null : beds.filter((b) => b > (bedtimeTargetMin(bedtimeTarget) as number)).length,
    bedtimeTargetInvalid: !!bedtimeTarget && bedtimeTargetMin(bedtimeTarget) === null,
    lowConfidence: !!dayOne && in14.some((n) => n.day < dayOne),
  };
}

const r1 = (x: number) => Math.round(x * 10) / 10;
/** Minutes after the previous midnight (1470 = 00:30) as HH:MM. */
const clock = (m: number) => { const x = Math.round(m) % 1440; return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`; };
const sum = (ns: Night[]) => ns.reduce((a, n) => a + Number(n.total_sleep_hr), 0);
/** Net: a long night counts toward the week (53 h over 7 nights at 8 h = 3.0 h short, not the short nights' 4.5 h). */
const debt = (ns: Night[], target: number) => (ns.length ? Math.max(0, r1(target * ns.length - sum(ns))) : null);

export function sleepLine(ns: Night[], target: number | null): string | null {
  if (!ns.length) return null;
  const total = r1(sum(ns)), avg = r1(total / ns.length);
  const head = `${avg.toFixed(1)} h a night over the last ${ns.length} night${ns.length === 1 ? "" : "s"} (${total.toFixed(1)} h)`;
  if (!target) return head;
  const d = debt(ns, target) as number;
  // The per-night size goes with the total: "3.8 h short" over a week is about half an hour a night.
  return `${head} vs your ${target} h target: ${d ? `${d.toFixed(1)} h short in total (about ${Math.round((d * 60) / ns.length)} min a night)` : "at or over target"}`;
}

export function activityContext(steps: DayValue[], through: string, target: number | null): ActivityContext {
  const v = (n: number) => steps.filter((s) => s.day > addDays(through, -n) && s.day <= through).map((s) => Number(s.value));
  return { avgSteps7: mean(v(7)), avgSteps28: mean(v(28)), target };
}

/** Notes in the window that count as training time off (same categories as SQL time_off_categories). */
export const timeOffNotes = (notes: NoteRow[]) => notes.filter((n) => n.category && TIME_OFF.includes(n.category));
