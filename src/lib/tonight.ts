/**
 * Tonight (refine 2, Part 2): after 21:00 ET the top of Today is the evening's plan. One bedtime target (the
 * running bedtime commitment's or test's, else Settings → Goals; Part 10), wind-down 45 minutes before it,
 * the running commitment or habit test with its score, tomorrow's session, and, once the data has 6 sessions
 * after late nights and 6 after on-time nights, what a late night did to the next session. In the morning, the
 * newest night that is in, scored against the target. Pure.
 */
import { bedtimeMinutes, bedtimeTargetMin } from "./sleep";
import { T } from "./coach/detectors/config";
import { permutationP } from "./coach/patterns";
import { addDays, dayLabel, weekdayOf } from "./time";
import type { LiftSummary } from "./coach/lifts";
import type { CommitmentEvidence } from "./coach/commitments";
import type { Commitment, Night } from "./coach/types";
import type { HabitTest } from "./coach/habit-test";
export const WIND_DOWN_MIN = 45;
export const COST_MIN_SIDE = 6;

const clock = (m: number) => { const x = ((Math.round(m) % 1440) + 1440) % 1440; return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`; };
const BED = /\b(?:bed|in-bed start|lights out|asleep)\b[^.\d]{0,30}?(?:by|before|at)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i;

/** The bedtime a commitment names, as a target string "HH:MM", or null. */
export function commitmentBedtime(c: Pick<Commitment, "text" | "target">): string | null {
  const m = `${c.text} ${c.target ?? ""}`.match(BED);
  if (!m) return null;
  let h = Number(m[1]) % 24;
  const ap = m[3]?.toLowerCase();
  if (ap === "pm" && h < 12) h += 12; else if (ap === "am" && h === 12) h = 0;
  return `${String(h).padStart(2, "0")}:${(m[2] ?? "00").padStart(2, "0")}`;
}

export interface BedtimeTarget { time: string; min: number; source: "commitment" | "goal" }
/**
 * One bedtime target everywhere (Part 10): a running bedtime commitment's time first (it is what the lifter
 * agreed to this week), else the goal in Settings. Null when neither is a valid bedtime.
 */
export type BedCommitment = Pick<Commitment, "text" | "target" | "status" | "check_on">;
export function bedtimeTarget(goal: string | null, open: BedCommitment[], today: string): BedtimeTarget | null {
  for (const c of open) {
    if (c.status !== "open" || c.check_on < today) continue;
    const t = commitmentBedtime(c);
    const min = bedtimeTargetMin(t);
    if (t && min !== null) return { time: t, min, source: "commitment" };
  }
  const min = bedtimeTargetMin(goal);
  return goal && min !== null ? { time: clock(min), min, source: "goal" } : null;
}

export interface LastNight { day: string; line: string; late: boolean }
/**
 * The newest night that is in, scored: "Night of Tue Dec 8: in bed 00:19, 19 min past 00:00". Nights are filed
 * under the wake day; the night just slept comes in with that morning's file (the phone writes today's file too).
 */
export function lastNight(nights: Night[], target: BedtimeTarget | null): LastNight | null {
  const n = [...nights].filter((x) => x.sleep_start).sort((a, b) => (a.day < b.day ? 1 : -1))[0];
  if (!n) return null;
  const bed = bedtimeMinutes(n.sleep_start!);
  const at = clock(bed);
  const evening = addDays(n.day, -1);
  if (!target) return { day: n.day, line: `Night of ${dayLabel(evening)}: in bed ${at}`, late: false };
  const diff = Math.round(bed - target.min);
  return { day: n.day, late: diff > 0,
    line: `Night of ${dayLabel(evening)}: in bed ${at}, ${diff > 0 ? `${diff} min past ${target.time}` : diff === 0 ? `on ${target.time}` : `${-diff} min before ${target.time}`}` };
}

export interface LateCost {
  late: number; onTime: number; latePct: number | null; onTimePct: number | null; read: "worse" | "better" | "same" | null; line: string | null; waiting: string;
  /** Each session the test counts (oldest first): its day, whether the night before it was late, its average e1RM change (%). */
  sessions: { day: string; late: boolean; pct: number }[];
  /** Two-sided permutation p of late vs on-time once both sides are full (null before). */
  p: number | null;
}
/** "p = 0.04", "p < 0.001". */
export const fmtP = (p: number) => (p < 0.001 ? "p < 0.001" : `p = ${Math.round(p * 1000) / 1000}`);
/**
 * What late nights did to the next session, from the lifter's own data: each session's average e1RM change of
 * its lifts vs their previous comparable session, split by whether the night before it (wake day = session day)
 * started after the target. Shown only at COST_MIN_SIDE sessions on each side; a difference counts only past
 * the median lift wobble (T.signal) and at permutation p < `T.lateTest.alpha` (ADR-085: six a side can differ by
 * chance), else "no clear difference". The plan for filling it is `lateNightTest` (coach/late-test.ts).
 */
export function lateCost(lifts: LiftSummary[], nights: Night[], target: BedtimeTarget | null): LateCost {
  const bedBy = new Map(nights.filter((n) => n.sleep_start).map((n) => [n.day, bedtimeMinutes(n.sleep_start!)]));
  const bySession = new Map<string, number[]>();
  const wobbles: number[] = [];
  for (const l of lifts) {
    if (l.signal.typicalPct !== null) wobbles.push(l.signal.typicalPct);
    const ex = l.exposures.filter((e) => !e.flag);
    ex.forEach((e, i) => { const p = ex[i - 1]; if (p?.e1rm) bySession.set(e.day, [...(bySession.get(e.day) ?? []), ((e.e1rm - p.e1rm) / p.e1rm) * 100]); });
  }
  const late: number[] = [], onTime: number[] = [];
  const sessions: LateCost["sessions"] = [];
  if (target) for (const [day, xs] of [...bySession].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const b = bedBy.get(day);
    if (b === undefined) continue;
    const pct = xs.reduce((a, x) => a + x, 0) / xs.length;
    (b > target.min ? late : onTime).push(pct);
    sessions.push({ day, late: b > target.min, pct: Math.round(pct * 100) / 100 });
  }
  const m = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, x) => a + x, 0) / xs.length) * 10) / 10 : null);
  const short = [late.length < COST_MIN_SIDE ? `${COST_MIN_SIDE - late.length} more after a late night` : null,
    onTime.length < COST_MIN_SIDE ? `${COST_MIN_SIDE - onTime.length} more after an on-time night` : null].filter(Boolean);
  const waiting = target ? `needs ${short.join(" and ")} (sessions so far: ${late.length} late, ${onTime.length} on time)` : "needs a bedtime target";
  if (!target || late.length < COST_MIN_SIDE || onTime.length < COST_MIN_SIDE) return { late: late.length, onTime: onTime.length, latePct: null, onTimePct: null, read: null, line: null, waiting, sessions, p: null };
  const lp = m(late)!, op = m(onTime)!;
  const s = [...wobbles].sort((a, b) => a - b);
  const typical = s.length ? s[Math.floor(s.length / 2)] : 0;
  const bar = Math.max(typical * T.signal.beyond, T.signal.floorPct);
  const raw = permutationP(late, onTime);
  const p = raw === null ? null : Math.round(raw * 1000) / 1000;
  const real = p !== null && p < T.lateTest.alpha;
  const read = real && lp - op < -bar ? "worse" : real && lp - op > bar ? "better" : "same";
  const sign = (x: number) => `${x > 0 ? "+" : ""}${x}%`;
  const stats = `n ${late.length} / ${onTime.length}${p === null ? "" : `, ${fmtP(p)}`}`;
  const line = read === "same"
    ? `Late nights: no clear difference (${sign(lp)} vs ${sign(op)}, ${stats})`
    : `After a late night your lifts moved ${sign(lp)} vs ${sign(op)} after on-time nights (${stats})`;
  return { late: late.length, onTime: onTime.length, latePct: lp, onTimePct: op, read, line, waiting, sessions, p };
}

export interface TonightView {
  target: BedtimeTarget | null; windDown: string | null;
  running: { label: string; line: string | null } | null;
  cost: LateCost;
  /** Per weekday of the evening: the latest or earliest bedtime of the last 14 nights, with n (ADR-074). */
  weekdayFacts?: Record<string, string | null>;
}

export function tonightView(a: {
  goalBedtime: string | null; open: Commitment[]; evidence: Record<string, CommitmentEvidence>; tests: HabitTest[]; today: string;
  lifts: LiftSummary[]; nights: Night[];
}): TonightView {
  const target = bedtimeTarget(a.goalBedtime, a.open, a.today);
  const bedC = a.open.find((c) => c.status === "open" && c.check_on >= a.today && commitmentBedtime(c));
  const test = a.tests.find((t) => !t.settled && (t.improves === "bedtime" || t.improves === "sleep"));
  const running = bedC ? { label: bedC.text, line: a.evidence[bedC.id]?.line ?? null }
    : test ? { label: `${test.name} (test, day ${test.dayN} of ${test.days})`, line: test.counted ? `${test.done} of ${test.counted} days so far` : null } : null;
  return { target, windDown: target ? clock(target.min - WIND_DOWN_MIN) : null, running, cost: lateCost(a.lifts, a.nights, target) };
}

/** Bedtime by the weekday of the evening (which nights slip), and spread, last 14 nights vs the 14 before. */
export interface WeekdayBed { weekday: string; now: number | null; before: number | null; nNow: number; nBefore: number }
export function bedtimeByWeekday(nights: Night[], through: string): { rows: WeekdayBed[]; spreadNow: number | null; spreadBefore: number | null; nNow: number; nBefore: number } {
  const beds = nights.filter((n) => n.sleep_start).map((n) => ({ day: n.day, evening: addDays(n.day, -1), b: bedtimeMinutes(n.sleep_start!) }));
  const now = beds.filter((x) => x.day > addDays(through, -14) && x.day <= through);
  const before = beds.filter((x) => x.day > addDays(through, -28) && x.day <= addDays(through, -14));
  const med = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((p, q) => p - q); const k = Math.floor(s.length / 2); return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };
  const sd = (xs: number[]) => { if (xs.length < 3) return null; const mu = xs.reduce((p, q) => p + q, 0) / xs.length; return Math.round(Math.sqrt(xs.reduce((p, q) => p + (q - mu) ** 2, 0) / (xs.length - 1))); };
  const order = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const rows = order.map((w) => {
    const a = now.filter((x) => weekdayOf(x.evening) === w).map((x) => x.b), b = before.filter((x) => weekdayOf(x.evening) === w).map((x) => x.b);
    return { weekday: w, now: med(a), before: med(b), nNow: a.length, nBefore: b.length };
  });
  return { rows, spreadNow: sd(now.map((x) => x.b)), spreadBefore: sd(before.map((x) => x.b)), nNow: now.length, nBefore: before.length };
}
export { clock as clockOf };
