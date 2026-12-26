/**
 * The training audit (ADR-079): the facts a coach plans the next weeks from, computed in code so the
 * morning coach copies them instead of counting. Pure. Every number here comes from rows the coach
 * input already holds; nothing is a verdict (v7's SQL decides stalls, progressing and probes).
 *
 * - `phase`: when each day type's lifts reach v7's GROOVED (6 exposures), the date v7's stall reads,
 *   probes and strength-as-growth reads switch on (Part 8), from the split in Settings.
 * - `volume`: last full week's v7 volume per muscle (the Part 4 ledger, `v7_muscles`), lowest first,
 *   against the Muscles card's 10-20 band; muscles never the limiter that week; exercises with no credit.
 * - `probes`: the order muscles become eligible for a v7 volume probe (Part 5), lowest volume first, with
 *   the earliest date each can start. The lifter decides whether to run one.
 * - `time`: per day type, the typed or clocked minutes of the last sessions against the 120-minute
 *   max (`MAX_SESSION_MIN`), minutes per working set, and how many more sets fit.
 * - `conditioning`: runs and other cardio from Cardio notes (minutes, miles), steps, resting HR against
 *   its own first two weeks, and whether HRV and VO2 max reach the app at all.
 * - `dataFixes`: what in the data or the logging limits the coaching, each with its fix and what it unlocks.
 */
import { addDays } from "../time";
import { MAX_SESSION_MIN } from "../workout";
import type { CoverageRow, Movement, MuscleRow } from "../types";
import { T } from "./detectors/config";
import { fmtD, nextDateFor, r1 } from "./detectors/util";
import type { DayValue, NoteRow, ProgramRow, SessionNote, SetRow } from "./types";

const A = T.audit;

export interface AuditInput {
  through: string; today: string; dayOne: string;
  program: ProgramRow[]; movements: Movement[]; muscles: MuscleRow[]; coverage: CoverageRow[];
  sessions: SessionNote[]; sets: SetRow[]; schedule: Map<number, string>;
  notes: NoteRow[]; metrics: Record<string, DayValue[]>; steps: DayValue[]; rhr: DayValue[];
  stepsTarget: number | null;
}

export interface GroovePhase {
  day_name: string; lifts: number; grooved: number;
  /** Per lift still learning: exposures so far and the date of the session that makes it grooved. */
  learning: { exercise: string; exposures: number; groovesOn: string | null }[];
  /** The date the last lift of this day type grooves (null: no split in Settings, or none learning). */
  allGroovedOn: string | null;
}
export interface MuscleVolume { muscle: string; name: string; sets: number; band: "under" | "in" | "over"; limiterLastWeek: boolean; provisional: boolean }
export interface ProbeSlot { muscle: string; name: string; sets: number; movements: string[]; eligibleFrom: string | null; now: boolean; blockedBy: string | null }
export interface TimeBudget { day_name: string; timed: number; medianMin: number | null; programSets: number; minPerSet: number | null; headroomMin: number | null; setsThatFit: number | null }
export interface DataFix { key: string; problem: string; fix: string; unlocks: string; who: "owner" | "app" }

export interface CoachAudit {
  phase: { byDayType: GroovePhase[]; line: string };
  volume: { muscles: MuscleVolume[]; under: string[]; over: string[]; neverLimiter: string[]; untracked: string[]; line: string };
  probes: { queue: ProbeSlot[]; line: string };
  time: { byDayType: TimeBudget[]; line: string };
  conditioning: {
    days: number; cardioSessions: number; runs: number; cardioMin: number; runMiles: number | null;
    minLast7: number; minPrev7: number; steps7: number | null; stepsSpan: number | null; stepsTarget: number | null;
    rhr: { now7: number | null; base: number | null; baseDays: string | null; change: number | null; n: number };
    hrvDays: number; vo2max: { day: string; value: number } | null;
    /** Rest days on the split, furthest from the next lift day first (both day types load the legs): where easy runs go. */
    runDays: string[]; line: string;
  };
  dataFixes: DataFix[];
}

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const avg = (xs: number[]): number | null => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
/** Days in (from, to]. */
const eachDayCount = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
const within = (xs: DayValue[], from: string, to: string) => xs.filter((x) => x.day > from && x.day <= to);
const n0 = (v: unknown) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/** The next `k` dates of a day type from `from` on (the split in Settings), oldest first. */
export function nextDates(schedule: Map<number, string>, dayType: string, from: string, k: number): string[] {
  const out: string[] = [];
  let d = from;
  for (let i = 0; i < k; i++) {
    const next = nextDateFor(schedule, dayType, d);
    if (!next) break;
    out.push(next);
    d = addDays(next, 1);
  }
  return out;
}

export function groovePhase(i: Pick<AuditInput, "program" | "movements" | "schedule" | "today" | "sessions">): { byDayType: GroovePhase[]; line: string } {
  const dayTypes = [...new Set(i.program.map((p) => p.day_name))];
  // A session already logged today counts as done: the next one of that day type is after today.
  const loggedToday = new Set(i.sessions.filter((s) => s.day === i.today).map((s) => s.day_name));
  const byDayType = dayTypes.map((dt): GroovePhase => {
    const lifts = i.program.filter((p) => p.day_name === dt);
    const exp = (e: string) => i.movements.find((m) => m.day_name === dt && m.exercise === e)?.exposures_since_reset ?? 0;
    const need = Math.max(0, ...lifts.map((l) => A.grooved - exp(l.exercise)));
    const dates = nextDates(i.schedule, dt, loggedToday.has(dt) ? addDays(i.today, 1) : i.today, need);
    const learning = lifts.filter((l) => exp(l.exercise) < A.grooved).map((l) => {
      const toGo = A.grooved - exp(l.exercise);
      return { exercise: l.exercise, exposures: exp(l.exercise), groovesOn: dates[toGo - 1] ?? null };
    });
    const last = learning.length ? learning.map((l) => l.groovesOn) : [];
    return {
      day_name: dt, lifts: lifts.length, grooved: lifts.length - learning.length, learning,
      allGroovedOn: !learning.length ? null : last.some((d) => d === null) ? null : (last as string[]).sort().at(-1) ?? null,
    };
  });
  const parts = byDayType.map((p) => {
    if (!p.learning.length) return `${p.day_name}: all ${p.lifts} lifts grooved`;
    const first = p.learning.map((l) => l.groovesOn).filter((d): d is string => !!d).sort()[0];
    const sameDay = p.learning.filter((l) => l.groovesOn === first).length;
    if (!first) return `${p.day_name}: ${p.learning.length} of ${p.lifts} lifts still learning (no split in Settings to date it)`;
    return sameDay === p.learning.length
      ? `${p.day_name}: ${p.learning.length} of ${p.lifts} lifts reach 6 exposures at the session on ${fmtD(first)}`
      : `${p.day_name}: ${sameDay} of ${p.lifts} lifts reach 6 exposures on ${fmtD(first)}, all by ${p.allGroovedOn ? fmtD(p.allGroovedOn) : "a date the split can't give"}`;
  });
  return { byDayType, line: `${parts.join("; ")}. From then v7 reads stalls, probes and strength as growth on those lifts (Part 8: grooved = 6 exposures).` };
}

export function muscleVolume(i: Pick<AuditInput, "muscles" | "program">) {
  const rows = i.muscles.filter((m) => m.last_week_volume !== null && m.last_week_volume !== undefined && Number(m.last_week_volume) > 0);
  const muscles: MuscleVolume[] = rows.map((m): MuscleVolume => {
    const sets = Number(m.last_week_volume);
    return { muscle: m.muscle, name: m.display_name, sets, band: sets < A.band.low ? "under" : sets > A.band.high ? "over" : "in",
      limiterLastWeek: m.limiter_coverage_last_week === "covered", provisional: !!m.last_week_provisional };
  }).sort((a, b) => a.sets - b.sets || a.name.localeCompare(b.name));
  const credited = new Set(i.muscles.flatMap((m) => m.movements.map((x) => x.exercise)));
  const untracked = [...new Set(i.program.map((p) => p.exercise))].filter((e) => !credited.has(e));
  const neverLimiter = i.muscles.filter((m) => m.limiter_coverage_last_week === "missing").map((m) => m.display_name);
  const under = muscles.filter((m) => m.band === "under").map((m) => `${m.name} ${m.sets}`);
  const over = muscles.filter((m) => m.band === "over").map((m) => `${m.name} ${m.sets}`);
  const line = muscles.length
    ? `Last full week's v7 sets per muscle: ${muscles.map((m) => `${m.name} ${m.sets}`).join(", ")}. ${under.length} of ${muscles.length} under ${A.band.low}, ${over.length} over ${A.band.high}${over.length ? ` (${over.join(", ")})` : ""}.`
      + (neverLimiter.length ? ` Never the limiter last week (v7 Part 4 wants each at least once a week): ${neverLimiter.join(", ")}.` : "")
      + (untracked.length ? ` No muscle credit at all: ${untracked.join(", ")} (its sets count for nothing).` : "")
    : "No full week of v7 volume yet.";
  return { muscles, under, over, neverLimiter, untracked, line };
}

export function probeQueue(i: Pick<AuditInput, "muscles" | "movements">, phase: GroovePhase[], volume: MuscleVolume[]): { queue: ProbeSlot[]; line: string } {
  const groovesOn = (dt: string, ex: string) => phase.find((p) => p.day_name === dt)?.learning.find((l) => l.exercise === ex)?.groovesOn;
  const slots: ProbeSlot[] = [];
  for (const v of volume) {
    const m = i.muscles.find((x) => x.muscle === v.muscle);
    const movs = (m?.movements ?? []).filter((x) => x.role === "limiter" || x.role === "co_limiter");
    if (!m || !movs.length) continue;
    const blocked = movs.find((x) => x.status === "stalled" || x.status === "recovery");
    const dates = movs.map((x) => (i.movements.find((mv) => mv.day_name === x.day_name && mv.exercise === x.exercise)?.grooved ? "now" : groovesOn(x.day_name, x.exercise) ?? null));
    const eligibleFrom = dates.some((d) => d === null) ? null : dates.filter((d) => d !== "now").sort().at(-1) ?? null;
    const now = /^eligible/i.test(m.probe ?? "");
    slots.push({ muscle: v.muscle, name: v.name, sets: v.sets, movements: movs.map((x) => x.exercise), eligibleFrom: now ? null : eligibleFrom, now,
      blockedBy: blocked ? `${blocked.exercise} is ${blocked.status}` : null });
  }
  // Every muscle that can be probed, soonest first, then lowest weekly sets: which one goes first is the lifter's call.
  const queue = slots.filter((s) => !s.blockedBy)
    .sort((a, b) => (a.now === b.now ? 0 : a.now ? -1 : 1) || (a.eligibleFrom ?? "9999").localeCompare(b.eligibleFrom ?? "9999") || a.sets - b.sets);
  const groups = new Map<string, string[]>();
  for (const s of queue) {
    const k = s.now ? "now" : s.eligibleFrom ?? "unknown";
    groups.set(k, [...(groups.get(k) ?? []), `${s.name} ${s.sets}`]);
  }
  const when = (k: string) => (k === "now" ? "Eligible now" : k === "unknown" ? "No date yet" : `After ${fmtD(k)}`);
  const line = queue.length
    ? `Probe windows (v7 Part 5: +1 set held 4 exposures, once every movement for the muscle is grooved and progressing; one per day type, ADR-091; muscle and last week's sets): `
      + [...groups.entries()].map(([k, v]) => `${when(k)}: ${v.join(", ")}`).join("; ") + "."
      + (slots.some((s) => s.blockedBy) ? ` Not eligible: ${slots.filter((s) => s.blockedBy).map((s) => `${s.name} (${s.blockedBy})`).join(", ")}.` : "")
    : "No muscle can be probed yet.";
  return { queue, line };
}

export function timeBudget(i: Pick<AuditInput, "program" | "sessions" | "sets">): { byDayType: TimeBudget[]; line: string } {
  const byDayType = [...new Set(i.program.map((p) => p.day_name))].map((dt): TimeBudget => {
    const programSets = i.program.filter((p) => p.day_name === dt).reduce((a, p) => a + p.sets, 0);
    const timed = i.sessions.filter((s) => s.day_name === dt && n0(s.duration_min) !== null).sort((a, b) => (a.day < b.day ? 1 : -1)).slice(0, A.timedSessions);
    const perSet = timed.map((s) => {
      const working = i.sets.filter((x) => x.session_id === s.session_id && !x.is_warmup).length;
      return working ? Number(s.duration_min) / working : null;
    }).filter((x): x is number => x !== null);
    const medianMin = median(timed.map((s) => Number(s.duration_min)));
    const minPerSet = median(perSet);
    const headroomMin = medianMin === null ? null : Math.round(MAX_SESSION_MIN - medianMin);
    return { day_name: dt, timed: timed.length, medianMin: medianMin === null ? null : Math.round(medianMin), programSets,
      minPerSet: minPerSet === null ? null : r1(minPerSet), headroomMin,
      setsThatFit: headroomMin === null || !minPerSet ? null : Math.max(0, Math.floor(headroomMin / minPerSet)) };
  });
  const line = byDayType.map((b) => (b.medianMin === null
    ? `${b.day_name}: no timed session yet`
    : `${b.day_name}: median ${b.medianMin} min over the last ${b.timed} timed sessions for ${b.programSets} programmed sets, ${b.minPerSet} min per working set, ${b.headroomMin} min under your ${MAX_SESSION_MIN} (about ${b.setsThatFit} more sets fit)`)).join("; ") + ".";
  return { byDayType, line };
}

const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** Rest days on the split, ranked: most days until the next lift day, then most days since the last one. */
export function runDays(schedule: Map<number, string>): string[] {
  if (!schedule.size) return [];
  const gap = (d: number, step: 1 | -1) => { for (let k = 1; k <= 7; k++) if (schedule.has((d + step * k + 7) % 7)) return k; return 7; };
  return [0, 1, 2, 3, 4, 5, 6].filter((d) => !schedule.has(d))
    .sort((a, b) => gap(b, 1) - gap(a, 1) || gap(b, -1) - gap(a, -1) || a - b).map((d) => WEEKDAY[d]);
}

export function conditioning(i: Pick<AuditInput, "notes" | "metrics" | "steps" | "rhr" | "through" | "dayOne" | "stepsTarget"> & { schedule?: Map<number, string> }): CoachAudit["conditioning"] {
  // The window is 28 days, but only days since day one are loaded (and counted): say the real span.
  const from = [addDays(i.through, -A.conditioningDays), addDays(i.dayOne, -1)].sort().at(-1)!;
  const spanDays = eachDayCount(from, i.through);
  const cardio = i.notes.filter((n) => n.day > from && n.day <= i.through && (n.category === "Cardio" || A.runWords.test(n.text ?? "")));
  const isRun = (n: NoteRow) => A.runWords.test(n.text ?? "");
  const mins = (n: NoteRow) => n0(n.minutes) ?? 0;
  const runMilesList = cardio.filter(isRun).map((n) => n0(n.distance_mi)).filter((x): x is number => x !== null);
  const sumMin = (a: string, b: string) => Math.round(cardio.filter((n) => n.day > a && n.day <= b).reduce((s, n) => s + mins(n), 0));
  const steps7 = avg(within(i.steps, addDays(i.through, -7), i.through).map((x) => x.value));
  const stepsSpan = avg(within(i.steps, from, i.through).map((x) => x.value));
  const baseTo = addDays(i.dayOne, A.rhrBaseDays - 1);
  const base = i.rhr.filter((x) => x.day >= i.dayOne && x.day <= baseTo).map((x) => x.value);
  const now = within(i.rhr, addDays(i.through, -7), i.through).map((x) => x.value);
  const rhrBase = base.length >= A.minRhr ? avg(base) : null, rhrNow = now.length >= A.minRhr ? avg(now) : null;
  const hrv = within(i.metrics.heart_rate_variability ?? [], from, i.through);
  const vo2 = [...(i.metrics.vo2_max ?? [])].sort((a, b) => (a.day < b.day ? 1 : -1))[0] ?? null;
  const runs = cardio.filter(isRun).length;
  const minLast7 = sumMin(addDays(i.through, -7), i.through), minPrev7 = sumMin(addDays(i.through, -14), addDays(i.through, -7));
  const parts = [
    cardio.length ? `${cardio.length} cardio sessions logged in ${spanDays} days (${runs} runs), ${minLast7} min in the last 7 days vs ${minPrev7} the 7 before`
      : `No cardio logged in ${spanDays} days`,
    steps7 === null ? "steps not in" : `steps ${Math.round(steps7).toLocaleString("en-US")} a day over 7 days (${spanDays} days: ${stepsSpan === null ? "—" : Math.round(stepsSpan).toLocaleString("en-US")}; target ${i.stepsTarget?.toLocaleString("en-US") ?? "none"})`,
    rhrNow === null || rhrBase === null ? "resting HR: too few readings to compare" : `resting HR ${r1(rhrNow)} over 7 days vs ${r1(rhrBase)} in your first ${A.rhrBaseDays} days`,
    hrv.length ? `HRV on ${hrv.length} days` : "HRV not in the health export",
    vo2 ? `VO2 max ${r1(vo2.value)} (${fmtD(vo2.day)})` : "VO2 max not in the health export",
  ];
  const rd = runDays(i.schedule ?? new Map());
  if (rd.length) parts.push(`easy-run days on your split, furthest from the next lift first: ${rd.join(", ")}`);
  return {
    days: spanDays, cardioSessions: cardio.length, runs, cardioMin: Math.round(cardio.reduce((s, n) => s + mins(n), 0)),
    runMiles: runMilesList.length ? r1(runMilesList.reduce((a, b) => a + b, 0)) : null, minLast7, minPrev7,
    steps7: steps7 === null ? null : Math.round(steps7), stepsSpan: stepsSpan === null ? null : Math.round(stepsSpan), stepsTarget: i.stepsTarget,
    rhr: { now7: rhrNow === null ? null : r1(rhrNow), base: rhrBase === null ? null : r1(rhrBase), baseDays: base.length ? `${fmtD(i.dayOne)}-${fmtD(baseTo)}` : null,
      change: rhrNow === null || rhrBase === null ? null : r1(rhrNow - rhrBase), n: now.length },
    hrvDays: hrv.length, vo2max: vo2 ? { day: vo2.day, value: r1(vo2.value) } : null, runDays: rd,
    line: `${parts.join("; ")}.`,
  };
}

/**
 * A lift whose weight dropped sharply between two sessions with no form reset logged since: either a technique or
 * setup change (log it as a form reset, so v7 and the progress read start the lift over) or a real drop. The most
 * recent drop per lift, owner's call.
 */
export function weightDrops(i: Pick<AuditInput, "sets" | "movements">): DataFix[] {
  const by = new Map<string, Map<string, { day: string; top: number; e1: number }>>();
  for (const s of i.sets) {
    if (s.is_warmup || s.weight === null || s.weight === undefined) continue;
    const k = `${s.day_name}|${s.exercise}`;
    const m = by.get(k) ?? new Map(); by.set(k, m);
    const cur = m.get(s.session_id) ?? { day: s.day, top: 0, e1: 0 };
    cur.top = Math.max(cur.top, Number(s.weight)); cur.e1 = Math.max(cur.e1, Number(s.e1rm ?? 0));
    m.set(s.session_id, cur);
  }
  const out: DataFix[] = [];
  for (const [k, m] of by) {
    const [day_name, exercise] = k.split("|");
    const ss = [...m.values()].sort((a, b) => a.day.localeCompare(b.day));
    let drop = -1;
    for (let j = 1; j < ss.length; j++) {
      const a = ss[j - 1], b = ss[j];
      if (a.top > 0 && b.top <= a.top * (1 - T.audit.weightDrop) && a.e1 > 0 && b.e1 <= a.e1 * (1 - T.audit.e1rmDrop)) drop = j;
    }
    if (drop < 0) continue;
    const since = ss.length - drop;
    const mv = i.movements.find((x) => x.day_name === day_name && x.exercise === exercise);
    if (!mv || (mv.exposures_since_reset ?? 0) <= since) continue;   // a reset was logged at or after the drop
    const a = ss[drop - 1], b = ss[drop];
    out.push({ key: `drop:${exercise}:${b.day}`, who: "owner",
      problem: `${exercise} dropped from ${a.top} to ${b.top} on ${fmtD(b.day)} (best e1RM ${Math.round(a.e1)} → ${Math.round(b.e1)}) with no form reset logged, so v7 and "is it working" read it as a ${Math.round((1 - b.e1 / a.e1) * 100)}% loss.`,
      fix: `If you changed the technique or setup that day: Settings → Training program → Ledger & changes → form reset for ${exercise} on ${fmtD(b.day)}. If it was a real drop, nothing to do.`,
      unlocks: `An honest read of ${exercise}: a reset starts its groove over instead of counting a stall.` });
  }
  return out.sort((x, y) => x.key.localeCompare(y.key));
}

export function dataFixes(c: CoachAudit["conditioning"], v: ReturnType<typeof muscleVolume>, coverage: CoverageRow[], drops: DataFix[] = []): DataFix[] {
  const out: DataFix[] = [...drops];
  for (const e of v.untracked) {
    out.push({ key: `untracked:${e}`, who: "owner", problem: `${e} has no muscle credit, so its sets count toward no muscle's volume or limiter coverage.`,
      fix: `Settings → Training program → Ledger & changes: give ${e} its muscle (an isolation is that muscle's limiter, 1 set per set).`,
      unlocks: "Correct weekly volume and limiter coverage for that muscle." });
  }
  if (!c.hrvDays) out.push({ key: "export:hrv", who: "owner", problem: "Heart rate variability never reaches the app.",
    fix: "Health Auto Export → your Drive automation → Health Metrics: add Heart Rate Variability (daily average).",
    unlocks: "A second recovery signal beside resting HR, read against your own baseline." });
  if (!c.vo2max) out.push({ key: "export:vo2", who: "owner", problem: "VO2 max (the watch's Cardio Fitness) never reaches the app.",
    fix: "Health Auto Export → the same automation: add VO2 Max. The watch estimates it only from outdoor walks and runs with the watch on.",
    unlocks: "The one direct measure of whether the aerobic base is building." });
  if (!c.cardioSessions) out.push({ key: "log:cardio", who: "owner", problem: "No run or other cardio is logged, so the coach can't plan or judge running.",
    fix: "After each run: Today → Tonight's notes → category Cardio, with minutes and miles, and \"easy run\" in the text.",
    unlocks: "Weekly running minutes, their growth week to week, and whether a run before a leg day costs that session." });
  const provisional = [...new Set(coverage.flatMap((r) => r.covered_by.filter((x) => x.status === "provisional" && x.in_program).map((x) => x.exercise)))];
  if (provisional.length) out.push({ key: "ledger:provisional", who: "owner", problem: `${provisional.length} program exercises cover their action only provisionally: ${provisional.join(", ")}.`,
    fix: "Answer the limiter questions in Data → Training as they come up; every volume and stall verdict on them is labelled provisional until then.",
    unlocks: "Firm v7 volume and stall verdicts." });
  return out;
}

export function trainingAudit(i: AuditInput): CoachAudit {
  const phase = groovePhase(i);
  const volume = muscleVolume(i);
  const conditioningRead = conditioning(i);
  return {
    phase, volume,
    probes: probeQueue(i, phase.byDayType, volume.muscles),
    time: timeBudget(i),
    conditioning: conditioningRead,
    dataFixes: dataFixes(conditioningRead, volume, i.coverage, weightDrops(i)),
  };
}
