/**
 * Today's call (ADR-046): one action for today, the number behind it and the date we'll know if it
 * worked. Computed in code from the detector layer, so Today has a call with or without a coach run.
 * Stored once per call (`coach_calls`, by the ingest schedule and the analysis submit) and scored on its
 * check date by the shared evaluator (`judge` in detectors/evaluate.ts). "Too early" never counts as a win.
 *
 * The ladder: a safety flag; else the top-ranked insight flag (never a logging reminder or a data gap);
 * else "Run the plan" with what we're waiting on.
 */
import { addDays, dayLabel } from "../time";
import { T } from "./detectors/config";
import { CAP_WAIT_DAYS, capSessions, isCapCall, judge, measure, type CallResult, type Judged } from "./detectors/evaluate";
import { nextDateFor } from "./detectors/util";
import type { DetectorInput, Flag } from "./detectors/types";
import { prExposures, type LiftSummary } from "./lifts";
import type { SessionPlan } from "./plan";
import type { Gate } from "./types";
import type { WeightTrend } from "./weight";

export interface Call {
  day: string;
  kind: "safety" | "flag" | "run_plan";
  key: string;
  action: string;
  number: string | null;
  metric: string | null;
  direction: "up" | "down" | null;
  baseline: number | null;
  check_on: string;
  /** Run the plan: what we're waiting on, one short line each. */
  waiting: string[];
  /** Set when the coach's focus chose this call (ADR-052); stored in the row's note so a later rebuild keeps it. */
  source?: "coach";
}

/** The note a coach-chosen call carries until it is scored. */
export const COACH_FOCUS_NOTE = "Set by the coach's focus";

export interface CallRow {
  id: string; day: string; kind: string; key: string; action: string; number: string | null;
  metric: string | null; direction: "up" | "down" | null; baseline: number | null; check_on: string;
  result: CallResult | null; before: number | null; after: number | null; note: string | null; evaluated_on: string | null;
}

/** The metric a flag should move, when the flag itself doesn't carry one. */
export function flagMetric(f: Flag): { metric: string; direction: "up" | "down" } | null {
  if (f.proposal?.metric && f.proposal.direction) return { metric: f.proposal.metric, direction: f.proposal.direction };
  const [head, ...rest] = f.key.split(":");
  const tail = rest.join(":");
  if ((head === "stall" || head === "regression" || head === "progression") && tail) return { metric: `e1rm:${tail}`, direction: "up" };
  if (f.key === "sleep:short") return { metric: "sleep_total_hr", direction: "up" };
  if (f.key === "sleep:late") return { metric: "bedtime_min", direction: "down" };
  if (f.key === "rhr_high") return { metric: "resting_heart_rate", direction: "down" };
  if (f.key === "protein") return { metric: "protein", direction: "up" };
  if (head === "anomaly" && rest.length === 2) return { metric: rest[0], direction: rest[1] === "up" ? "down" : "up" };
  return null;
}

/** Days until a call on this metric can be judged. */
export function checkDays(metric: string | null): number {
  const d = T.call.checkDays;
  if (!metric) return d.other;
  if (metric.startsWith("e1rm:")) return d.e1rm;
  return (d as Record<string, number>)[metric] ?? d.other;
}

const CHORE = /^(gap:|partial_log|goal:|skips:)/;
/** A flag that can be a call: never a reminder, a data gap or a logging chore. */
export const callableFlag = (f: Flag) => f.kind !== "reminder" && f.area !== "data" && !CHORE.test(f.key);
/** Held back only for display (shown in the last week and not worse, or over the cap): still eligible to be the call. */
const DISPLAY_HELD = /^shown .*; not worse$|^over the \d+-flag cap$/;
export function callPool(flags: Flag[], held: { flag: Flag; reason: string }[]): Flag[] {
  return [...flags, ...held.filter((h) => DISPLAY_HELD.test(h.reason) && !flags.some((g) => g.key === h.flag.key)).map((h) => h.flag)];
}
/** Whether the coach's focus_key names a flag the call can take (ADR-052). */
export const focusKeyOk = (key: string, flags: Flag[], held: { flag: Flag; reason: string }[]) =>
  key === "run_plan" || callPool(flags, held).some((f) => f.key === key && callableFlag(f));

/** What "Run the plan" is waiting on: the weight verdict and other gates still filling, with dates where we can say. */
export function waitingOn(through: string, weight: WeightTrend, unlocks: Gate[]): string[] {
  const out: string[] = [];
  if (!weight.gate.ready) {
    const days = Math.max(0, T.weightTrend.minDays - weight.daysSinceDayOne);
    const ins = Math.max(0, T.weightTrend.minWeighIns - weight.weighIns);
    out.push(`Weight verdict: ${dayLabel(addDays(through, Math.max(days, ins) + 1))} at the earliest (${ins} more weigh-in${ins === 1 ? "" : "s"})`);
  }
  for (const g of unlocks) {
    if (g.ready || g.key === "weight_trend" || !["strength_trends", "next_session"].includes(g.key)) continue;
    out.push(`${g.label}: ${g.need - g.have} more ${g.unit}`);
  }
  return out.slice(0, 3);
}

/**
 * `all`: every flag that fired today, shown or held back (rank holds a flag shown in the last week). A stored
 * call still before its check date whose flag still fires stays the call, so a call isn't swapped daily.
 */
export function makeCall(x: { today: string; through: string; flags: Flag[]; all?: Flag[]; held?: { flag: Flag; reason: string }[]; focusKey?: string | null; focus?: CoachFocus | null; rows?: CallRow[]; plan: SessionPlan; weight: WeightTrend; unlocks: Gate[]; input: DetectorInput;
  progress?: { read: string | null; up: number; down: number } | null }): Call {
  const callable = callableFlag;
  // The newest stored call still running: a run_plan one (the coach's or not) holds until its check date too.
  // A safety call whose flag stopped firing is over (ADR-071): the call it replaced, still running, is back.
  const open = (x.rows ?? []).filter((r) => r.day < x.today && r.check_on >= x.today && !(r.kind === "safety" && !x.flags.some((f) => f.key === r.key)))
    .sort((a, b) => (a.day < b.day ? 1 : -1))[0];
  // Shown flags plus the ones held back only for display (shown in the last week and not worse, or over the cap): those can
  // still be the call. Flags the owner set aside ("Knew this", "Coach is right", a decided change) never are.
  const pool = callPool(x.flags, x.held ?? []);
  const still = open && open.kind !== "run_plan" ? pool.find((f) => f.key === open.key && callable(f)) : undefined;
  // A call the coach's focus chose holds until its check date (unless safety or a new coach focus beats it).
  const coachHolds = !!open && open.note === COACH_FOCUS_NOTE && !x.focusKey && !x.focus;
  const safety = x.flags.find((f) => f.severity === "safety");
  if (!safety && x.focus) return focusCall(x.focus, x.today, x.input);
  if (!safety && coachHolds && open) return { ...open, kind: open.kind as Call["kind"], waiting: [], source: "coach" };
  // The coach's own focus, when it names a flag (the submit, ADR-052), beats the computed ladder; "run_plan" means none.
  const coachPick = x.focusKey ? pool.find((f) => f.key === x.focusKey && callable(f)) : undefined;
  const pick = safety ?? coachPick ?? (x.focusKey === "run_plan" ? undefined : still ?? focusPick(pool.filter(callable), x.weight,
    recoveryCosts({ progress: x.progress, flags: x.all ?? x.flags, patterns: x.input.patterns })));
  if (pick) return { ...flagCall(pick, x.today, x.input), ...(coachPick && pick === coachPick ? { source: "coach" as const } : {}) };
  const p = x.plan;
  const add = p.exercises.filter((e) => e.status === "add_weight").length;
  const action = p.day_name ? `Run the plan: ${p.day_name}${p.dueDate ? ` on ${dayLabel(p.dueDate)}` : ""}` : "Run the plan";
  return {
    day: x.today, kind: "run_plan", key: "run_plan", action,
    number: p.day_name ? `${p.exercises.length} lift${p.exercises.length === 1 ? "" : "s"}${add ? `, ${add} add weight` : ""}` : null,
    metric: null, direction: null, baseline: null, check_on: addDays(x.today, T.call.runPlanDays),
    waiting: waitingOn(x.through, x.weight, x.unlocks),
    ...(x.focusKey === "run_plan" ? { source: "coach" as const } : {}),
  };
}

/**
 * The focus ladder, the same one the coach walks (analysis/INSTRUCTIONS.md): the surplus (only once the weight
 * verdict is below or above), progression problems, recovery inputs, then everything else in rank order.
 * One focus everywhere: Today's call, Coach and the note name the same thing.
 */
export const LADDER: { rung: string; match: (f: Flag) => boolean }[] = [
  { rung: "surplus", match: (f) => f.key === "weight_rate" },
  { rung: "progression", match: (f) => /^(stall|regression|deload|fatigue|probe|limiter_coverage|coverage):?/.test(f.key) },
  { rung: "recovery", match: (f) => f.key === "sleep:short" || f.key === "sleep:late" || f.key === "rhr_high" },
];
/** A positive flag (a lift progressing, a load moved for you) is news, never the thing holding progress back. */
const NOT_A_PROBLEM = /^(progression|load_up|load_down|add):/;

/**
 * Whether recovery is costing something (the owner, 2026-12-12; INSTRUCTIONS rung 4): the program isn't clearly
 * working (`read` unclear or going backwards; with no read yet, as many lifts down as up), a fatigue or vitals
 * flag fired, or a confirmed or leaning pattern ties sleep, bedtime or resting HR to sessions. Otherwise a sleep
 * gap is a line, not the call.
 */
export function recoveryCosts(x: { progress?: { read: string | null; up: number; down: number } | null; flags: Flag[]; patterns?: { key: string; status: string | null }[] }): boolean {
  if (x.flags.some((f) => f.key === "fatigue" || f.key === "fatigue_watch" || f.key === "rhr_high")) return true;
  if ((x.patterns ?? []).some((p) => !!p.status && /^(sleep|bedtime|rhr)_performance$/.test(p.key))) return true;
  const p = x.progress;
  if (!p) return true;   // nothing known about the lifts: don't hide recovery
  if (p.read === "unclear" || p.read === "going_backwards") return true;
  return p.read === null && p.down >= p.up;
}
const SLEEP_FLAG = (f: Flag) => f.key === "sleep:short" || f.key === "sleep:late";

export function focusPick(flags: Flag[], weight: WeightTrend, costs = true): Flag | undefined {
  // A sleep flag while recovery costs nothing is a line, never the call (nor the fallback).
  const problems = flags.filter((f) => !NOT_A_PROBLEM.test(f.key) && (costs || !SLEEP_FLAG(f)));
  const surplusOpen = weight.verdict === "below" || weight.verdict === "above";
  for (const r of LADDER) {
    if (r.rung === "surplus" && !surplusOpen) continue;
    const hit = problems.find(r.match);
    if (hit) return hit;
  }
  return problems.find((f) => !LADDER[0].match(f));
}

/** The metrics a coach focus can be scored on (the same ones `measure` reads). */
export const FOCUS_METRICS = ["sleep_total_hr", "bedtime_min", "resting_heart_rate", "protein", "step_count"];
export const focusMetricOk = (m: unknown): m is string => typeof m === "string" && (FOCUS_METRICS.includes(m) || /^e1rm:.{1,80}$/.test(m));
/** The coach's own focus when no flag carries it (ADR-052): what to do, the metric it should move and which way. */
export interface CoachFocus { action: string; number: string | null; metric: string; direction: "up" | "down" }

export function focusCall(f: CoachFocus, today: string, input: DetectorInput): Call {
  const from = addDays(today, -1);
  const baseline = measure(input, f.metric, addDays(from, -28), from).value;
  // The number Today shows is the code's (the 28-day value it is scored against); the coach's own text only when there is none.
  return {
    day: today, kind: "flag", key: `coach:${f.metric}`, action: f.action.slice(0, 300),
    number: baseline !== null ? `Last 28 days: ${fmtCallValue(f.metric, baseline)}` : f.number?.slice(0, 300) ?? null,
    metric: f.metric, direction: f.direction, baseline,
    check_on: addDays(today, checkDays(f.metric)), waiting: [], source: "coach",
  };
}

/** A flag as a call: its action, the metric it should move, the 28-day baseline and the check date. */
export function flagCall(pick: Flag, today: string, input: DetectorInput): Call {
  const m = pick.severity === "safety" ? null : flagMetric(pick);
  const from = addDays(today, -1);
  return {
    day: today, kind: pick.severity === "safety" ? "safety" : "flag", key: pick.key,
    action: pick.action.slice(0, 300), number: pick.title.slice(0, 300),
    metric: m?.metric ?? null, direction: m?.direction ?? null,
    baseline: m ? measure(input, m.metric, addDays(from, -28), from).value : null,
    check_on: isCapCall(pick.key) ? capCheckOn(input, today) : addDays(today, checkDays(m?.metric ?? null)), waiting: [],
  };
}

/**
 * When a 0-RIR safety call is known (ADR-071): the morning after the last capped lift's next session (a session
 * already logged since `day` counts; else the split's next date for its day type). Without a split, 21 days.
 */
export function capCheckOn(i: DetectorInput, day: string): string {
  const dates = capSessions(i, day).map((s) => {
    if (s.day) return s.day;
    const type = i.lifts.get(s.lift)?.last?.day_name;
    return type && i.schedule?.size ? nextDateFor(i.schedule, type, i.today) : null;
  });
  if (!dates.length || dates.some((d) => d === null)) return addDays(day, CAP_WAIT_DAYS);
  return addDays((dates as string[]).sort().at(-1)!, 1);
}

/** The commitment kind that scores each call metric. */
const KIND_FOR: Record<string, string> = { bedtime_min: "bedtime", sleep_total_hr: "sleep", step_count: "steps", protein: "protein" };

/**
 * Commitments the call depends on (ADR-052), with their running score from data: "2 of 3 nights in bed by
 * 00:00 so far (needs 5 of 7)". Only open ones not yet due whose data kind matches the call's metric.
 */
export function runningCommitments(call: Pick<Call, "metric" | "key">, open: { id: string; text: string; check_on: string }[],
  evidence: Record<string, { kind: string; hit: number; counted: number; need: number; days: number; line: string; firstArrives?: string }>, today: string) {
  const want = call.metric ? KIND_FOR[call.metric] : call.key === "sleep:late" ? "bedtime" : call.key === "sleep:short" ? "sleep" : undefined;
  if (!want) return [];
  return open.filter((c) => c.check_on > today && evidence[c.id]?.kind === want).map((c) => {
    const e = evidence[c.id];
    const label = e.line.replace(/^Your data says \d+ of \d+ /, "").replace(/ \(needs \d+\)$/, "");
    return { id: c.id, text: c.text, check_on: c.check_on,
      line: e.counted ? `${e.hit} of ${e.counted} ${label} so far (needs ${e.need} of ${e.days})` : `No data yet (needs ${e.need} of ${e.days}${e.firstArrives ? `; the first arrives ${dayLabel(e.firstArrives)}` : ""})` };
  });
}

export interface ScoredCall { call: Call | CallRow; judged: Judged }

/** A stored row's verdict: the stored one once evaluated, else judged now with the same evaluator. */
export function scoreRow(i: DetectorInput, r: CallRow): Judged {
  if (r.result && r.result !== "too_early") return { result: r.result, before: r.before, after: r.after, n: 0, note: r.note ?? "" };
  return judge(i, r);
}

/**
 * What Today shows: the current call (a stored one still running with the same key keeps its own date and
 * check date), the last call before it with its verdict, and the record ("5 of 8 calls worked": worked of
 * worked + didn't; too early and unscored are left out).
 */
export function callView(live: Call, rows: CallRow[], i: DetectorInput) {
  // Up to today: a resumed older call (live.day in the past) still sees the safety call stored after it.
  const upTo = i.today && i.today > live.day ? i.today : live.day;
  const sorted = [...rows].filter((r) => r.day <= upTo).sort((a, b) => (a.day < b.day ? 1 : -1));
  const running = runningRow(live, sorted);
  // Today shows what is stored (the call being scored). The same call keeps its stored dates and measure,
  // with today's wording (a run_plan's next session moves); a different call stored today shows as stored.
  const current: Call = !running ? live
    : running.key === live.key ? { ...live, day: running.day, metric: running.metric, direction: running.direction, baseline: running.baseline, check_on: running.check_on }
    : { ...running, kind: running.kind as Call["kind"], waiting: [] };
  // A cap call is known on the capped lifts' next sessions, whatever date was stored with it (ADR-071).
  if (isCapCall(current.key)) current.check_on = capCheckOn(i, current.day);
  // The call before the current one: a resumed older call's "before" is the safety call that sat on top of it.
  const prev = sorted.find((r) => r !== running) ?? null;
  let worked = 0, scored = 0;
  for (const r of rows) {
    const j = scoreRow(i, r).result;
    if (j === "worked") { worked++; scored++; } else if (j === "didnt") scored++;
  }
  return {
    current, judged: judge(i, current),
    last: prev ? { call: prev, judged: scoreRow(i, prev) } as ScoredCall : null,
    record: { worked, scored, total: rows.length },
    /** The last 10 stored calls (newest first) with their verdicts: Coach > History. */
    history: sorted.slice(0, 10).map((r) => ({ call: r, judged: scoreRow(i, r) }) as ScoredCall),
  };
}

/** The stored call Today is on: today's row, else the newest row with the same key still before its check date. */
function runningRow(live: Call, sorted: CallRow[]): CallRow | null {
  const today = sorted.find((r) => r.day === live.day);
  if (today) return today;
  // A cleared safety call on top doesn't hide the call it replaced (ADR-071).
  const top = sorted.find((r) => !(r.kind === "safety" && r.key !== live.key));
  return top && top.key === live.key && top.check_on >= live.day ? top : null;
}

/** Rows to write for today: insert the live call unless it is still running as a stored one; evaluate rows past their check date. */
export function callWrites(live: Call, rows: CallRow[], i: DetectorInput) {
  const sorted = [...rows].filter((r) => r.day <= live.day).sort((a, b) => (a.day < b.day ? 1 : -1));
  const today = sorted.find((r) => r.day === live.day);
  const running = runningRow(live, sorted);
  const insert = !running ? live : null;
  // A call stored earlier today from less data (before yesterday's file came in) is replaced, once, while unscored.
  // A call the coach's focus chose (ADR-052) is never replaced by a rebuild from the computed ladder.
  // A new safety call always replaces; the coach marking its focus on the same key writes the note.
  const canReplace = !!today && !today.result && (live.source === "coach" || live.kind === "safety" || today.note !== COACH_FOCUS_NOTE);
  const replace = today && canReplace && (today.key !== live.key || (live.source === "coach" && today.note !== COACH_FOCUS_NOTE)) ? { id: today.id, call: live } : null;
  const evaluate = rows.flatMap((r) => {
    if (r.id === replace?.id || (r.result && r.result !== "too_early")) return [];
    const j = judge(i, r);
    return j.result === "too_early" ? [] : [{ id: r.id, judged: j }];
  });
  // A running 0-RIR safety call's check date follows its capped lifts' sessions (ADR-071): when today's read of
  // that date differs from the stored one (it was stored before a session was logged), the row is corrected.
  // Counted from the stored row's own day (a call made today would count from today: a later date).
  const capDue = running && !replace && !running.result && running.kind === "safety" && running.key === live.key && isCapCall(running.key)
    ? capCheckOn(i, running.day) : null;
  const recheck = running && capDue && capDue !== running.check_on ? { id: running.id, check_on: capDue } : null;
  return { insert, replace, evaluate, recheck };
}

/**
 * Wins this week, at most three: PRs, Try numbers met, weight increases earned. A PR on a capped lift made in a
 * session with a working set under the 1 RIR cap is not a win (ADR-086, ADR-088): `underCap` holds
 * `exercise|session_id` for those sessions.
 */
export function winsThisWeek(x: { through: string; dayOne?: string | null; from?: string; max?: number; lifts: LiftSummary[]; plan: SessionPlan; tries?: { exercise: string; day: string; met: number; of: number }[]; underCap?: Set<string> }): string[] {
  const from = x.from ?? addDays(x.through, -6);
  // The Submit summary's PR rule (prExposures): two earlier comparable sessions, rest within the usual.
  // One line per lift (its newest PR this week), newest first: two PRs on one lift don't crowd out another lift.
  const best = new Map<string, { day: string; text: string }>();
  for (const l of x.lifts) for (const e of prExposures(l.exposures, x.dayOne ?? null)) {
    if (e.day < from || e.day > x.through) continue;
    if (x.underCap?.has(`${l.exercise}|${e.session_id}`)) continue;
    const cur = best.get(l.exercise);
    if (!cur || e.day >= cur.day) best.set(l.exercise, { day: e.day, text: `${l.exercise} PR: ${e.bestSet.weight} × ${e.bestSet.reps} (${weekday(e.day)})` });
  }
  const prs = [...best.values()].sort((a, b) => b.day.localeCompare(a.day)).map((p) => p.text);
  const tries = (x.tries ?? []).filter((t) => t.of > 0 && t.met === t.of && t.day >= from && t.day <= x.through)
    .map((t) => `${t.exercise}: Try met, ${t.met} of ${t.of} sets (${weekday(t.day)})`);
  // Earned in a session this week (the plan's basis is the session that earned it).
  const earned = x.plan.exercises.filter((e) => e.status === "add_weight" && (!e.basis || e.basis.day >= from))
    .map((e) => `${e.exercise}: weight up earned${e.targetWeight ? ` (${e.targetWeight} next)` : ""}`);
  return [...prs, ...tries, ...earned].slice(0, x.max ?? 3);
}

const weekday = (day: string) => dayLabel(day).split(" ")[0];

/** A call's before/after in the metric's own unit. */
export function fmtCallValue(metric: string | null, v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "—";
  if (!metric) return String(v);
  if (metric.startsWith("e1rm:")) return `${Math.round(v)} lb e1RM`;
  if (metric.startsWith("sets:")) return `${Math.round(v)} sets / 28 days`;
  if (metric === "sleep_total_hr") return `${v.toFixed(1)} h`;
  if (metric === "bedtime_min") { const m = Math.round(v + 720) % 1440; return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; }
  if (metric === "resting_heart_rate") return `${Math.round(v)} bpm`;
  if (metric === "protein") return `${Math.round(v)} g`;
  if (metric === "weight_body_mass") return `${v.toFixed(1)} lb`;
  if (metric === "step_count") return `${Math.round(v).toLocaleString("en-US")} steps`;
  return String(Math.round(v * 10) / 10);
}
