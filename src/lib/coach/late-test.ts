/**
 * The late-night test (ADR-085): does a night in bed by the target help the next session? The coach kept the sleep
 * focus for days and could only say "7 of your 8 sessions so far came after a late night, so there's no clean read
 * yet", and the two pattern tests that ask it split at the median night: with one on-time night before a session in
 * eight, they compare late with later and, when they fill, could read as "sleep doesn't matter".
 *
 * The answer is the late-night cost (`lateCost`, lib/tonight.ts: 6 sessions a side, past the wobble and at
 * permutation p < `T.lateTest.alpha`). This makes it answerable and says what it takes:
 * - which upcoming nights count: the night before each lift day on the split (a night is filed under the day you
 *   wake up, so the night before Monday's session is Sunday evening's);
 * - the earliest morning the answer can land (every needed night lands on the side it needs) and, at the lifter's
 *   own 14-night rate of on-time nights (pulled toward a coin flip, as `coach.odds`), the first morning it is about
 *   even odds to have landed, within `T.lateTest.horizonDays`;
 * - per evening of the next week, whether that night counts while the on-time side needs sessions (Tonight shows it;
 *   the note may say it; nothing ever asks for a late night);
 * - a "Testing:" line for the lab with the earliest morning as its call date.
 * Facts only; the bedtime target is the one target everywhere (`bedtimeTarget`: a running bedtime commitment's
 * time, else Settings). Pure.
 */
import { bedtimeMinutes } from "../sleep";
import { addDays, dayLabel } from "../time";
import { COST_MIN_SIDE, type BedtimeTarget, type LateCost } from "../tonight";
import { T } from "./detectors/config";
import { weekday } from "./detectors/util";
import { dayRate } from "./odds";
import type { Night } from "./types";

export interface LateNightSlot {
  /** The lift day and its day type; `evening` is the night before it (the evening it starts). */
  session: string; day_name: string; evening: string;
}
export interface LateNightTest {
  target: string | null;
  need: number;
  late: number; onTime: number;
  /** Today's session when its night is already in and the session isn't logged yet: the side it will count on. */
  pending: (LateNightSlot & { late: boolean }) | null;
  /** Sessions still needed on each side (after `pending`). */
  needLate: number; needOnTime: number;
  /** The next lift days whose nights are still ahead (at most `T.lateTest.showNights`). */
  next: LateNightSlot[];
  /** The morning the answer can land at the earliest; null once it has (or with no split or target). */
  earliest: string | null;
  /** At the recent rate: the first morning it is at least even odds the answer has landed (null: not within the horizon, or too few nights to say). */
  likely: string | null;
  /** On-time nights over the last `T.odds.days` nights with a bedtime. */
  rate: { hit: number; counted: number };
  read: LateCost["read"]; p: number | null;
  /** The status in one line, ready to copy. */
  line: string;
  /** "Testing: ..." for the lab while it waits; null once it has an answer. */
  testing: string | null;
  /** Per evening of the next 7 (YYYY-MM-DD): the line Tonight shows when that night counts (only while the on-time side needs sessions). */
  evenings: Record<string, string>;
}

/** P(at least `a` hits and at least `b` misses in `m` independent nights at rate `r`). */
export function bothSides(a: number, b: number, m: number, r: number): number {
  let total = 0, c = 1;
  for (let x = 0; x <= m; x++) {
    if (x > 0) c = (c * (m - x + 1)) / x;
    if (x >= a && m - x >= b) total += c * r ** x * (1 - r) ** (m - x);
  }
  return Math.min(1, Math.max(0, total));
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function lateNightTest(o: {
  cost: LateCost; target: BedtimeTarget | null; nights: Night[]; schedule: Map<number, string> | undefined;
  /** The coach's today (through + 1): its session isn't in the data yet. */
  today: string;
}): LateNightTest {
  const need = COST_MIN_SIDE;
  const { cost, target } = o;
  const bedBy = new Map(o.nights.filter((n) => n.sleep_start).map((n) => [n.day, bedtimeMinutes(n.sleep_start!)]));
  // The split's lift days from today on: today's (its night may already be in), then the ones whose nights are ahead.
  const slots: LateNightSlot[] = [];
  if (o.schedule?.size) for (let k = 0; k <= T.lateTest.horizonDays; k++) {
    const day = addDays(o.today, k), name = o.schedule.get(weekday(day));
    if (name) slots.push({ session: day, day_name: name, evening: addDays(day, -1) });
  }
  const loggedDays = new Set(cost.sessions.map((s) => s.day));
  const first = slots[0]?.session === o.today && !loggedDays.has(o.today) ? slots[0] : null;
  const firstBed = first ? bedBy.get(first.session) : undefined;
  const pending = first && firstBed !== undefined && target ? { ...first, late: firstBed > target.min } : null;
  const ahead = slots.filter((s) => s.session > o.today || (s === first && !pending));
  const needLate = Math.max(0, need - cost.late - (pending?.late ? 1 : 0));
  const needOnTime = Math.max(0, need - cost.onTime - (pending && !pending.late ? 1 : 0));
  const left = needLate + needOnTime;

  // The recent rate of on-time nights (the same window and pull as coach.odds).
  const newest = [...bedBy.keys()].sort().at(-1) ?? o.today;
  const recent = [...bedBy].filter(([d]) => d > addDays(newest, -T.odds.days) && d <= newest);
  const rate = { hit: target ? recent.filter(([, b]) => b <= target.min).length : 0, counted: recent.length };
  const r = dayRate(rate.hit, rate.counted);

  const answered = cost.read !== null;
  const earliest = !target || answered ? null
    : left === 0 ? (pending ? addDays(pending.session, 1) : null)
    : ahead[left - 1] ? addDays(ahead[left - 1].session, 1) : null;
  let likely: string | null = null;
  if (target && !answered && rate.counted >= T.odds.minDays) {
    if (left === 0) likely = earliest;
    else for (let m = left; m <= ahead.length; m++) {
      if (bothSides(needOnTime, needLate, m, r) >= 0.5) { likely = addDays(ahead[m - 1].session, 1); break; }
    }
  }
  const next = ahead.slice(0, Math.max(1, Math.min(needOnTime || 1, T.lateTest.showNights)));

  const t = target?.time ?? null;
  const so = `${cost.onTime} of ${need} sessions after an on-time night, ${cost.late} after a late one${cost.late < need ? ` (needs ${need})` : ""}`;
  const rateLine = rate.counted >= T.odds.minDays ? `${rate.hit} of the last ${rate.counted} nights in bed by ${t}` : null;
  let line: string;
  if (!target) line = "Late-night test: needs a bedtime target (Settings → Goals).";
  else if (answered) line = `Late-night test (in bed by ${t} the night before a lift day): ${cost.line}.`;
  else if (!o.schedule?.size) line = `Late-night test (in bed by ${t} the night before a lift day): ${so}. No split in Settings, so no dates.`;
  else {
    const when = earliest ? `${dayLabel(earliest)} at the earliest${needOnTime ? `, if the nights before your next ${plural(needOnTime, "lift day")} are in bed by ${t}` : ""}` : `not within ${T.lateTest.horizonDays / 7} weeks of lift days`;
    const odds = rateLine ? (likely ? `; at your recent rate (${rateLine}) even odds by ${dayLabel(likely)}` : `; at your recent rate (${rateLine}) not even odds within ${T.lateTest.horizonDays / 7} weeks`) : "";
    line = `Late-night test (in bed by ${t} the night before a lift day): ${so}${pending ? `; today's ${pending.day_name} counts as ${pending.late ? "late" : "on time"}` : ""}. The answer: ${when}${odds}.`;
  }
  const testing = target && !answered && earliest && o.schedule?.size
    ? `Testing: does a night in bed by ${t} help the next session: ${cost.onTime} of ${need} sessions after an on-time night so far, ${cost.late} after a late one. Called ${dayLabel(earliest)} at the earliest.`
    : null;

  // Tonight: the nights of the coming week that count, by the evening they start. Only while the on-time side needs
  // sessions: the late side fills by itself, and nothing ever asks for a late night.
  const evenings: Record<string, string> = {};
  if (target && !answered && needOnTime) for (const s of ahead.filter((x) => x.evening < addDays(o.today, 7))) {
    evenings[s.evening] = `Tonight counts: ${s.day_name} tomorrow. The late-night test needs ${plural(needOnTime, "more session")} after an on-time night (${cost.onTime} of ${need} so far).`;
  }
  return { target: t, need, late: cost.late, onTime: cost.onTime, pending, needLate, needOnTime, next, earliest, likely, rate, read: cost.read, p: cost.p, line, testing, evenings };
}
