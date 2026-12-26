/**
 * Bodyweight trend (the owner, 2026-12-10, ADR-045): only weigh-ins since day one count, for the
 * smoothing and for the rate. No verdict before T.weightTrend.minDays days since day one AND
 * T.weightTrend.minWeighIns weigh-ins. After that, "below" / "above" only when the 95% range of the
 * weekly rate excludes the goal rate; otherwise "too_close" (too close to call).
 *
 * The rate is an ordinary least-squares slope of the raw weigh-ins over the last window (since day one),
 * with a 95% range from the slope's standard error. Daily weights are autocorrelated (water carries over),
 * so the error uses an effective sample size from the residuals' lag-1 autocorrelation: the range is
 * wider than a naive one, never narrower. The smoothed trend is for charts and the scale-vs-trend check.
 */
import { addDays, eachDay } from "../time";
import { T } from "./detectors/config";
import { gate, type DayValue, type Gate } from "./types";

const ALPHA = 0.1;            // smoothing per weigh-in (same idea as common trend-weight apps)

export interface WeightTrend {
  gate: Gate;
  /** Day one: nothing earlier is read. */
  dayOne: string;
  /** Days since day one through `through` (inclusive) and weigh-ins since day one: the gate's two counts. */
  daysSinceDayOne: number; weighIns: number;
  latest: { day: string; scale: number; trend: number } | null;
  /** lb/week, least squares over the window's raw weigh-ins (null until the gate is ready). */
  ratePerWeek: number | null;
  /** 95% range of ratePerWeek. */
  rateLow: number | null; rateHigh: number | null;
  goalPerWeek: number | null;
  /** below / above only when the 95% range excludes the goal; too_close otherwise; null before the gate or without a goal. */
  verdict: "below" | "above" | "too_close" | null;
  /** Window (since day one) for charts: raw scale points and the smoothed trend. */
  series: { day: string; scale: number | null; trend: number | null }[];
}

/** Least-squares slope of y over x (x in days). */
export function slope(points: { x: number; y: number }[]): number | null {
  if (points.length < 2) return null;
  const n = points.length;
  const mx = points.reduce((a, p) => a + p.x, 0) / n;
  const my = points.reduce((a, p) => a + p.y, 0) / n;
  const sxx = points.reduce((a, p) => a + (p.x - mx) ** 2, 0);
  if (sxx === 0) return null;
  return points.reduce((a, p) => a + (p.x - mx) * (p.y - my), 0) / sxx;
}

/** Two-sided 97.5% quantile of Student's t (a small table, then 1.96). */
export function t975(df: number): number {
  const tab: Record<number, number> = { 1: 12.71, 2: 4.30, 3: 3.18, 4: 2.78, 5: 2.57, 6: 2.45, 7: 2.36, 8: 2.31, 9: 2.26, 10: 2.23, 12: 2.18, 15: 2.13, 20: 2.09, 25: 2.06, 30: 2.04, 40: 2.02, 60: 2.00, 120: 1.98 };
  if (df < 1) return Infinity;
  // The largest tabled df at or under df: never smaller than the true quantile.
  const keys = Object.keys(tab).map(Number).sort((a, b) => b - a);
  for (const k of keys) if (k <= df) return tab[k];
  return tab[1];
}

/** Slope with a 95% range corrected for lag-1 autocorrelation of the residuals. */
export function slopeWithRange(points: { x: number; y: number }[]): { slope: number; low: number; high: number } | null {
  const n = points.length;
  const b = slope(points);
  if (b === null || n < 3) return null;
  const mx = points.reduce((a, p) => a + p.x, 0) / n;
  const my = points.reduce((a, p) => a + p.y, 0) / n;
  const sxx = points.reduce((a, p) => a + (p.x - mx) ** 2, 0);
  const res = points.map((p) => p.y - (my + b * (p.x - mx)));
  const sse = res.reduce((a, r) => a + r * r, 0);
  let num = 0;
  for (let k = 1; k < n; k++) num += res[k] * res[k - 1];
  // The lag-1 estimate is biased low on a short series with a fitted line; add the usual small-sample
  // correction (about (1 + 4 rho) / n) so carry-over isn't underestimated.
  const raw = sse > 0 ? num / sse : 0;
  // Floor 0.3: body water carries over for days, and a short series rarely shows how much.
  const rho = Math.max(0.3, Math.min(0.9, raw + (1 + 4 * Math.max(0, raw)) / n));
  const nEff = Math.max(3, n * (1 - rho) / (1 + rho));
  const s2 = sse / (n - 2);
  // Inflate the variance by n / nEff (fewer independent readings than weigh-ins).
  const se = Math.sqrt((s2 / sxx) * (n / nEff));
  const t = t975(Math.max(1, Math.floor(nEff) - 2));
  return { slope: b, low: b - t * se, high: b + t * se };
}

export function weightTrend(weights: DayValue[], through: string, goalPerWeek: number | null, dayOne: string = T.dayOne): WeightTrend {
  const cfg = T.weightTrend;
  const sorted = [...weights].filter((w) => w.day >= dayOne && w.day <= through && Number.isFinite(w.value)).sort((a, b) => (a.day < b.day ? -1 : 1));
  const daysSince = through < dayOne ? 0 : Math.round((Date.parse(through) - Date.parse(dayOne)) / 864e5) + 1;
  const g = gate("weight_trend", "Bodyweight trend", sorted.length, cfg.minWeighIns, `weigh-ins since day one (and ${cfg.minDays}+ days)`);
  // A full count of weigh-ins in 10 days is still too early: both counts must be met.
  g.ready = daysSince >= cfg.minDays && sorted.length >= cfg.minWeighIns;

  // Seed with the average of the first few weigh-ins since day one so one heavy/light first day doesn't bias the trend.
  let trend: number | null = sorted.length ? sorted.slice(0, 5).reduce((a, w) => a + w.value, 0) / Math.min(5, sorted.length) : null;
  const trendByDay = new Map<string, number>();
  for (const w of sorted) {
    trend = (trend as number) + ALPHA * (w.value - (trend as number));
    trendByDay.set(w.day, trend);
  }
  const winFrom = [addDays(through, -(cfg.windowDays - 1)), dayOne].sort().at(-1)!;
  const scaleByDay = new Map(sorted.map((w) => [w.day, w.value]));
  // Shown and copied as numbers (the scale stores kg → lb as 158.50018849…): two decimals, nothing lost a person reads.
  const r2n = (v: number | null | undefined) => (v === null || v === undefined ? null : Math.round(v * 100) / 100);
  const series = through >= winFrom ? eachDay(winFrom, through).map((d) => ({ day: d, scale: r2n(scaleByDay.get(d)), trend: r2n(trendByDay.get(d)) })) : [];
  const last = sorted[sorted.length - 1];
  const latest = last ? { day: last.day, scale: r2n(last.value)!, trend: r2n(trendByDay.get(last.day))! } : null;
  const base = { gate: g, dayOne, daysSinceDayOne: daysSince, weighIns: sorted.length, latest, goalPerWeek, series };

  if (!g.ready) return { ...base, ratePerWeek: null, rateLow: null, rateHigh: null, verdict: null };
  const inWindow = sorted.filter((w) => w.day >= winFrom);
  const t0 = Date.parse(winFrom);
  // A rate needs recent readings, not just 20 somewhere since day one.
  if (inWindow.length < cfg.minInWindow) return { ...base, ratePerWeek: null, rateLow: null, rateHigh: null, verdict: null };
  const fit = slopeWithRange(inWindow.map((w) => ({ x: (Date.parse(w.day) - t0) / 864e5, y: w.value })));
  if (!fit) return { ...base, ratePerWeek: null, rateLow: null, rateHigh: null, verdict: null };
  const r2 = (x: number) => Math.round(x * 100) / 100;
  const ratePerWeek = r2(fit.slope * 7), rateLow = r2(fit.low * 7), rateHigh = r2(fit.high * 7);
  const verdict: WeightTrend["verdict"] = goalPerWeek === null ? null
    : fit.high * 7 < goalPerWeek ? "below" : fit.low * 7 > goalPerWeek ? "above" : "too_close";
  return { ...base, ratePerWeek, rateLow, rateHigh, verdict };
}

/** One line for the lifter: the rate and its verdict, or what the verdict is waiting for. */
/** The earliest day the weight gate can open (ADR-045): the later of the days left and one weigh-in a day. One definition for Data, Progress and the coach. */
export function weightGateArrives(w: WeightTrend, through: string): string {
  const days = Math.max(0, T.weightTrend.minDays - (w.daysSinceDayOne ?? T.weightTrend.minDays));
  const n = Math.max(0, w.gate.need - w.gate.have);
  return addDays(through, 1 + Math.max(days, n));
}
const shortDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** One line for the weight trend; with `through`, a gate still closed says the day it can open. */
export function weightLine(w: WeightTrend, through?: string): string {
  if (!w.gate.ready) {
    const days = Math.max(0, T.weightTrend.minDays - (w.daysSinceDayOne ?? T.weightTrend.minDays));
    const n = Math.max(0, w.gate.need - w.gate.have);
    const need = [days ? `${days} more day${days === 1 ? "" : "s"}` : null, n ? `${n} more weigh-in${n === 1 ? "" : "s"}` : null].filter(Boolean).join(" and ");
    return `Too early: needs ${need}${through ? `, ${shortDay(weightGateArrives(w, through))} at the earliest` : ""}`;
  }
  if (w.ratePerWeek === null) return `Too few weigh-ins in the last ${T.weightTrend.windowDays} days (needs ${T.weightTrend.minInWindow})`;
  const s = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(2)}`;
  const range = `${s(w.ratePerWeek)} lb/wk (95% ${s(w.rateLow!)} to ${s(w.rateHigh!)})`;
  if (w.verdict === null) return range;
  return `${range}: ${w.verdict === "too_close" ? "too close to call" : `${w.verdict} the ${s(w.goalPerWeek!)} goal`}`;
}
