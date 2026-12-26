/**
 * Commitments priced from your own data (ADR-084). The coach set "in bed by 00:00 on 5 of 7 nights" when 2 of the
 * last 14 nights were in bed by 00:00: at that rate it succeeds about 1 time in 500, and the one before it (23:30,
 * 4 of 6) went 1 of 6 and was marked done anyway. A commitment that can't succeed teaches nothing. Here code prices
 * every commitment the data can score, at the lifter's own recent rate, and finds the step that is within reach.
 *
 * - The rate: hits over the last `T.odds.days` days with data (a night by the day you wake up), pulled half a day toward
 *   a coin flip each way (Jeffreys), so 0 of 14 is unlikely, never impossible. Days are treated as independent.
 * - The chance of a commitment: P(at least `need` of its days hit) at that rate (binomial).
 * - The ladder (bedtime, sleep hours, steps): the goal, then steps toward where the lifter is (10 min later, 0.25 h less,
 *   1,000 steps fewer), until one has at least a `T.odds.stretch` chance of 5 of 7: that one is **the step**. A step is
 *   hard on purpose (about half the days already hit it); the goal stays the goal. As the lifter improves, the rate at
 *   stricter rungs rises and the step moves toward the goal by itself. Protein is priced, never laddered: the diet plan
 *   sets it (ADR-045).
 * - Open commitments: the chance when it was made and the chance to finish now (what is still needed of the days left).
 * - The submit refuses a new commitment under `T.odds.minChance` (lib/analysis/submit route): it names the step instead.
 * Lift commitments are not priced: their target comes from the plan (v7), not from a rate.
 */
import { addDays, eachDay } from "../time";
import { T } from "./detectors/config";
import { bedtimeAfterNoon, commitmentRule, commitmentWindow, dayValues, hits, type CommitmentEvidence, type CommitmentRule, type EvidenceData } from "./commitments";
import type { Commitment, Goals } from "./types";

export type OddsKind = CommitmentRule["kind"];
const KINDS: OddsKind[] = ["bedtime", "sleep", "steps", "protein"];

/** C(n, k) as a float (n is a few weeks of days at most). */
function choose(n: number, k: number): number {
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return r;
}

/** P(X >= k) for X ~ Binomial(n, p). */
export function atLeast(k: number, n: number, p: number): number {
  if (k <= 0) return 1;
  if (k > n) return 0;
  let total = 0;
  for (let i = k; i <= n; i++) total += choose(n, i) * p ** i * (1 - p) ** (n - i);
  return Math.min(1, Math.max(0, total));
}

/** The per-day rate behind every chance: hits over days with data, half a day each way toward a coin flip. */
export const dayRate = (hit: number, counted: number) => (hit + 0.5) / (counted + 1);

/** "0.2%" reads as "under 1%"; the rest as whole percents. */
export function pct(p: number): string {
  if (p >= 0.995) return "over 99%";
  if (p < 0.01) return "under 1%";
  return `${Math.round(p * 100)}%`;
}

/** Each kind's value per day over the last `n` days ending `end` (null: no data that day). */
export interface RecentDays {
  days: string[];
  /** bedtime: sleep start in minutes after noon (00:30 = 750); sleep: hours; steps; protein: grams. */
  values: Record<OddsKind, (number | null)[]>;
}

export function recentDays(d: Pick<EvidenceData, "nights" | "steps" | "protein">, end: string, n = T.odds.days): RecentDays {
  const days = eachDay(addDays(end, -(n - 1)), end);
  const values = {} as RecentDays["values"];
  for (const k of KINDS) {
    const m = dayValues(k, d, days);
    values[k] = days.map((x) => m.get(x) ?? null);
  }
  return { days, values };
}

/** Hits and days with data for a rule over the recent days. */
export function rateOf(rule: Pick<CommitmentRule, "kind" | "threshold">, recent: RecentDays): { hit: number; counted: number } {
  const vs = recent.values[rule.kind].filter((v): v is number => v !== null);
  return { hit: vs.filter((v) => hits(rule, v)).length, counted: vs.length };
}

/** The chance of `need` of `days` hitting at the recent rate; null with too few days of data to say. */
export function chanceOf(rule: Pick<CommitmentRule, "kind" | "threshold">, need: number, days: number, recent: RecentDays) {
  const r = rateOf(rule, recent);
  return { ...r, chance: r.counted >= T.odds.minDays ? atLeast(need, days, dayRate(r.hit, r.counted)) : null };
}

export interface Rung {
  /** "00:30", "7.5", "10000" */
  value: string;
  /** "in bed by 00:30", "7.5 h of sleep", "10,000 steps" */
  label: string;
  /** A target the scorer reads, ready to copy: "In bed by 00:30 on at least 5 of 7 nights". */
  target: string;
  hit: number;
  counted: number;
  /** The chance of 5 of 7 at the recent rate. */
  chance: number;
}

export interface KindOdds {
  kind: OddsKind;
  /** The goal as a rung (null: no goal set, or too few days with data). */
  goal: Rung | null;
  /** The strictest rung with at least `T.odds.stretch` (null: none within reach, or protein). */
  step: Rung | null;
  /** Rungs from the goal to the step (or to the last one tried). */
  rungs: Rung[];
  line: string;
}

export interface CommitmentOdds {
  id: string;
  kind: OddsKind;
  /** The chance when it was made (the 14 days before it); null with too little data. */
  atStart: number | null;
  /** The chance to finish now: what it still needs of the days left, at the recent rate (1 done, 0 missed). */
  now: number | null;
  line: string;
}

export interface Odds {
  need: number;
  window: number;
  /** Days the rates come from. */
  from: string;
  through: string;
  kinds: KindOdds[];
  /** Per open commitment id. */
  open: Record<string, CommitmentOdds>;
  /** The values the rates come from (the submit prices a new commitment from them). */
  recent: RecentDays;
}

const clock = (afterNoon: number) => {
  const m = (afterNoon + 720) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};
const num = (x: number) => Number(x.toFixed(2)).toString();
const cap = (x: string) => x[0].toUpperCase() + x.slice(1);

function rung(kind: OddsKind, threshold: number, recent: RecentDays): Rung | null {
  const { need, window } = T.odds;
  const unit = kind === "bedtime" || kind === "sleep" ? "nights" : "days";
  const label = kind === "bedtime" ? `in bed by ${clock(threshold)}` : kind === "sleep" ? `${num(threshold)} h of sleep`
    : kind === "steps" ? `${threshold.toLocaleString("en-US")} steps` : `${threshold} g protein`;
  const value = kind === "bedtime" ? clock(threshold) : String(threshold);
  const c = chanceOf({ kind, threshold }, need, window, recent);
  if (c.chance === null) return null;
  const target = `${label[0].toUpperCase()}${label.slice(1)} on at least ${need} of ${window} ${unit}`;
  return { value, label, target, hit: c.hit, counted: c.counted, chance: c.chance };
}

/** The goal's threshold for a kind, on the commitment scale (bedtime: minutes after noon). */
function goalOf(kind: OddsKind, goals: Pick<Goals, "bedtime_target" | "sleep_target_hr" | "steps_target">, protein: number | null): number | null {
  if (kind === "bedtime") {
    const m = goals.bedtime_target?.match(/^(\d{1,2}):(\d{2})/);
    return m ? bedtimeAfterNoon(Number(m[1]), Number(m[2]), undefined) : null;
  }
  if (kind === "sleep") return goals.sleep_target_hr ?? null;
  if (kind === "steps") return goals.steps_target ?? null;
  return protein;
}

/** The next rung toward where the lifter is: later, fewer hours, fewer steps; null past the ladder's end. */
function nextRung(kind: OddsKind, goal: number, k: number): number | null {
  const o = T.odds;
  if (kind === "bedtime") return k * o.bedStepMin <= o.bedCapMin ? goal + k * o.bedStepMin : null;
  if (kind === "sleep") { const h = goal - k * o.sleepStepHr; return h >= o.sleepFloorHr && k * o.sleepStepHr <= o.sleepCapHr ? h : null; }
  if (kind === "steps") {
    if (k === 0) return goal;
    const s = Math.ceil(goal / o.stepsStep) * o.stepsStep - k * o.stepsStep;   // whole thousands below the goal
    return s >= o.stepsFloor && s < goal ? s : null;
  }
  return k === 0 ? goal : null;   // protein: the goal only
}

export function kindOdds(kind: OddsKind, goal: number | null, recent: RecentDays): KindOdds {
  const name = kind === "bedtime" ? "Bedtime" : kind === "sleep" ? "Sleep" : kind === "steps" ? "Steps" : "Protein";
  const unit = kind === "bedtime" || kind === "sleep" ? "nights" : "days";
  if (goal === null) return { kind, goal: null, step: null, rungs: [], line: `${name}: no goal set, nothing to step toward.` };
  const rungs: Rung[] = [];
  for (let k = 0; ; k++) {
    const t = nextRung(kind, goal, k);
    if (t === null) break;
    const r = rung(kind, t, recent);
    if (!r) break;
    rungs.push(r);
    if (r.chance >= T.odds.stretch) break;
  }
  const g = rungs[0] ?? null;
  if (!g) {
    const { counted } = rateOf({ kind, threshold: goal }, recent);
    return { kind, goal: null, step: null, rungs: [], line: `${name}: too few ${unit} with data to price a commitment (${counted} of ${recent.days.length}, needs ${T.odds.minDays}).` };
  }
  const step = kind === "protein" ? null : rungs.find((r) => r.chance >= T.odds.stretch) ?? null;
  const { need, window } = T.odds;
  const at = (r: Rung) => `${r.label} on ${r.hit} of the last ${r.counted} ${unit} (${need} of ${window} at that rate: ${pct(r.chance)})`;
  const line = step === g ? `${name}: ${at(g)}. The goal is within reach: commit to it.`
    : step ? `${name}: ${at(g)}. The step: ${at(step)}.`
      : kind === "protein" ? `${name}: ${at(g)}. Protein comes from the diet plan: never a step below it.`
        : `${name}: ${at(g)}. No step up to ${rungs[rungs.length - 1].label} reaches ${pct(T.odds.stretch)}: commit to fewer ${unit}, or none.`;
  return { kind, goal: g, step, rungs, line };
}

/** An open commitment's odds: when it was made, and to finish now. Null for one the data can't price (a lift, free text). */
export function commitmentOdds(c: Commitment, ev: CommitmentEvidence | null | undefined, d: Pick<EvidenceData, "nights" | "steps" | "protein" | "today">, recentNow: RecentDays): CommitmentOdds | null {
  if (ev?.kind === "lift") return null;
  const rule = commitmentRule(c);
  const win = rule ? commitmentWindow(c, rule.nightly) : null;
  if (!rule || !win) return null;
  const start = chanceOf(rule, win.need, win.days.length, recentDays(d, addDays(c.created_on, -1)));
  const values = dayValues(rule.kind, d, win.days);
  const hit = [...values.values()].filter((v) => hits(rule, v)).length;
  const left = win.days.filter((x) => x >= d.today && !values.has(x)).length;
  const r = rateOf(rule, recentNow);
  const still = Math.max(0, win.need - hit);
  const now = ev?.status === "done" || still === 0 ? 1 : ev?.status === "missed" || still > left ? 0
    : r.counted >= T.odds.minDays ? atLeast(still, left, dayRate(r.hit, r.counted)) : null;
  const unit = rule.kind === "bedtime" || rule.kind === "sleep" ? "nights" : "days";
  const set = start.chance === null ? "" : `; set at ${pct(start.chance)}`;
  const line = now === 1 ? `Done${set}` : now === 0 ? `Can't be met any more${set}`
    : now === null ? `Too few ${unit} with data to price it${set}`
      : `${cap(pct(now))} to finish at your recent rate: needs ${still} of the ${left} ${unit} left${set}`;
  return { id: c.id, kind: rule.kind, atStart: start.chance, now, line };
}

export function oddsContext(o: {
  goals: Pick<Goals, "bedtime_target" | "sleep_target_hr" | "steps_target">; protein: number | null;
  data: Pick<EvidenceData, "nights" | "steps" | "protein" | "today">; through: string;
  open: Commitment[]; evidence: Record<string, CommitmentEvidence>;
}): Odds {
  const recent = recentDays(o.data, o.through);
  const open: Record<string, CommitmentOdds> = {};
  for (const c of o.open) { const x = commitmentOdds(c, o.evidence[c.id], o.data, recent); if (x) open[c.id] = x; }
  return {
    need: T.odds.need, window: T.odds.window, from: recent.days[0], through: o.through,
    kinds: KINDS.map((k) => kindOdds(k, goalOf(k, o.goals, o.protein), recent)),
    open, recent,
  };
}

/**
 * The submit's check (ADR-084): a new commitment the data can score whose chance at the recent rate is under
 * `T.odds.minChance` is refused, naming the step. Null when every one is priced fine or can't be priced.
 */
export function commitmentOddsProblem(list: { text?: unknown; target?: unknown; check_on?: unknown }[], odds: Odds | null | undefined, through: string): string | null {
  if (!odds) return null;
  for (const [i, x] of list.entries()) {
    const c = { id: "", created_on: addDays(through, 1), text: String(x.text ?? ""), target: String(x.target ?? ""), check_on: String(x.check_on ?? ""), domain: "", status: "open" } as Commitment;
    const rule = commitmentRule(c);
    const win = rule && /^\d{4}-\d{2}-\d{2}$/.test(c.check_on) ? commitmentWindow(c, rule.nightly) : null;
    if (!rule || !win) continue;
    const p = chanceOf(rule, win.need, win.days.length, odds.recent);
    if (p.chance === null || p.chance >= T.odds.minChance) continue;
    const step = odds.kinds.find((k) => k.kind === rule.kind)?.step;
    const unit = rule.kind === "bedtime" || rule.kind === "sleep" ? "nights" : "days";
    return `coach.commitments[${i}] needs ${win.need} of ${win.days.length} ${rule.label}: at the last ${odds.recent.days.length} days (${p.hit} of ${p.counted} ${unit}) its chance is ${pct(p.chance)} (ADR-084). `
      + (step ? `Commit to the step in coach.odds ("${step.target}": ${pct(step.chance)}), fewer ${unit}, or none` : `Commit to fewer ${unit}, or none`);
  }
  return null;
}

