/**
 * Rank, dedupe, escalate.
 * - Safety flags: always shown, never capped or deduped.
 * - Auto-applied flags (small changes): not counted in the cap; listed with the next session.
 * - "Knew this" (the lifter marked it): held back, safety included, until it gets 25%+ worse, happens
 *   again (newer evidence, for safety), or 28 days pass. The coach is for what the lifter doesn't know.
 * - Reminders (logging hygiene the lifter can see, kind "reminder"): never flags; the top 4, one line each.
 * - Everything else: one per key; a key shown in the last 7 days is held back unless its
 *   magnitude grew by 10%+; a key shown on 2+ consecutive cycles (gaps <= 14 days) and still
 *   firing is escalated one severity level and says it's repeating. Then the top 3 by
 *   severity x confidence x impact (x what worked for this lifter before) are shown.
 */
import { addDays, localDayOf } from "../../time";
import { T } from "./config";
import type { ChangeRow, Confidence, Flag, FlagLogRow, KnownMark, ReviewDecision, Severity } from "./types";
import { lower } from "./util";

const SEV: Record<Severity, number> = { safety: 4, high: 3, medium: 2, low: 1 };
const CONF: Record<Confidence, number> = { high: 1, medium: 0.7, low: 0.4 };
const ORD = ["1st", "2nd", "3rd"];
const nth = (n: number) => ORD[n - 1] ?? `${n}th`;

/** How well each kind of change worked for this lifter before: >1 favours it, <1 disfavours it. */
export function kindMultipliers(changes: ChangeRow[]): Record<string, number> {
  const by: Record<string, { worked: number; failed: number }> = {};
  for (const c of changes) {
    if (!c.evaluation || c.evaluation.result === "insufficient") continue;
    const k = (by[c.kind] ??= { worked: 0, failed: 0 });
    if (c.evaluation.result === "worked") k.worked++; else k.failed++;
  }
  return Object.fromEntries(Object.entries(by).map(([k, v]) => [k, v.worked > v.failed ? 1.25 : v.failed > v.worked ? 0.75 : 1]));
}

export const score = (f: Flag, mult: Record<string, number> = {}) =>
  SEV[f.severity] * CONF[f.confidence] * f.impact * (f.proposal ? mult[f.proposal.kind] ?? 1 : 1);

/** Consecutive shown cycles for a key, counting back from the latest one (each gap <= cycleGapDays). */
export function shownCycles(key: string, history: FlagLogRow[], through: string): { times: number; last: FlagLogRow | null } {
  const rows = history.filter((h) => h.key === key && h.shown && h.through_date < through).sort((a, b) => (a.through_date < b.through_date ? 1 : -1));
  if (!rows.length || addDays(rows[0].through_date, T.rank.cycleGapDays) < through) return { times: 0, last: rows[0] ?? null };
  let times = 1;
  for (let k = 1; k < rows.length; k++) { if (addDays(rows[k].through_date, T.rank.cycleGapDays) >= rows[k - 1].through_date) times++; else break; }
  return { times, last: rows[0] };
}

export interface Ranked { shown: Flag[]; safety: Flag[]; auto: Flag[]; reminders: Flag[]; held: { flag: Flag; reason: string }[]; notShown: Flag[] }

/**
 * The lifter marked this flag "Knew this": hold it unless it's 25%+ worse than when marked, (safety)
 * there's a newer occurrence than the one marked, or 28 days have passed.
 */
export function knownHeld(f: Flag, known: KnownMark[], through: string): string | null {
  const k = known.find((x) => x.flag_key === f.key);
  const marked = k ? localDayOf(k.marked_at) : "";
  if (!k || addDays(marked, T.rank.knownDays) <= through) return null;
  if (f.severity === "safety" || f.kind === "safety") {
    return f.evidence.to && k.evidence_to && f.evidence.to > k.evidence_to ? null : `you knew (marked ${marked})`;
  }
  const prev = k.magnitude ?? 0;
  if (f.magnitude > prev * (1 + T.rank.knownWorseBy) && f.magnitude > prev) return null;
  return `you knew (marked ${marked})`;
}

/**
 * The owner sided with the coach against this flag in the last 7 days: hold it back, unless it got
 * 10%+ worse or there is newer evidence than what was reviewed. Applies to safety flags too: the
 * owner decided (an undecided disagreement never holds anything back).
 */
export function ownerHeld(f: Flag, reviews: ReviewDecision[], through: string): string | null {
  const r = reviews.filter((x) => x.flag_key === f.key && x.status === "coach" && x.decided_at)
    .sort((a, b) => (a.decided_at! < b.decided_at! ? 1 : -1))[0];
  const decided = r ? localDayOf(r.decided_at!) : "";
  if (!r || addDays(decided, T.rank.repeatDays) <= through) return null;
  const prev = r.magnitude ?? 0;
  if (f.magnitude > prev * (1 + T.rank.worseBy) && f.magnitude > prev) return null;
  if (f.evidence.to && r.to && f.evidence.to > r.to) return null;
  return `you sided with the coach on ${decided}`;
}

export function rank(flags: Flag[], history: FlagLogRow[], changes: ChangeRow[], through: string, reviews: ReviewDecision[] = [], known: KnownMark[] = []): Ranked {
  const mult = kindMultipliers(changes);
  const held: Ranked["held"] = [];
  flags = flags.filter((f) => {
    const why = f.auto_apply ? null : knownHeld(f, known, through) ?? ownerHeld(f, reviews, through);
    if (why) held.push({ flag: f, reason: why });
    return !why;
  });
  const safety = flags.filter((f) => f.severity === "safety");
  const auto = flags.filter((f) => f.severity !== "safety" && f.auto_apply);
  const remindersByKey = new Map<string, Flag>();
  for (const f of flags.filter((x) => x.severity !== "safety" && !x.auto_apply && x.kind === "reminder")) {
    const cur = remindersByKey.get(f.key);
    if (!cur || score(f, mult) > score(cur, mult)) remindersByKey.set(f.key, f);
  }
  const reminders = [...remindersByKey.values()].sort((a, b) => score(b, mult) - score(a, mult)).slice(0, T.rank.maxReminders);
  const byKey = new Map<string, Flag>();
  for (const f of flags.filter((x) => x.severity !== "safety" && !x.auto_apply && x.kind !== "reminder")) {
    const cur = byKey.get(f.key);
    if (!cur || score(f, mult) > score(cur, mult)) byKey.set(f.key, f);
  }
  const live: Flag[] = [];
  for (const f of byKey.values()) {
    const { times, last } = shownCycles(f.key, history, through);
    if (last && addDays(last.through_date, T.rank.repeatDays) > through) {
      const prev = last.magnitude ?? 0;
      if (!(f.magnitude > prev * (1 + T.rank.worseBy) && f.magnitude > prev)) { held.push({ flag: f, reason: `shown ${last.through_date}; not worse` }); continue; }
    }
    if (times >= T.rank.escalateAfterShown) {
      const from = f.severity;
      const to = lower(from);
      live.push({ ...f, severity: to, title: `Repeating (${nth(times + 1)} time): ${f.title}`, repeat: { times: times + 1, escalatedFrom: from } });
    } else live.push({ ...f, repeat: times ? { times: times + 1, escalatedFrom: f.severity } : null });
  }
  live.sort((a, b) => score(b, mult) - score(a, mult));
  return { shown: live.slice(0, T.rank.maxShown), safety, auto, reminders, held, notShown: live.slice(T.rank.maxShown) };
}
