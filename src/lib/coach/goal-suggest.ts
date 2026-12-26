/**
 * Goal suggestions (refine 2, Part 5, ADR-061): up to 2 lift goals the lifter would likely hit by a date, from the
 * lift's own e1RM trend and its spread (at least its usual session-to-session wobble). The likelihood is the chance one session near the date reaches the goal's
 * e1RM under the trend's prediction interval (Student t, n - 2 degrees of freedom), never shown above 90%. Offered
 * only past the lift's rate gate (4 comparable sessions, a trend spanning 14 days, rising), only for a lift in the
 * program without a goal, and only when the weight jumps fit the lift's days left. Nothing is added: the owner taps.
 */
import { addDays } from "../time";
import { T } from "./detectors/config";
import { liftDaysLeft, GOAL_MIN_EXPOSURES } from "./goals";
import { smallestIncrement, type LiftSummary } from "./lifts";

export const SUGGEST_MAX = 2;
export const SUGGEST_MIN_P = 0.6;
export const SUGGEST_CAP_P = 0.9;
/** The date: the end of the month holding today + this many days. */
export const SUGGEST_MIN_DAYS = 28;

export interface GoalSuggestion { exercise: string; weight: number; reps: number; byDate: string; p: number; line: string }
export interface GoalSuggestions { offers: GoalSuggestion[]; waiting: string | null }

const epley = (w: number, reps: number) => w * (1 + reps / 30);

// ln Γ(x) (Lanczos), for the t density.
function lgamma(x: number): number {
  const g = [676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lgamma(1 - x);
  x -= 1;
  let a = 0.99999999999980993;
  const t = x + 7.5;
  for (let i = 0; i < 8; i++) a += g[i] / (x + i + 1);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

/** P(T <= t) for Student's t with `df` degrees of freedom (Simpson's rule on the density from 0). */
export function tCdf(t: number, df: number): number {
  const c = Math.exp(lgamma((df + 1) / 2) - lgamma(df / 2)) / Math.sqrt(df * Math.PI);
  const pdf = (x: number) => c * Math.pow(1 + (x * x) / df, -(df + 1) / 2);
  const a = Math.min(Math.abs(t), 60), n = 2000, h = a / n;
  let s = pdf(0) + pdf(a);
  for (let i = 1; i < n; i++) s += pdf(i * h) * (i % 2 ? 4 : 2);
  const half = (s * h) / 3;
  return t >= 0 ? 0.5 + half : 0.5 - half;
}

/** The chance a session on day `x` (days since the first) reaches `target` e1RM, from the least-squares line through `pts`. */
export function reachChance(pts: { x: number; y: number }[], x0: number, target: number, minSd = 0): number | null {
  const n = pts.length;
  if (n < 4) return null;
  const mx = pts.reduce((a, p) => a + p.x, 0) / n, my = pts.reduce((a, p) => a + p.y, 0) / n;
  const sxx = pts.reduce((a, p) => a + (p.x - mx) ** 2, 0);
  if (sxx <= 0) return null;
  const b = pts.reduce((a, p) => a + (p.x - mx) * (p.y - my), 0) / sxx;
  const a0 = my - b * mx;
  const rss = pts.reduce((a, p) => a + (p.y - (a0 + b * p.x)) ** 2, 0);
  // A short, tidy run can fit a line almost exactly: never assume less spread than the lift's own session wobble.
  const s = Math.max(Math.sqrt(rss / (n - 2)), minSd);
  const se = s * Math.sqrt(1 + 1 / n + (x0 - mx) ** 2 / sxx);
  const yhat = a0 + b * x0;
  if (!(se > 0)) return yhat >= target ? 1 : 0;
  return 1 - tCdf((target - yhat) / se, n - 2);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const shortDay = (d: string) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}`;
const fmtW = (w: number) => (Number.isInteger(w) ? String(w) : w.toFixed(1));

/** The last day of the month holding `today + SUGGEST_MIN_DAYS`. */
export function suggestDate(today: string): string {
  const d = addDays(today, SUGGEST_MIN_DAYS);
  const y = Number(d.slice(0, 4)), m = Number(d.slice(5, 7));
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();   // day 0 of the next month = the month's last day
  return `${y}-${String(m).padStart(2, "0")}-${String(last).padStart(2, "0")}`;
}

/** The date of the lift's `n`th day on the split from today (null without a split, or past 8 weeks). */
function nthLiftDay(x: { today: string; program: { day_name: string; exercise: string }[]; schedule: Map<number, string> }, exercise: string, n: number): string | null {
  const types = new Set(x.program.filter((p) => p.exercise === exercise).map((p) => p.day_name));
  let k = 0;
  for (let i = 0; i < 56; i++) {
    const d = addDays(x.today, i);
    const t = x.schedule.get(new Date(`${d}T12:00:00Z`).getUTCDay());
    if (t && types.has(t) && ++k === n) return d;
  }
  return null;
}

export function goalSuggestions(x: {
  lifts: LiftSummary[]; goals: { exercise: string }[]; today: string;
  program: { day_name: string; exercise: string }[]; schedule: Map<number, string>;
}): GoalSuggestions {
  const inProgram = new Set(x.program.map((p) => p.exercise));
  const hasGoal = new Set(x.goals.map((g) => g.exercise));
  const by = suggestDate(x.today);
  const offers: GoalSuggestion[] = [];
  const short: { exercise: string; need: number; arrives: string | null; n: number }[] = [];
  for (const l of x.lifts) {
    if (!inProgram.has(l.exercise) || hasGoal.has(l.exercise)) continue;
    const ex = l.exposures.filter((e) => !e.flag);
    const last = l.lastComparable;
    if (ex.length < GOAL_MIN_EXPOSURES || l.e1rmPerWeek === null || !last || (l.trendSpanDays ?? 0) < T.liftTrend.minSpanDays) {
      // What it waits for: the missing sessions, and a session on or after the day the span reaches 14 days.
      const need = Math.max(0, GOAL_MIN_EXPOSURES - ex.length);
      const bySessions = need ? nthLiftDay(x, l.exercise, need) : x.today;
      const spanDay = ex.length ? addDays(ex[0].day, T.liftTrend.minSpanDays) : null;
      const bySpan = spanDay ? nthLiftDay({ ...x, today: spanDay > x.today ? spanDay : x.today }, l.exercise, 1) : null;
      const arrives = bySessions && (bySpan || !spanDay) ? [bySessions, bySpan ?? bySessions].sort().at(-1)! : null;
      short.push({ exercise: l.exercise, need, arrives, n: ex.length });
      continue;
    }
    if (!(l.e1rmPerWeek > 0)) continue;
    const base = Date.parse(`${ex[0].day}T12:00:00Z`);
    const pts = ex.map((e) => ({ x: (Date.parse(`${e.day}T12:00:00Z`) - base) / 864e5, y: e.e1rm }));
    const x0 = (Date.parse(`${by}T12:00:00Z`) - base) / 864e5;
    // The goal's reps: the median top-set reps of the last 3 sessions (the rep range the lifter works in).
    const reps = Math.max(1, ex.slice(-3).map((e) => e.repsAtTop[0] ?? 1).sort((a, b) => a - b)[1]);
    const inc = smallestIncrement(l, l.exercise).lb;
    const wobble = l.signal.typicalPct === null ? 0 : (l.signal.typicalPct / 100) * last.e1rm;
    const left = x.schedule.size ? liftDaysLeft({ schedule: x.schedule, program: x.program }, l.exercise, x.today, by) : null;
    let best: GoalSuggestion | null = null;
    for (let jumps = 1; jumps <= 20; jumps++) {
      if (left !== null && jumps > left) break;
      const w = last.topWeight + jumps * inc;
      const p = reachChance(pts, x0, epley(w, reps), wobble);
      if (p === null || p < SUGGEST_MIN_P) break;
      const shown = Math.min(SUGGEST_CAP_P, Math.round(p * 20) / 20);
      best = { exercise: l.exercise, weight: w, reps, byDate: by, p: shown,
        line: `${l.exercise} ${fmtW(w)} × ${reps} by ${shortDay(by)}: about ${Math.round(shown * 100)}% likely at your rate` };
    }
    if (best) offers.push(best);
  }
  offers.sort((a, b) => b.p - a.p || a.exercise.localeCompare(b.exercise));
  const top = offers.slice(0, SUGGEST_MAX);
  const closest = short.sort((a, b) => (a.arrives ?? "9999").localeCompare(b.arrives ?? "9999") || b.n - a.n)[0];
  const more = closest?.need ? `${closest.need} more session${closest.need === 1 ? "" : "s"}, ` : "";
  const waiting = top.length ? null
    : closest ? `No goal to suggest yet: a lift needs ${GOAL_MIN_EXPOSURES} sessions over ${T.liftTrend.minSpanDays} days with e1RM rising. Closest: ${closest.exercise}, ${more}${closest.arrives ? `${shortDay(closest.arrives)} at the earliest` : "no day on your split"}.`
    : "No goal to suggest: no lift without a goal is rising fast enough to hit a heavier weight by " + shortDay(by) + ".";
  return { offers: top, waiting };
}
