import "server-only";
/**
 * Storing a run's detector output (called by POST /api/analysis/submit with the admin client):
 * - before the submit: partial-log days become set_day_status actions in the same transaction;
 * - after it: the flag log (dedupe/escalation), new proposals, auto-applied changes, expired
 *   proposals and evaluations of past changes (closing the loop).
 * Nothing here can fail the submit: errors are returned for logging only.
 */
import type { Db } from "../../db";
import { dataChanged } from "../../cache";
import { addDays } from "../../time";
import { buildCoach } from "..";
import { loadCoachRaw } from "../load";
import { isProbeKind, type DetectorResult } from ".";
import { COACH_FOCUS_NOTE, type Call, type CoachFocus } from "../call";

/** The whole coach context for `through` (strict load). Throws when the data can't be loaded: the submit must not go ahead unchecked. */
/** `focusKey`: the coach's Today's focus when it beats the computed call (ADR-052): that flag becomes today's call. */
/** The raw rows ride along (`raw`): the brief rebuilds yesterday's from them on its first run (ADR-090). */
export async function coachFor(db: Db, through: string, focusKey: string | null = null, focus: CoachFocus | null = null) {
  const raw = await loadCoachRaw(db, through, { strict: true });
  return Object.assign(buildCoach(raw, { focusKey, focus }), { raw });
}

/** set_day_status actions for days the partial-log detector marked, unless the coach already sent one. */
export function autoActions(d: DetectorResult, existing: unknown[]): Record<string, unknown>[] {
  const days = new Set(existing.flatMap((a) => (a && typeof a === "object" && (a as { action?: string }).action === "set_day_status" ? [String((a as { day?: string }).day)] : [])));
  return d.autoApplied.filter((f) => f.detector === "partial_log" && f.evidence.from && !days.has(f.evidence.from))
    .map((f) => ({ action: "set_day_status", day: f.evidence.from, status: "incomplete", reason: `Auto (partial-log detector): ${f.title}` }));
}

export async function recordRun(db: Db, analysisId: string, d: DetectorResult): Promise<string[]> {
  const errors: string[] = [];
  const shownIds = new Set([...d.flags, ...d.reminders].map((f) => f.id));
  const autoIds = new Set(d.autoApplied.map((f) => f.id));
  const displayed = new Map([...d.flags, ...d.autoApplied].map((f) => [f.id, f]));
  const rows = d.all.map((f) => {
    const shown = displayed.get(f.id) ?? f;
    return {
      analysis_id: analysisId, through_date: d.through, key: f.key, detector: f.detector, area: f.area,
      severity: shown.severity, confidence: f.confidence, magnitude: f.magnitude,
      shown: shownIds.has(f.id) || autoIds.has(f.id), escalated: !!shown.repeat && shown.severity !== f.severity, flag: shown,
    };
  });
  if (rows.length) { const r = await db.from("coach_flag_log").insert(rows); if (r.error) errors.push(`flag log: ${r.error.message}`); }

  const changes: Record<string, unknown>[] = [
    ...d.proposals.map((p) => ({ analysis_id: analysisId, key: p.key, kind: p.kind, size: p.size, title: p.title.slice(0, 300), detail: p.detail.slice(0, 2000),
      metric: p.metric, direction: p.direction, baseline: p.baseline, status: "proposed", created_on: d.today })),
    ...d.autoApplied.flatMap((f) => (f.proposal ? [{ analysis_id: analysisId, key: f.proposal.key, kind: f.proposal.kind, size: "small", title: f.proposal.title.slice(0, 300),
      detail: f.proposal.detail.slice(0, 2000), metric: f.proposal.metric, direction: f.proposal.direction, baseline: f.proposal.baseline,
      status: "auto_applied", created_on: d.today, applied_on: d.today }] : [])),
  ];
  for (const c of changes) {
    // Auto-applied keys carry the exposure date, so one row per change; proposals are unique while open.
    const dup = await db.from("coach_changes").select("id").eq("key", String(c.key)).in("status", c.status === "proposed" ? ["proposed"] : ["auto_applied"]).limit(1);
    if (dup.data?.length) continue;
    const r = await db.from("coach_changes").insert(c);
    if (r.error) errors.push(`change ${String(c.key)}: ${r.error.message}`);
  }

  // Proposals nobody decided on whose detector stopped firing two weeks ago expire.
  const firing = new Set(d.all.flatMap((f) => (f.proposal ? [f.proposal.key] : [])));
  for (const o of d.openProposals) {
    // A proposal that acts on Accept and no longer fires (a probe that is no longer today's pick, an order the lifter
    // stopped using) expires at once.
    if (firing.has(o.key) || (!isProbeKind(o.kind) && addDays(o.created_on, 14) > d.through)) continue;
    const r = await db.from("coach_changes").update({ status: "expired" }).eq("id", o.id).eq("status", "proposed");
    if (r.error) errors.push(`expire ${o.key}: ${r.error.message}`);
  }
  for (const e of d.evaluations) {
    const r = await db.from("coach_changes").update({ evaluation: e.evaluation, evaluated_on: d.through }).eq("id", e.change.id).is("evaluated_on", null);
    if (r.error) errors.push(`evaluate ${e.change.key}: ${r.error.message}`);
  }
  return errors;
}

type Coach = ReturnType<typeof buildCoach>;

/**
 * Store today's call and score past ones (ADR-046). Called by the ingest schedule (so a call exists even
 * on a day the coach doesn't run) and by the submit. Nothing here can fail its caller: errors are returned.
 */
export async function recordCalls(db: Db, coach: Coach): Promise<string[]> {
  const errors: string[] = [];
  const w = coach.calls.writes;
  const row = (c: Call) => ({ day: c.day, kind: c.kind, key: c.key, action: c.action, number: c.number, metric: c.metric,
    direction: c.direction, baseline: c.baseline, check_on: c.check_on,
    // Always written: a safety call replacing the coach's focus must not keep its "set by the coach" note,
    // or the next mornings would hold it as the coach's focus until its check date.
    note: c.source === "coach" ? COACH_FOCUS_NOTE : null });
  if (w.insert) {
    const r = await db.from("coach_calls").upsert(row(w.insert), { onConflict: "day", ignoreDuplicates: true });
    if (r.error) errors.push(`call insert: ${r.error.message}`);
  }
  if (w.replace) {
    const r = await db.from("coach_calls").update(row(w.replace.call)).eq("id", w.replace.id).is("result", null);
    if (r.error) errors.push(`call replace: ${r.error.message}`);
  }
  if (w.recheck) {
    const r = await db.from("coach_calls").update({ check_on: w.recheck.check_on }).eq("id", w.recheck.id).is("result", null);
    if (r.error) errors.push(`call recheck: ${r.error.message}`);
  }
  for (const e of w.evaluate) {
    const r = await db.from("coach_calls").update({ result: e.judged.result, before: e.judged.before, after: e.judged.after,
      note: e.judged.note.slice(0, 500), evaluated_on: coach.through }).eq("id", e.id);
    if (r.error) errors.push(`call evaluate: ${r.error.message}`);
  }
  return errors;
}

/**
 * The ingest schedule's step (ADR-046): today's call from data through yesterday. Rebuilt only when this
 * run ingested something or no stored call covers today, so the 15-minute schedule stays cheap.
 */
export async function recordTodaysCall(db: Db, ingested: number, today: string): Promise<string[]> {
  if (!ingested) {
    // Nothing new came in: skip when today's call is stored or a stored call is still running.
    const r = await db.from("coach_calls").select("day, check_on").order("day", { ascending: false }).limit(1);
    if (r.error) return [`call check: ${r.error.message}`];
    const top = r.data?.[0] as { day: string; check_on: string } | undefined;
    if (top && (top.day === today || top.check_on >= today)) return [];
  }
  const coach = await coachFor(db, addDays(today, -1));
  const w = coach.calls.writes;
  const errors = await recordCalls(db, coach);
  if (w.insert || w.replace || w.recheck || w.evaluate.length) dataChanged();   // Today shows the stored call on the next visit
  return errors;
}
