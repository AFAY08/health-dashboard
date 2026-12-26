/**
 * The discovery scan (ADR-082): code screens the lifter's data, since day one, for what the morning coach should
 * look at, so the coach judges and explains instead of doing statistics by hand over JSON (four of six runs from
 * Dec 7 to 12 said "Nothing new today" while the data held untested questions).
 *
 * Six families of tests, every one on data since day one, none on bodyweight (ADR-045: one weight read, gated),
 * calories (no calorie numbers anywhere) or fiber (ADR-081), and none that `coach.patterns` already tests:
 * - shift: the last 7 days against the days before them (sleep, bedtime, resting HR, steps, protein, caffeine,
 *   HRV when it arrives, session length, rest between sets, average RIR);
 * - drift: a slow trend since day one (Theil-Sen slope, Mann-Kendall test);
 * - before: what came before a session against that session's performance (steps and protein the day before,
 *   the start time, rest days, caffeine and HRV that day; Spearman with a permutation p);
 * - after: what a training day does to that night's sleep, bedtime and the next morning's resting HR;
 * - week: weekends against weekdays (sleep, bedtime, protein, steps);
 * - set: within a session, rest before a set against the reps (counting RIR) lost from the set before.
 *
 * Every test in the family is corrected together (Benjamini-Hochberg q), so testing more things does not
 * manufacture findings. A finding needs its data gate, q <= 0.1, a real effect and a difference worth a line; a
 * lead could be chance (raw p < 0.2) and is a hypothesis with the date its data gate fills. Lines are facts only,
 * never advice: the coach adds the action. Pure and seeded: the same data gives the same answer every run.
 */
import { bedtimeMinutes } from "../sleep";
import { benjaminiHochberg, mannKendall, mean, median, ranks, theilSen } from "../stats";
import { addDays, dayLabel, localMinutes } from "../time";
import { T } from "./detectors/config";
import type { NutritionDay } from "./detectors/types";
import { weekday } from "./detectors/util";
import { setExcluded, type LiftSummary } from "./lifts";
import { groups, permutationP, rng, sessionChanges } from "./patterns";
import type { DataFlag, DayValue, Night, SessionNote, SetRow } from "./types";

export type ScanFamily = "shift" | "drift" | "before" | "after" | "week" | "set";
export type ScanStatus = "finding" | "lead" | "quiet" | "waiting";

export interface ScanItem {
  /** Stable across runs, e.g. "shift:bedtime", "before:steps". */
  key: string;
  family: ScanFamily;
  label: string;
  status: ScanStatus;
  /** Data points the test ran on (pairs, nights, days or sessions) and the points a finding needs. */
  n: number; need: number;
  effect: number | null; effectKind: "d" | "rho" | "tau";
  /** Raw p and the family-corrected q (null when the test couldn't run). */
  p: number | null; q: number | null;
  /** The fact, with its numbers, n and window. Copy it; never advice. */
  line: string;
  confidence: "high" | "medium" | "low" | null;
  /** Lead or waiting: the earliest morning the data gate fills (null when it is already full or can't be dated). */
  callOn: string | null;
  /** Finding: the first day of its current run as a finding (up to 14 days back): today = new today. */
  since: string | null;
  /** A detector flag that fired today and already says this (the coach then reviews the flag instead). */
  covered: string | null;
  /** Days the test rests on, newest first (valid `day` refs for a coach notice). */
  refs: { kind: "day"; id: string }[];
}

export interface DiscoveryScan {
  through: string;
  /** Tests that had enough data to run. */
  checked: number;
  findings: ScanItem[];
  leads: ScanItem[];
  /** Ran and found nothing worth a line. */
  quiet: Pick<ScanItem, "key" | "label" | "n" | "need" | "p">[];
  /** Not enough data yet, with the morning each can first run. */
  waiting: Pick<ScanItem, "key" | "label" | "n" | "need" | "callOn">[];
  /** "Tested 21 things in your data since Thu Nov 27: 1 finding, 2 leads that could be chance, 18 quiet; 9 wait for data." */
  line: string;
}

export interface ScanInput {
  through: string; dayOne: string;
  nights: Night[]; rhr: DayValue[]; steps: DayValue[]; caffeine: DayValue[];
  nutrition: NutritionDay[]; sessions: SessionNote[]; sets: SetRow[]; flags: DataFlag[];
  lifts: Map<string, LiftSummary>;
  /** Heart rate variability (ms) once Health Auto Export sends it. */
  hrv?: DayValue[];
  /** Weekday (0 = Sunday) → day type, from the split: the dates a session-counted gate can fill. */
  schedule: Map<number, string>;
  /** Keys of the detector flags that fired today. */
  firing: string[];
}

type Pt = { day: string; v: number };
type Per = "night" | "day" | "session";
interface Metric {
  label: string; per: Per; fmt: (v: number) => string; diff: (d: number) => string;
  up: string; down: string; covers: string[];
}

const r1 = (x: number) => (Math.round(x * 10) / 10).toFixed(1);
const r0 = (x: number) => Math.round(x).toLocaleString("en-US");
const clock = (m: number) => { const x = ((Math.round(m) % 1440) + 1440) % 1440; return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`; };
const signed = (x: number) => `${x >= 0 ? "+" : "-"}${r1(Math.abs(x))}%`;
const UNIT: Record<Per, string> = { night: "nights", day: "days", session: "sessions" };

const METRICS: Record<string, Metric> = {
  sleep_h: { label: "Sleep", per: "night", fmt: (v) => `${r1(v)} h`, diff: (d) => `${r1(Math.abs(d))} h`, up: "more", down: "less", covers: ["sleep:short"] },
  bedtime: { label: "Bedtime", per: "night", fmt: clock, diff: (d) => `${Math.round(Math.abs(d))} min`, up: "later", down: "earlier", covers: ["sleep:late"] },
  rhr: { label: "Resting HR", per: "day", fmt: (v) => `${r1(v)} bpm`, diff: (d) => `${r1(Math.abs(d))} bpm`, up: "higher", down: "lower", covers: ["rhr_high", "anomaly:resting_heart_rate"] },
  steps: { label: "Steps", per: "day", fmt: r0, diff: (d) => `${r0(Math.abs(d))} steps`, up: "more", down: "fewer", covers: ["anomaly:step_count"] },
  protein: { label: "Protein (fully logged days)", per: "day", fmt: (v) => `${Math.round(v)} g`, diff: (d) => `${Math.round(Math.abs(d))} g`, up: "more", down: "less", covers: ["protein"] },
  caffeine: { label: "Caffeine", per: "day", fmt: (v) => `${Math.round(v)} mg`, diff: (d) => `${Math.round(Math.abs(d))} mg`, up: "more", down: "less", covers: ["anomaly:caffeine"] },
  hrv: { label: "HRV", per: "day", fmt: (v) => `${Math.round(v)} ms`, diff: (d) => `${Math.round(Math.abs(d))} ms`, up: "higher", down: "lower", covers: ["anomaly:heart_rate_variability"] },
  session_min: { label: "Session length", per: "session", fmt: (v) => `${Math.round(v)} min`, diff: (d) => `${Math.round(Math.abs(d))} min`, up: "longer", down: "shorter", covers: ["fatigue", "deload"] },
  rest: { label: "Rest between sets", per: "session", fmt: (v) => `${r1(v)} min`, diff: (d) => `${r1(Math.abs(d))} min`, up: "longer", down: "shorter", covers: [] },
  rir: { label: "Average RIR", per: "session", fmt: r1, diff: (d) => r1(Math.abs(d)), up: "higher", down: "lower", covers: [] },
};
/** Drift is tested on the slower-moving series only (a week's shift covers the rest). */
const DRIFTS = ["sleep_h", "bedtime", "rhr", "steps", "protein", "session_min", "rest"];

/** A raw test result before the family correction. */
interface Raw {
  key: string; family: ScanFamily; label: string; n: number; need: number;
  /** Enough data to run the test at all (a lead at most), and its full gate (a finding possible). */
  canRun: boolean; ready: boolean;
  effect: number | null; effectKind: ScanItem["effectKind"]; p: number | null;
  /** The difference in the metric's unit is worth a line. */
  big: boolean; line: string; refs: string[];
  /** Morning the gate fills (computed for tests under their gate). */
  callOn: string | null; covers: string[];
}

/** Two-sided permutation p for a rank correlation (seeded; sequential like `permutationP`, stopping at `T.scan.stopHits`). */
function rankCorrP(x: number[], y: number[], shuffles: number): { rho: number; p: number } | null {
  if (x.length < 3) return null;
  const rx = ranks(x), ry = ranks(y);
  const corr = (a: number[], b: number[]) => {
    const n = a.length, ma = a.reduce((s, v) => s + v, 0) / n, mb = b.reduce((s, v) => s + v, 0) / n;
    let sab = 0, saa = 0, sbb = 0;
    for (let i = 0; i < n; i++) { const da = a[i] - ma, db = b[i] - mb; sab += da * db; saa += da * da; sbb += db * db; }
    return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : null;
  };
  const rho = corr(rx, ry);
  if (rho === null) return null;
  const r = rng(x.length * 104729 + Math.round(Math.abs(rho) * 1e4));
  const ys = [...ry];
  let hits = 0;
  for (let k = 0; k < shuffles; k++) {
    for (let i = ys.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [ys[i], ys[j]] = [ys[j], ys[i]]; }
    const c = corr(rx, ys);
    if (c !== null && Math.abs(c) >= Math.abs(rho) - 1e-12 && ++hits === T.scan.stopHits) return { rho: Math.round(rho * 100) / 100, p: hits / (k + 1) };
  }
  return { rho: Math.round(rho * 100) / 100, p: (hits + 1) / (shuffles + 1) };
}

/** The morning after the day a counter reaches `need` (one count per day that passes `counts`), up to 120 days ahead. */
function morningWhen(ahead: () => string[], deficits: { have: number; need: number; counts: (day: string) => boolean }[]): string | null {
  const left = deficits.map((d) => Math.max(0, d.need - d.have));
  if (left.every((x) => x === 0)) return null;
  const days = ahead();
  for (let k = 0; k < days.length - 1; k++) {
    deficits.forEach((d, i) => { if (left[i] > 0 && d.counts(days[k])) left[i]--; });
    if (left.every((x) => x === 0)) return days[k + 1];
  }
  return null;
}

/** `fn` remembered per day string (the scan asks the same weekday and day-before many times a run). */
function memo<V>(fn: (day: string) => V): (day: string) => V {
  const seen = new Map<string, V>();
  return (day) => { let v = seen.get(day); if (v === undefined && !seen.has(day)) { v = fn(day); seen.set(day, v); } return v as V; };
}

const newest = (days: string[], k = 6) => [...new Set(days)].sort().reverse().slice(0, k);

/** Everything a run of the scan reads, prepared once; `at(d)` cuts it to data through `d`. */
function prepare(i: ScanInput) {
  const d1 = i.dayOne;
  const since = <X extends { day: string }>(xs: X[]) => xs.filter((x) => x.day >= d1 && x.day <= i.through);
  const vals = (xs: DayValue[]) => since(xs).flatMap((x) => (Number.isFinite(Number(x.value)) ? [{ day: x.day, v: Number(x.value) }] : []));
  const nights = since(i.nights);
  const working = since(i.sets).filter((s) => !s.is_warmup && !setExcluded(i.flags, s));
  const bySession = new Map<string, SetRow[]>();
  for (const s of working) bySession.set(s.session_id, [...(bySession.get(s.session_id) ?? []), s]);
  const sessionAvg = (pick: (s: SetRow) => number | null) => [...bySession.values()].flatMap((xs) => {
    const v = xs.flatMap((s) => { const x = pick(s); return x === null || !Number.isFinite(x) ? [] : [x]; });
    const m = mean(v);
    return m === null ? [] : [{ day: xs[0].day, v: m }];
  });
  const series: Record<string, Pt[]> = {
    sleep_h: nights.filter((n) => Number(n.total_sleep_hr) > 0).map((n) => ({ day: n.day, v: Number(n.total_sleep_hr) })),
    bedtime: nights.filter((n) => n.sleep_start).map((n) => ({ day: n.day, v: bedtimeMinutes(n.sleep_start as string) })),
    rhr: vals(i.rhr), steps: vals(i.steps), caffeine: vals(i.caffeine), hrv: vals(i.hrv ?? []),
    protein: since(i.nutrition).filter((d) => d.status === "complete" && d.protein !== null).map((d) => ({ day: d.day, v: Number(d.protein) })),
    session_min: since(i.sessions).filter((s) => s.duration_min !== null && s.duration_min !== undefined).map((s) => ({ day: s.day, v: Number(s.duration_min) })),
    rest: sessionAvg((s) => (s.set_no > 1 && s.rest_min !== null ? Number(s.rest_min) : null)),
    rir: sessionAvg((s) => (s.rir === null ? null : Number(s.rir))),
  };
  // Performance per session day: the average % e1RM change of its lifts (the same measure as coach.patterns).
  const perf = [...sessionChanges(i.lifts).entries()].flatMap(([day, xs]) => { const m = mean(xs); return day >= d1 && day <= i.through && m !== null ? [{ day, v: m }] : []; });
  const trainingDays = [...new Set(working.map((s) => s.day))].sort();
  const starts = new Map<string, number>();
  for (const s of since(i.sessions)) if (s.started_at && !starts.has(s.day)) starts.set(s.day, localMinutes(s.started_at));
  // Same-weight set pairs inside an exercise: rest before the later set vs reps lost counting RIR.
  const setPairs: { day: string; exercise: string; rest: number; drop: number }[] = [];
  const byEx = new Map<string, SetRow[]>();
  for (const s of working) { const k = `${s.session_id}|${s.exercise}`; byEx.set(k, [...(byEx.get(k) ?? []), s]); }
  for (const xs of byEx.values()) {
    const sorted = [...xs].sort((a, b) => a.set_no - b.set_no);
    for (let k = 1; k < sorted.length; k++) {
      const a = sorted[k - 1], b = sorted[k];
      if (a.weight !== b.weight || a.rir === null || b.rir === null || b.rest_min === null) continue;
      setPairs.push({ day: b.day, exercise: b.exercise, rest: Number(b.rest_min), drop: (a.reps + Number(a.rir)) - (b.reps + Number(b.rir)) });
    }
  }
  return { series, perf, trainingDays, starts, setPairs, weekdayOf: memo(weekday), dayBefore: memo((day) => addDays(day, -1)) };
}
type Prepared = ReturnType<typeof prepare>;

/** Every test, on the data through `d`. */
function runTests(i: ScanInput, pr: Prepared, d: string, shuffles: number): Raw[] {
  const S = T.scan, upTo = <X extends { day: string }>(xs: X[]) => xs.filter((x) => x.day <= d);
  const isSession = (day: string) => i.schedule.has(pr.weekdayOf(day));
  const dayBefore = pr.dayBefore;
  // The 121 days after `d`, made once a run and only if a test is still waiting for data.
  let days: string[] | null = null;
  const ahead = () => (days ??= Array.from({ length: 121 }, (_, k) => addDays(d, k + 1)));
  const out: Raw[] = [];
  const minDiff = (m: string) => S.minDiff[m] ?? 0;

  // --- shift: the last 7 days vs the days before them, since day one
  for (const [key, m] of Object.entries(METRICS)) {
    const pts = upTo(pr.series[key] ?? []);
    if (key === "hrv" && !pts.length) continue;
    const from = addDays(d, -(S.recentDays - 1));
    const recent = pts.filter((p) => p.day >= from), before = pts.filter((p) => p.day < from);
    const sess = m.per === "session";
    const recentNeed = sess ? 3 : S.shiftRecentMin, beforeNeed = sess ? 5 : S.shiftBeforeMin;
    const recentLead = sess ? 2 : 3, beforeLead = sess ? 3 : 4;
    const n = recent.length + before.length;
    const enough = recent.length >= recentNeed && before.length >= beforeNeed;
    const base = { key: `shift:${key}`, family: "shift" as const, label: `${m.label}: last 7 days vs before`, n, need: recentNeed + beforeNeed,
      canRun: recent.length >= recentLead && before.length >= beforeLead, ready: enough, effectKind: "d" as const, covers: m.covers };
    const counts = sess ? isSession : () => true;
    const callOn = enough ? null : morningWhen(ahead, [{ have: before.length, need: beforeNeed, counts }, { have: recent.length, need: recentNeed, counts }]);
    if (recent.length < recentLead || before.length < beforeLead) {
      out.push({ ...base, effect: null, p: null, big: false, line: `${m.label}: too early, needs ${recentNeed} ${UNIT[m.per]} in the last 7 days and ${beforeNeed} before (have ${recent.length} and ${before.length})`, refs: [], callOn });
      continue;
    }
    const g = groups(before.map((p) => p.v), recent.map((p) => p.v));
    const diff = (g.hm ?? 0) - (g.lm ?? 0);
    out.push({ ...base, effect: g.d, p: permutationP(g.low, g.high, shuffles, T.scan.stopHits), big: Math.abs(diff) >= minDiff(key),
      line: `${m.label}: the last 7 days averaged ${m.fmt(g.hm as number)} vs ${m.fmt(g.lm as number)} before (since ${dayLabel(i.dayOne)}), ${m.diff(diff)} ${diff >= 0 ? m.up : m.down} (n = ${recent.length} vs ${before.length} ${UNIT[m.per]})`,
      refs: newest(recent.map((p) => p.day)), callOn });
  }

  // --- drift: a slow trend since day one
  for (const key of DRIFTS) {
    const m = METRICS[key], pts = upTo(pr.series[key] ?? []);
    const need = m.per === "session" ? 8 : S.driftMin, leadMin = m.per === "session" ? 6 : 10;
    const base = { key: `drift:${key}`, family: "drift" as const, label: `${m.label}: trend since day one`, n: pts.length, need,
      canRun: pts.length >= leadMin, ready: pts.length >= need, effectKind: "tau" as const, covers: m.covers };
    const callOn = pts.length >= need ? null : morningWhen(ahead, [{ have: pts.length, need, counts: m.per === "session" ? isSession : () => true }]);
    if (pts.length < leadMin) {
      out.push({ ...base, effect: null, p: null, big: false, line: `${m.label} trend: too early, needs ${need} ${UNIT[m.per]} (have ${pts.length})`, refs: [], callOn });
      continue;
    }
    const sorted = [...pts].sort((a, b) => (a.day < b.day ? -1 : 1));
    const t0 = Date.parse(`${i.dayOne}T12:00:00Z`);
    const xy = sorted.map((p) => ({ t: (Date.parse(`${p.day}T12:00:00Z`) - t0) / 864e5, y: p.v }));
    const mk = mannKendall(sorted.map((p) => p.v));
    const slope = theilSen(xy);
    const span = xy.length ? xy[xy.length - 1].t - xy[0].t : 0;
    const total = slope === null ? 0 : slope * span;
    const perWeek = slope === null ? 0 : slope * 7;
    out.push({ ...base, effect: mk ? Math.round(mk.tau * 100) / 100 : null, p: mk?.p ?? null, big: Math.abs(total) >= minDiff(key),
      line: `${m.label}: ${total >= 0 ? m.up : m.down} by ${m.diff(total)} over ${Math.round(span)} days since ${dayLabel(i.dayOne)} (Theil-Sen slope, about ${m.diff(perWeek)} a week; n = ${pts.length} ${UNIT[m.per]}, Kendall tau ${mk ? r2(mk.tau) : "n/a"})`,
      refs: newest(sorted.map((p) => p.day)), callOn });
  }

  // --- before: what came before a session vs its performance (pairings coach.patterns doesn't test)
  const perf = upTo(pr.perf);
  const valOn = (key: string) => new Map(upTo(pr.series[key] ?? []).map((p) => [p.day, p.v]));
  const steps = valOn("steps"), protein = valOn("protein"), caffeine = valOn("caffeine"), hrv = valOn("hrv");
  const sessionDays = pr.trainingDays.filter((x) => x <= d);
  const prevSession = (day: string) => { let p: string | null = null; for (const s of sessionDays) { if (s < day) p = s; else break; } return p; };
  const drivers: { key: string; label: string; x: (day: string) => number | undefined; fmt: (v: number) => string; hi: string; lo: string; skipEmpty?: boolean }[] = [
    { key: "steps", label: "Steps the day before a session", x: (day) => steps.get(dayBefore(day)), fmt: r0, hi: "more steps", lo: "fewer" },
    { key: "protein", label: "Protein the day before a session", x: (day) => protein.get(dayBefore(day)), fmt: (v) => `${Math.round(v)} g`, hi: "more protein", lo: "less" },
    { key: "start", label: "Time of day you start", x: (day) => pr.starts.get(day), fmt: clock, hi: "later starts", lo: "earlier ones" },
    { key: "rest_days", label: "Rest days before a session", x: (day) => { const p = prevSession(day); return p ? Math.round((Date.parse(`${day}T12:00:00Z`) - Date.parse(`${p}T12:00:00Z`)) / 864e5) - 1 : undefined; }, fmt: (v) => `${Math.round(v)}`, hi: "more rest days", lo: "fewer" },
    { key: "caffeine", label: "Caffeine on the day of a session", x: (day) => caffeine.get(day), fmt: (v) => `${Math.round(v)} mg`, hi: "more caffeine", lo: "less" },
    { key: "hrv", label: "HRV the morning of a session", x: (day) => hrv.get(day), fmt: (v) => `${Math.round(v)} ms`, hi: "higher HRV", lo: "lower", skipEmpty: true },
  ];
  for (const dr of drivers) {
    const pairs = perf.flatMap((p) => { const x = dr.x(p.day); return x === undefined || !Number.isFinite(x) ? [] : [{ day: p.day, x, y: p.v }]; });
    if (dr.skipEmpty && !pairs.length) continue;
    const base = { key: `before:${dr.key}`, family: "before" as const, label: `${dr.label} → how its lifts moved`, n: pairs.length, need: S.pairNeed,
      canRun: pairs.length >= S.pairLeadMin, ready: pairs.length >= S.pairNeed, effectKind: "rho" as const, covers: [] as string[] };
    const callOn = pairs.length >= S.pairNeed ? null : morningWhen(ahead, [{ have: pairs.length, need: S.pairNeed, counts: isSession }]);
    if (pairs.length < S.pairLeadMin) {
      out.push({ ...base, effect: null, p: null, big: false, line: `${dr.label}: too early, needs ${S.pairNeed} sessions with it (have ${pairs.length})`, refs: [], callOn });
      continue;
    }
    const c = rankCorrP(pairs.map((p) => p.x), pairs.map((p) => p.y), shuffles);
    const med = median(pairs.map((p) => p.x)) as number;
    const lo = pairs.filter((p) => p.x < med).map((p) => p.y), hi = pairs.filter((p) => p.x >= med).map((p) => p.y);
    const lm = mean(lo), hm = mean(hi);
    const ok = c !== null && lm !== null && hm !== null;
    out.push({ ...base, effect: c?.rho ?? null, p: c?.p ?? null, big: ok && Math.abs((hm as number) - (lm as number)) >= minDiff("perf"),
      line: ok ? `${dr.label}: with ${dr.hi} (${dr.fmt(med)} or more), lifts moved ${signed(hm as number)} vs ${signed(lm as number)} with ${dr.lo} (avg e1RM change per lift; n = ${pairs.length} sessions, rho ${r2(c!.rho)})`
        : `${dr.label}: no spread to compare yet (n = ${pairs.length} sessions)`,
      refs: newest(pairs.map((p) => p.day)), callOn });
  }

  // --- after: a training day vs a rest day, that night and the next morning
  const trained = new Set(sessionDays);
  const afterTests: { key: string; metric: string; label: string; what: string }[] = [
    { key: "sleep_h", metric: "sleep_h", label: "Sleep the night after a training day", what: "the night after a rest day" },
    { key: "bedtime", metric: "bedtime", label: "Bedtime after a training day", what: "after a rest day" },
    { key: "rhr", metric: "rhr", label: "Resting HR the day after a training day", what: "the day after a rest day" },
  ];
  for (const t of afterTests) {
    const m = METRICS[t.metric];
    // A night or a morning belongs to its wake day; the day before it is the one that was (or wasn't) a training day.
    const pts = upTo(pr.series[t.metric] ?? []).filter((p) => dayBefore(p.day) >= i.dayOne);
    const tr = pts.filter((p) => trained.has(dayBefore(p.day))), rest = pts.filter((p) => !trained.has(dayBefore(p.day)));
    out.push(groupTest({ key: `after:${t.key}`, family: "after", label: `${t.label} vs a rest day`, m, metricKey: t.metric, a: tr, b: rest, ahead, shuffles,
      sentence: (am, bm, diff) => `${t.label}: ${m.fmt(am)} vs ${m.fmt(bm)} ${t.what}, ${m.diff(diff)} ${diff >= 0 ? m.up : m.down} (n = ${tr.length} vs ${rest.length} ${UNIT[m.per]})`,
      // A scheduled lift day makes its next morning a training-side point; any other day a rest-side one.
      countsA: (day) => isSession(dayBefore(day)), countsB: (day) => !isSession(dayBefore(day)) }));
  }

  // --- week: weekends vs weekdays (a night is the evening's: Friday and Saturday nights are the weekend)
  const weekTests: { key: string; label: string; byEvening: boolean }[] = [
    { key: "sleep_h", label: "Sleep on weekend nights (Fri, Sat)", byEvening: true },
    { key: "bedtime", label: "Bedtime on weekend nights (Fri, Sat)", byEvening: true },
    { key: "protein", label: "Protein on weekends", byEvening: false },
    { key: "steps", label: "Steps on weekends", byEvening: false },
  ];
  for (const t of weekTests) {
    const m = METRICS[t.key];
    const wk = (day: string) => { const w = pr.weekdayOf(t.byEvening ? dayBefore(day) : day); return t.byEvening ? w === 5 || w === 6 : w === 0 || w === 6; };
    const pts = upTo(pr.series[t.key] ?? []);
    const a = pts.filter((p) => wk(p.day)), b = pts.filter((p) => !wk(p.day));
    out.push(groupTest({ key: `week:${t.key}`, family: "week", label: `${t.label} vs ${t.byEvening ? "other nights" : "weekdays"}`, m, metricKey: t.key, a, b, ahead, shuffles,
      sentence: (am, bm, diff) => `${t.label}: ${m.fmt(am)} vs ${m.fmt(bm)} ${t.byEvening ? "on other nights" : "on weekdays"}, ${m.diff(diff)} ${diff >= 0 ? m.up : m.down} (n = ${a.length} vs ${b.length} ${UNIT[m.per]})`,
      countsA: wk, countsB: (day) => !wk(day) }));
  }

  // --- set: rest before a set vs the reps (counting RIR) lost from the set before, within each lift
  {
    const pairs = upTo(pr.setPairs);
    const byLift = new Map<string, typeof pairs>();
    for (const p of pairs) byLift.set(p.exercise, [...(byLift.get(p.exercise) ?? []), p]);
    const centered = [...byLift.values()].filter((xs) => xs.length >= 3).flatMap((xs) => {
      const mr = median(xs.map((x) => x.rest)) as number, md = mean(xs.map((x) => x.drop)) as number;
      return xs.map((x) => ({ ...x, cx: x.rest - mr, cy: x.drop - md }));
    });
    const lifts = new Set(centered.map((x) => x.exercise)).size;
    const base = { key: "set:rest_drop", family: "set" as const, label: "Rest before a set → reps lost from the set before", n: centered.length, need: S.setPairNeed,
      canRun: centered.length >= S.setPairLeadMin, ready: centered.length >= S.setPairNeed, effectKind: "rho" as const, covers: [] as string[] };
    const perSession = sessionDays.length ? Math.max(1, centered.length / sessionDays.length) : 1;
    const sessionsNeeded = Math.ceil(Math.max(0, S.setPairNeed - centered.length) / perSession);
    const callOn = centered.length >= S.setPairNeed ? null : morningWhen(ahead, [{ have: 0, need: Math.max(1, sessionsNeeded), counts: isSession }]);
    if (centered.length < S.setPairLeadMin) {
      out.push({ ...base, effect: null, p: null, big: false, line: `Rest vs reps lost: too early, needs ${S.setPairNeed} same-weight set pairs with rest and RIR logged (have ${centered.length})`, refs: [], callOn });
    } else {
      const c = rankCorrP(centered.map((x) => x.cx), centered.map((x) => x.cy), shuffles);
      const longer = centered.filter((x) => x.cx > 0).map((x) => x.drop), shorter = centered.filter((x) => x.cx < 0).map((x) => x.drop);
      const lm = mean(longer), sm = mean(shorter);
      const ok = c !== null && lm !== null && sm !== null;
      out.push({ ...base, effect: c?.rho ?? null, p: c?.p ?? null, big: ok && Math.abs((lm as number) - (sm as number)) >= minDiff("drop"),
        line: ok ? `Rest vs reps lost: after a longer rest than that lift's usual, the next set lost ${r1(lm as number)} reps (counting RIR) vs ${r1(sm as number)} after a shorter one (n = ${centered.length} same-weight set pairs over ${lifts} lifts, rho ${r2(c!.rho)})`
          : `Rest vs reps lost: rest doesn't vary enough within a lift to compare yet (n = ${centered.length} set pairs)`,
        refs: newest(centered.map((x) => x.day)), callOn });
    }
  }
  return out;
}

const r2 = (x: number) => (Math.round(x * 100) / 100).toFixed(2);

/** Two groups of a metric (training vs rest days, weekends vs weekdays): permutation p and d. */
function groupTest(o: {
  key: string; family: ScanFamily; label: string; m: Metric; metricKey: string; a: Pt[]; b: Pt[]; ahead: () => string[]; shuffles: number;
  sentence: (am: number, bm: number, diff: number) => string; countsA: (day: string) => boolean; countsB: (day: string) => boolean;
}): Raw {
  const S = T.scan, n = o.a.length + o.b.length;
  const enough = o.a.length >= S.groupNeed && o.b.length >= S.groupNeed;
  const base = { key: o.key, family: o.family, label: o.label, n, need: 2 * S.groupNeed,
    canRun: o.a.length >= S.groupLeadMin && o.b.length >= S.groupLeadMin, ready: enough, effectKind: "d" as const, covers: o.m.covers };
  const callOn = enough ? null : morningWhen(o.ahead, [{ have: o.a.length, need: S.groupNeed, counts: o.countsA }, { have: o.b.length, need: S.groupNeed, counts: o.countsB }]);
  if (o.a.length < S.groupLeadMin || o.b.length < S.groupLeadMin) {
    return { ...base, effect: null, p: null, big: false, line: `${o.label}: too early, needs ${S.groupNeed} ${UNIT[o.m.per]} on each side (have ${o.a.length} and ${o.b.length})`, refs: [], callOn };
  }
  const g = groups(o.b.map((p) => p.v), o.a.map((p) => p.v));
  const diff = (g.hm as number) - (g.lm as number);
  return { ...base, effect: g.d, p: permutationP(g.low, g.high, o.shuffles, T.scan.stopHits), big: Math.abs(diff) >= (S.minDiff[o.metricKey] ?? 0),
    line: o.sentence(g.hm as number, g.lm as number, diff), refs: newest(o.a.map((p) => p.day)), callOn };
}

const EFFECT_MIN: Record<ScanItem["effectKind"], () => number> = { d: () => T.scan.minD, rho: () => T.scan.minRho, tau: () => T.scan.minTau };

/** Correct the family together and give every test its status. */
function judgeAll(raw: Raw[]): { r: Raw; status: ScanStatus; q: number | null }[] {
  const qs = benjaminiHochberg(raw.map((r) => (r.canRun ? r.p : null)));
  return raw.map((r, k) => {
    const q = qs[k];
    if (!r.canRun) return { r, status: "waiting" as const, q };
    if (r.p === null) return { r, status: "quiet" as const, q };
    const effectOk = r.effect !== null && Math.abs(r.effect) >= EFFECT_MIN[r.effectKind]();
    if (r.ready && q !== null && q <= T.scan.findQ && effectOk && r.big) return { r, status: "finding" as const, q };
    if (r.p < T.scan.leadP && effectOk && r.big) return { r, status: "lead" as const, q };
    return { r, status: "quiet" as const, q };
  });
}

const round3 = (x: number | null) => (x === null ? null : Math.round(x * 1000) / 1000);

export function discoveryScan(i: ScanInput): DiscoveryScan {
  const pr = prepare(i);
  const today = judgeAll(runTests(i, pr, i.through, T.scan.shuffles));
  // Date each finding: walk back day by day while it stays a finding (cheaper shuffles: this only dates it).
  const since = new Map<string, string>();
  let open = new Set(today.filter((x) => x.status === "finding").map((x) => x.r.key));
  for (const k of open) since.set(k, i.through);
  for (let back = 1; back < T.scan.sinceDays && open.size; back++) {
    const d = addDays(i.through, -back);
    if (d < i.dayOne) break;
    const then = new Map(judgeAll(runTests(i, pr, d, Math.round(T.scan.shuffles / 4))).map((x) => [x.r.key, x.status]));
    open = new Set([...open].filter((k) => then.get(k) === "finding"));
    for (const k of open) since.set(k, d);
  }
  const item = ({ r, status, q }: (typeof today)[number]): ScanItem => ({
    key: r.key, family: r.family, label: r.label, status, n: r.n, need: r.need, effect: r.effect, effectKind: r.effectKind,
    p: round3(r.p), q: round3(q), line: r.line,
    confidence: status === "finding" ? (q !== null && q <= 0.01 && r.n >= 2 * r.need ? "high" : "medium") : status === "lead" ? "low" : null,
    callOn: status === "lead" || status === "waiting" ? r.callOn : null,
    since: status === "finding" ? since.get(r.key) ?? i.through : null,
    // Only a level (shift, drift) restates a detector flag; a relationship (after training, weekends) is new even when the level is flagged.
    covered: (status === "finding" || status === "lead") && (r.family === "shift" || r.family === "drift")
      ? i.firing.find((f) => r.covers.some((c) => f === c || f.startsWith(`${c}:`))) ?? null : null,
    refs: r.refs.map((id) => ({ kind: "day" as const, id })),
  });
  const items = today.map(item);
  const findings = items.filter((x) => x.status === "finding").sort((a, b) => (a.q ?? 1) - (b.q ?? 1));
  const leads = items.filter((x) => x.status === "lead").sort((a, b) => (a.p ?? 1) - (b.p ?? 1));
  const quiet = items.filter((x) => x.status === "quiet").map(({ key, label, n, need, p }) => ({ key, label, n, need, p }));
  const waiting = items.filter((x) => x.status === "waiting").map(({ key, label, n, need, callOn }) => ({ key, label, n, need, callOn }));
  const checked = findings.length + leads.length + quiet.length;
  const plural = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  const line = `Tested ${plural(checked, "thing", "things")} in your data since ${dayLabel(i.dayOne)}: ${plural(findings.length, "finding", "findings")}, `
    + `${plural(leads.length, "lead", "leads")} that could be chance, ${quiet.length} quiet${waiting.length ? `; ${waiting.length} wait for data` : ""}.`;
  return { through: i.through, checked, findings, leads, quiet, waiting, line };
}

/**
 * How the coach's own findings landed with the lifter (coach_notices, last 30 days): raised, already known, wrong,
 * by area. The coach reads it so it stops raising the kind of thing the lifter already knows.
 */
export function noticeRecord(notices: { area: string; feedback: string | null }[]) {
  const byArea: Record<string, { raised: number; known: number; wrong: number }> = {};
  for (const n of notices) {
    const a = (byArea[n.area] ??= { raised: 0, known: 0, wrong: 0 });
    a.raised++;
    if (n.feedback === "known") a.known++;
    if (n.feedback === "wrong") a.wrong++;
  }
  const raised = notices.length, known = notices.filter((n) => n.feedback === "known").length, wrong = notices.filter((n) => n.feedback === "wrong").length;
  const worst = Object.entries(byArea).filter(([, v]) => v.known + v.wrong > 0).sort((a, b) => (b[1].known + b[1].wrong) / b[1].raised - (a[1].known + a[1].wrong) / a[1].raised || b[1].raised - a[1].raised)[0];
  const pct = (k: number) => (raised ? Math.round((k / raised) * 100) : 0);
  const line = raised
    ? `Your findings, last 30 days: ${raised} raised, ${known} already known (${pct(known)}%), ${wrong} marked wrong`
      + (worst ? `; known or wrong most in ${worst[0]} (${worst[1].known + worst[1].wrong} of ${worst[1].raised})` : "")
    : "No findings of your own in the last 30 days";
  return { raised, known, wrong, byArea, line };
}
