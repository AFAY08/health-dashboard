/**
 * Commitments scored from data (the owner, 2026-12-10, ADR-045). Whenever the data can decide a
 * commitment, it decides: "Your data says X of Y". The lifter can override. Logging chores (log, weigh in,
 * wear the watch, track…) are not commitments: the coach may not set them, and old ones stay out of the
 * follow-through rate, as does anything created before scoring began (T.commitments.scoredFrom).
 *
 * Kinds the data can decide (read from the commitment's text and target):
 *  - bedtime "bed by 23:30" / "in bed before 11:30 pm": nights whose sleep start is at or before it;
 *  - sleep hours "7.5 h of sleep" / "sleep 8 h": nights at or over it;
 *  - steps "8,000 steps": days at or over it;
 *  - protein "160 g protein": days at or over it.
 * A target with "N of M" (or "at least N") sets how many must hit; otherwise every counted day must.
 *  - a lift "Beat 185 × 7/4 on Bench" (refine 2, Part 1): the lift's sessions in the window; the same load
 *    compares total reps at that load, a different load compares e1RM past the lift's wobble (as the Submit
 *    summary judges a lift); without a wobble yet, or only flagged sessions, it can't tell.
 * A target with "N of M" (or "at least N") sets how many must hit; otherwise every counted day must.
 * The window is the day after the commitment was made through the day before its check date, unless
 * the target names its own range ("Nov 27 to Dec 2"). Nights are keyed by the day you wake up, so the
 * nights of a window are its wake days shifted by one: "nights Dec 10-16" are the wake days Dec 11-17,
 * and a commitment made on the morning of Dec 10 starts with the night of Dec 10 (wake day Dec 11).
 */
import { T } from "./detectors/config";
import { addDays, dayLabel, eachDay } from "../time";
import type { LiftSummary } from "./lifts";
import type { Commitment, DayValue, Night } from "./types";

export interface CommitmentEvidence {
  kind: "bedtime" | "sleep" | "steps" | "protein" | "lift";
  /** Days the data covers in the window, days that hit, days the commitment needs to hit, days in the window. */
  counted: number; hit: number; need: number; days: number;
  /** null while it can't decide yet (window not over and not already settled, or too few days with data). */
  status: "done" | "missed" | null;
  /** "Your data says 1 of 6 nights in bed by 23:30" */
  line: string;
  /** With no data yet: the day the first day's data arrives, while that is still ahead (a night: the morning you wake; steps and protein: the next morning's file). */
  firstArrives?: string;
}

export interface EvidenceData {
  nights: Night[]; steps: DayValue[]; protein: DayValue[]; today: string;
  /** Per-lift summaries (exposures and wobble) for lift commitments; optional so older callers build. */
  lifts?: Map<string, LiftSummary>;
}

const CHORE = /\b(log(ged|ging)?|weigh(ed)?[- ]?in|weigh yourself|wear (the |your )?(watch|tracker)|tracker on|track (it|them|your|every)|fill (in|out)|answer (the )?(open )?(limiter )?questions?)\b/i;

/** A logging chore, not a commitment: the coach may not set these (ADR-045). */
export const isLoggingChore = (c: { text: string; target?: string | null }) => CHORE.test(c.text);

const MONTH = "(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const RANGE = new RegExp(`\\b${MONTH}\\.? (\\d{1,2})\\s*(?:-|–|to|through)\\s*(?:${MONTH}\\.? )?(\\d{1,2})\\b`, "g");
/** "Nov 27 to Dec 2" → [from, to]; a range that crosses the new year ends in the next year. */
export function namedRange(s: string, year: string): [string, string] | null {
  for (const m of s.matchAll(RANGE)) {
    const mo = (x: string) => MONTHS.indexOf(x.slice(0, 3).toLowerCase());
    const a = mo(m[1]), b = m[3] ? mo(m[3]) : a;
    const d = (y: number, mi: number, day: string) => `${y}-${String(mi + 1).padStart(2, "0")}-${day.padStart(2, "0")}`;
    const from = d(Number(year), a, m[2]);
    let to = d(Number(year), b, m[4]);
    if (to < from) to = d(Number(year) + 1, b, m[4]);
    return [from, to];
  }
  return null;
}

/** A bedtime as minutes after noon (23:30 → 690, 00:30 → 750). No am/pm: 7-11 is evening, 12 and 1-6 are after midnight. */
export function bedtimeAfterNoon(h: number, m: number, ampm: string | undefined): number {
  let H = h % 24;
  const ap = ampm?.toLowerCase();
  if (ap === "pm" && h < 12) H = h + 12;
  else if (ap === "am" && h === 12) H = 0;
  else if (!ap && h >= 7 && h < 12) H = h + 12;
  else if (!ap && h === 12) H = 0;
  return ((H * 60 + m - 720) % 1440 + 1440) % 1440;
}

/** Minutes after noon for a sleep start, so 23:30 = 690 and 00:30 = 750. */
function afterNoon(ts: string): number | null {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const h = Number(parts.find((p) => p.type === "hour")?.value), m = Number(parts.find((p) => p.type === "minute")?.value);
  return ((h * 60 + m - 720) % 1440 + 1440) % 1440;
}

const NIGHT_KINDS = /\b(?:bed|in-bed start|lights out|asleep|sleep)\b/i;

/**
 * What a commitment checks, read from its text and target (lift commitments aside): the kind, the threshold
 * (a bedtime in minutes after noon, hours, steps, grams) and how a day hits it (a bedtime at or before it, the rest
 * at or over it). One parser for scoring (`commitmentEvidence`) and pricing (`lib/coach/odds`, ADR-084).
 */
export interface CommitmentRule {
  kind: "bedtime" | "sleep" | "steps" | "protein";
  threshold: number;
  /** "nights in bed by 00:00" */
  label: string;
  /** The text names nights (bed, sleep): its days are wake days. */
  nightly: boolean;
}

export function commitmentRule(c: { text: string; target?: string | null }): CommitmentRule | null {
  const s = `${c.text} ${c.target ?? ""}`;
  const nightly = NIGHT_KINDS.test(s) && !/\bsteps\b|\bprotein\b/i.test(s);
  const bedOf = (x: string) => x.match(/\b(?:bed|in-bed start|lights out|asleep)\b[^.\d]{0,30}?(?:by|before|at)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
  // "7.5 h of sleep", "sleep 8 h", and in a nightly commitment "8 h or more" / "8+ h".
  const sleepOf = (x: string) => x.match(/(\d+(?:\.\d+)?)\s*(?:h|hrs?|hours?)\b(?:\s*of)?\s*sleep|sleep\s*(?:at least\s*)?(\d+(?:\.\d+)?)\s*(?:h|hrs?|hours?)\b/i)
    ?? (nightly ? x.match(/(\d+(?:\.\d+)?)\s*(?:\+\s*)?(?:h|hrs?|hours?)\b\s*(?:or more|\+|of)?/i) : null);
  // The target is what is checked: "Lights out by 23:00" with the target "8 h or more on 4 of 5 nights" scores sleep hours.
  const target = c.target ?? "";
  const targetSleep = !bedOf(target) ? sleepOf(target) : null;
  const bed = targetSleep ? null : bedOf(target) ?? bedOf(s);
  const sleepH = targetSleep ?? sleepOf(s);
  const steps = s.match(/(\d{1,3}(?:,\d{3})+|\d{4,6})\s*steps/i);
  const prot = s.match(/(\d{2,3})\s*g\s*(?:of\s*)?protein|protein\D{0,12}(\d{2,3})\s*g/i);
  if (bed) {
    const by = bedtimeAfterNoon(Number(bed[1]), Number(bed[2] ?? 0), bed[3]);
    const clock = (by + 720) % 1440;
    return { kind: "bedtime", threshold: by, nightly, label: `nights in bed by ${String(Math.floor(clock / 60)).padStart(2, "0")}:${String(clock % 60).padStart(2, "0")}` };
  }
  if (sleepH) {
    const h = Number(sleepH[1] ?? sleepH[2]);
    return { kind: "sleep", threshold: h, nightly, label: `nights with ${h}+ h of sleep` };
  }
  if (steps) {
    const n = Number(steps[1].replace(/,/g, ""));
    return { kind: "steps", threshold: n, nightly, label: `days at ${n.toLocaleString("en-US")}+ steps` };
  }
  if (prot) {
    const g = Number(prot[1] ?? prot[2]);
    return { kind: "protein", threshold: g, nightly, label: `days at ${g}+ g protein` };
  }
  return null;
}

/**
 * Each day's value for a kind, on the given days: a night's sleep start in minutes after noon (bedtime) or its hours
 * (sleep), keyed by the day you wake up; a day's steps or protein. A day without data is absent, never 0.
 */
export function dayValues(kind: CommitmentRule["kind"], d: Pick<EvidenceData, "nights" | "steps" | "protein">, days: string[]): Map<string, number> {
  const inDays = new Set(days), out = new Map<string, number>();
  if (kind === "bedtime") for (const n of d.nights) { if (n.sleep_start && inDays.has(n.day)) { const a = afterNoon(n.sleep_start); if (a !== null) out.set(n.day, a); } }
  else if (kind === "sleep") for (const n of d.nights) { if (inDays.has(n.day) && Number.isFinite(Number(n.total_sleep_hr))) out.set(n.day, Number(n.total_sleep_hr)); }
  else for (const x of kind === "steps" ? d.steps : d.protein) if (inDays.has(x.day)) out.set(x.day, x.value);
  return out;
}

/** Does a day's value hit the rule: a bedtime at or before it, hours, steps or grams at or over it. */
export const hits = (r: Pick<CommitmentRule, "kind" | "threshold">, v: number) => (r.kind === "bedtime" ? v <= r.threshold : v >= r.threshold);

/**
 * The days a commitment covers and how many must hit: the day after it was made (a night: that evening) through the
 * day before its check date, or the range its target names; "N of M" / "at least N nights" sets how many must hit.
 */
export function commitmentWindow(c: Commitment, nightly: boolean): { days: string[]; need: number } | null {
  const year = c.created_on.slice(0, 4);
  const range = namedRange(c.target ?? "", year) ?? namedRange(c.text, year);
  // A range names nights (bed, sleep): the night of Dec 10 is the wake day Dec 11. With no range, the
  // first night is the evening the commitment was made (wake day created_on + 1) through the night before the check date.
  const from = range ? (nightly ? addDays(range[0], 1) : range[0]) : nightly ? addDays(c.created_on, 1) : c.created_on;
  const to = range ? (nightly ? addDays(range[1], 1) : range[1]) : nightly ? c.check_on : addDays(c.check_on, -1);
  if (to < from) return null;
  const days = eachDay(from, to);
  // "4 of 6 nights", "5/7 days", "at least 5 nights": how many days must hit. "at least 8,000 steps" is a threshold, not a count.
  const ofM = (c.target ?? "").match(/(\d+)\s*(?:of|out of|\/)\s*(\d+)/i) ?? (c.target ?? "").match(/at least (\d+)\s*(?:nights?|days?)\b/i);
  return { days, need: ofM ? Math.min(days.length, Number(ofM[1])) : days.length };
}

export function commitmentEvidence(c: Commitment, d: EvidenceData): CommitmentEvidence | null {
  const lift = liftEvidence(c, d);
  if (lift) return lift;
  const rule = commitmentRule(c);
  const win = commitmentWindow(c, rule?.nightly ?? NIGHT_KINDS.test(`${c.text} ${c.target ?? ""}`));
  if (!win || !rule) return null;
  const { days, need } = win;
  const { kind, label } = rule;
  const values = dayValues(kind, d, days);
  const counted = values.size, hit = [...values.values()].filter((v) => hits(rule, v)).length;
  const remaining = days.filter((x) => x >= d.today && !values.has(x)).length;   // days still to come
  const missingPast = days.length - counted - remaining;
  // Decide only on what the data shows: done once enough days hit; missed only when it can't be reached
  // even if every day without data (not in yet, watch off, partial food log) had hit. A gap is never a miss.
  let status: CommitmentEvidence["status"] = null;
  if (hit >= need) status = "done";
  else if (hit + remaining + missingPast < need) status = "missed";
  // Nothing counted yet: say when the first day's data arrives, while that is ahead (ADR-045). A night is filed
  // under its wake day and comes in with that morning's file; a day's steps or food with the next morning's.
  const arrives = kind === "bedtime" || kind === "sleep" ? days[0] : addDays(days[0], 1);
  const firstArrives = !counted && arrives >= d.today ? arrives : undefined;
  return { kind, counted, hit, need, days: days.length, status, ...(firstArrives ? { firstArrives } : {}),
    line: counted ? `Your data says ${hit} of ${counted} ${label}${need < days.length ? ` (needs ${need})` : ""}`
      : `No data yet for ${label}${firstArrives ? `: the first arrives ${dayLabel(firstArrives)}` : ""}` };
}

const escapeRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Does the text name this exercise as a whole word? The longest name mentioned wins ("Incline Bench" over "Bench"). */
const mentions = (text: string, name: string) => new RegExp(`\\b${escapeRe(name)}\\b`, "i").test(text);
const e1 = (w: number, reps: number) => Math.round(w * (1 + reps / 30) * 10) / 10;   // RIR 0, as SQL e1rm at RIR 0
const fmt = (w: number) => (Number.isInteger(w) ? String(w) : w.toFixed(1));

/**
 * A lift commitment: "Beat 185 × 7/4 on Bench" (or "Bench at 185 lb with more total reps than 7/4 (11)").
 * The lift's best session in the window decides: at the same load, total reps at that load must beat the
 * target's; at a different load, its e1RM must be up past the lift's wobble (T.signal, the Submit summary's
 * rule) vs the target's e1RM. Within the wobble is not beaten. Flagged sessions don't count. Without a wobble
 * yet (too little history) a different load can't be judged: the line says so and the lifter decides.
 */
export function liftEvidence(c: Commitment, d: EvidenceData): CommitmentEvidence | null {
  if (!d.lifts?.size) return null;
  const s = `${c.text} ${c.target ?? ""}`;
  const m = s.match(/(\d+(?:\.\d+)?)\s*(?:lb\s*)?[×x]\s*(\d+(?:\s*\/\s*\d+)*)/i);
  if (!m) return null;
  // The longest exercise name mentioned wins ("Incline Bench" over "Bench").
  const ex = [...d.lifts.keys()].filter((name) => mentions(s, name)).sort((a, b) => b.length - a.length)[0];
  if (!ex) return null;
  const weight = Number(m[1]);
  const reps = m[2].split("/").map((x) => Number(x.trim())).filter((x) => Number.isFinite(x) && x > 0);
  if (!reps.length || !(weight > 0)) return null;
  const year = c.created_on.slice(0, 4);
  const on = s.match(new RegExp(`\\bon (?:[A-Z][a-z]{2} )?${MONTH}\\.? (\\d{1,2})\\b`));
  const named = on ? namedRange(`${on[1]} ${on[2]}-${on[2]}`, year) : null;
  const from = named?.[0] ?? c.created_on, to = named?.[1] ?? addDays(c.check_on, -1);
  const l = d.lifts.get(ex)!;
  const inWindow = l.exposures.filter((e) => e.day >= from && e.day <= to);
  const comparable = inWindow.filter((e) => !e.flag);
  const targetTotal = reps.reduce((a, r) => a + r, 0);
  const targetE1 = e1(weight, Math.max(...reps));
  const label = `${ex} ${fmt(weight)} × ${reps.join("/")}`;
  const base = { kind: "lift" as const, counted: comparable.length, days: 1, need: 1 };
  const over = to < d.today;
  if (!comparable.length) {
    return { ...base, hit: 0, status: over && !inWindow.length ? "missed" : null,
      line: inWindow.length ? `Can't tell from the data: the ${ex} session is flagged not comparable` : over ? `No ${ex} session logged by ${to}` : `No ${ex} session yet` };
  }
  // The best comparable session in the window: same load first (reps decide), else the highest e1RM.
  const same = comparable.filter((e) => e.topWeight === weight);
  if (same.length) {
    const best = same.reduce((b, e) => (e.repsAtTop.reduce((a, r) => a + r, 0) > b.repsAtTop.reduce((a, r) => a + r, 0) ? e : b));
    const total = best.repsAtTop.reduce((a, r) => a + r, 0);
    const beat = total > targetTotal;
    return { ...base, hit: beat ? 1 : 0, status: beat ? "done" : over ? "missed" : null,
      line: `Your data says ${fmt(weight)} × ${best.repsAtTop.join("/")} (${total} reps) vs ${label} (${targetTotal})${beat ? ": beaten" : ""}` };
  }
  const best = comparable.reduce((b, e) => (e.e1rm > b.e1rm ? e : b));
  const typical = l.signal.typicalPct;
  const did = `${fmt(best.topWeight)} × ${best.repsAtTop.join("/")}`;
  if (typical === null) {
    return { ...base, hit: 0, status: null, line: `Can't tell from the data: ${did} is a different load and ${ex} has no wobble yet (e1RM ${best.e1rm} vs ${targetE1})` };
  }
  const bar = Math.max(typical * T.signal.beyond, T.signal.floorPct);
  const pct = Math.round(((best.e1rm - targetE1) / targetE1) * 1000) / 10;
  const beat = pct > bar;
  const read = beat ? "up past the wobble" : pct < -bar ? "down past the wobble" : "same within the wobble";
  return { ...base, hit: beat ? 1 : 0, status: beat ? "done" : over ? "missed" : null,
    line: `Your data says ${did}: e1RM ${best.e1rm} vs ${targetE1} (${pct > 0 ? "+" : ""}${pct}%, ${read} ±${Math.round(bar * 10) / 10}%)` };
}

/**
 * The status the record counts. The data's verdict wins when it can decide, the lifter's own mark included (the owner,
 * 2026-12-11, ADR-073: a Done the data says was missed counts as missed; the mark and its reason stay on the row).
 */
export function effectiveStatus(c: Commitment, ev: CommitmentEvidence | null): Commitment["status"] {
  if (c.status === "dropped") return c.status;
  return ev?.status ?? c.status;
}

/** Commitments that count toward the follow-through rate: not chores, created on or after scoring began. */
export const countsTowardRate = (c: Commitment) => !isLoggingChore(c) && c.created_on >= T.commitments.scoredFrom;
