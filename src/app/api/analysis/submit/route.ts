import { rejectUnlessAnalysisToken } from "@/lib/analysis/auth";
import { refsProblem } from "@/lib/analysis/refs";
import { focusKeyOk } from "@/lib/coach/call";
import { MAX_ACTIONS, type NoticeRef, parseSubmitBody, questionLimitProblem, reviewCoverageProblem } from "@/lib/analysis/submit";
import { autoActions, coachFor, recordCalls, recordRun } from "@/lib/coach/detectors/record";
import { noteProblem } from "@/lib/analysis/note-check";
import { scanRecord } from "@/lib/coach/lab";
import { commitmentOddsProblem } from "@/lib/coach/odds";
import { liftSuggestionProblem, mergeSuggestions, type Suggestions } from "@/lib/coach/suggest";
import { hasCoachRun } from "@/lib/analysis/ready";
import { briefHeadline, briefSummary, composeBrief, noteMd, weeklyMd, type BriefCoach, type Changed, type NoticeLike, type ReviewLike } from "@/lib/coach/brief";
import { lastBrief } from "@/lib/coach/brief-record";
import { dataChanged } from "@/lib/cache";
import { adminClient } from "@/lib/supabase/admin";
import { addDays, localToday } from "@/lib/time";

/**
 * POST /api/analysis/submit
 * Body: { through_date, generated_at, philosophy_version, model, output: {...}, proposals?: { credits, actions, questions },
 *         coach?: { headline?, note_md?, memory_md, weekly?, weekly_review_md?, notices?, reviews?, commitments?, commitment_updates?, lift_suggestions? } }
 * With `coach`, everything is stored in one transaction (submit_coach_analysis). Without `note_md` the note is composed
 * here (ADR-090): code's brief (the facts, each said once) with the coach's findings and flag reviews; `weekly`
 * { verdict, next } composes the week's review around code's scorecard. Each run stores its brief's record.
 * Validation errors come back as 400 with a stable message so the caller can fix and retry.
 */
export async function POST(request: Request) {
  const denied = rejectUnlessAnalysisToken(request);
  if (denied) return denied;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "body must be JSON" }, { status: 400 });
  }
  const parsed = parseSubmitBody(body);
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
  const db = adminClient();
  // Coach runs: the detector layer for the same day. Its auto-applied data fixes (partial-log days)
  // go into the same transaction as audited, undoable actions; the flag log and changes after it.
  let detectors: Awaited<ReturnType<typeof coachFor>>["detectors"] | null = null;
  let suggestions: Suggestions | null = null;
  let adherence: Awaited<ReturnType<typeof coachFor>>["adherence"] | null = null;
  let allCommitments: { id: string; status: string; status_source: string | null }[] = [];
  let built: Awaited<ReturnType<typeof coachFor>> | null = null;
  if (parsed.fn === "submit_coach_analysis") {
    // Fail closed: without the detector run the review-coverage check, the day-one ref check, the
    // auto actions and the flag log would all be skipped. A 503 makes the scheduled task retry.
    try { built = await coachFor(db, String(parsed.args.p_through), parsed.focusKey, parsed.focus); detectors = built.detectors; suggestions = built.suggestions; adherence = built.adherence; allCommitments = built.adherence.all; }
    catch (e) { return Response.json({ error: `coach checks unavailable, retry shortly (${e instanceof Error ? e.message : String(e)})` }, { status: 503 }); }
    // A safety check that didn't run means pain and failure flags would silently be missing: refuse, retry.
    const failed = detectors.errors.find((e) => e.detector === "safety");
    if (failed) return Response.json({ error: `coach checks unavailable, retry shortly (the safety check failed to run: ${failed.message})` }, { status: 503 });
    // One coach run per day: a retry after a timeout or an overlapping run would store everything twice.
    const existing = await db.from("analyses").select("id, output").eq("through_date", String(parsed.args.p_through));
    if (existing.error) return Response.json({ error: `coach checks unavailable, retry shortly (${existing.error.message})` }, { status: 503 });
    if (hasCoachRun(existing.data)) return Response.json({ error: `already coached ${String(parsed.args.p_through)}: that day's coach run is stored; don't submit it again` }, { status: 409 });
    if (parsed.focusKey && !focusKeyOk(parsed.focusKey, built.detectors.flags, built.detectors.notShown)) {
      return Response.json({ error: `coach.focus_key ${parsed.focusKey} isn't a flag the call can take: send a key from coach.detectors.flags, or leave focus_key out` }, { status: 400 });
    }
    // A new commitment the data can score is priced at the lifter's recent rate (ADR-084): under 5% is refused,
    // naming the step that is within reach.
    const newCommitments = ((parsed.args.p_coach as Record<string, unknown>).commitments ?? []) as { text?: unknown; target?: unknown; check_on?: unknown }[];
    const op = commitmentOddsProblem(newCommitments, built.odds, String(parsed.args.p_through));
    if (op) return Response.json({ error: op }, { status: 400 });
  }
  if (parsed.fn === "submit_coach_analysis") {
    const coach = parsed.args.p_coach as { actions: unknown[]; reviews: { flag_key: string; flag?: unknown }[]; notices: { refs: NoticeRef[] }[] };
    const through = String(parsed.args.p_through);
    // Reviews are optional (ADR-098); one sent names a flag it was shown (same day, same detector run) and is
    // stored with a snapshot of the flag.
    if (detectors) {
      const problem = reviewCoverageProblem(coach.reviews, detectors.flags.map((f) => f.key));
      if (problem) return Response.json({ error: problem }, { status: 400 });
      const byKey = new Map(detectors.flags.map((f) => [f.key, f]));
      coach.reviews = coach.reviews.map((r) => {
        const f = byKey.get(r.flag_key)!;
        return { ...r, flag: { detector: f.detector, severity: f.severity, title: f.title, action: f.action, magnitude: f.magnitude, to: f.evidence.to } };
      });
      coach.actions = [...coach.actions, ...autoActions(detectors, coach.actions)].slice(0, MAX_ACTIONS);
    }
    // Questions (ADR-045): one open at a time, two a week, never a repeat. A failed read fails closed (retry).
    const newQs = ((parsed.args.p_coach as Record<string, unknown>).questions ?? []) as { question: string }[];
    if (newQs.length) {
      const prior = await db.from("coach_questions").select("question, asked_on, status").or(`status.eq.open,asked_on.gte.${addDays(through, -90)}`);
      if (prior.error) return Response.json({ error: `coach checks unavailable, retry shortly (${prior.error.message})` }, { status: 503 });
      const qp = questionLimitProblem(newQs, prior.data ?? [], through);
      if (qp) return Response.json({ error: qp }, { status: 400 });
    }
    // Commitments the data can decide are scored from the data (ADR-045), overriding the coach's own call;
    // a status the lifter set is never touched.
    if (adherence) {
      const pc = parsed.args.p_coach as Record<string, unknown>;
      const ups = new Map(((pc.commitment_updates ?? []) as { id: string; status: string; outcome?: string }[]).map((u) => [u.id, u]));
      for (const c of allCommitments) {
        const ev = adherence.evidence[c.id];
        if (!ev?.status || c.status_source === "lifter" || c.status === "dropped") continue;
        if (c.status === "open") ups.set(c.id, { id: c.id, status: ev.status, outcome: `Scored from data: ${ev.line}.` });
        else ups.delete(c.id);   // already closed: the stored status changes only while open; the display uses the data's
      }
      pc.commitment_updates = [...ups.values()];
    }
    let refs: string | null;
    try { refs = await refsProblem(db, coach.notices, through, detectors?.dayOne ?? null); }
    catch (e) { return Response.json({ error: `coach checks unavailable, retry shortly (${e instanceof Error ? e.message : String(e)})` }, { status: 503 }); }
    if (refs) return Response.json({ error: refs }, { status: 400 });
    // The note checker (ADR-083): Testing lines called on a date code gives, no calorie numbers, no money. Each 400
    // says exactly what to change. Never a demand for a finding: zero flags is a normal day (ADR-098).
    const ctx = built ? { through, callDays: built.lab?.callDays ?? [], newFinding: null, wins: built.wins } : null;
    if (built && ctx) {
      // headline and note_md travel with the output (parseSubmitBody); memory, the weekly review and the notices with p_coach.
      const words = { ...(parsed.args.p_coach as Record<string, unknown>), ...((parsed.args.p_output as { coach?: object }).coach ?? {}), weekly: parsed.weekly ?? undefined };
      const np = noteProblem(words, ctx);
      if (np) return Response.json({ error: np }, { status: 400 });
      // The scan the coach saw, stored with the run, so tomorrow's lab notebook can follow each hypothesis.
      if (built.scan) parsed.args.p_output = { ...(parsed.args.p_output as object), scan: scanRecord(built.scan) };
    }
    // Per-set "Try" numbers (ADR-024): the engine's, with the coach's adjustments inside their limits.
    // Stored in the analysis output so they land in the same transaction as the run.
    const adjust = (parsed.args.p_coach as Record<string, unknown>).lift_suggestions;
    delete (parsed.args.p_coach as Record<string, unknown>).lift_suggestions;
    const lsProblem = liftSuggestionProblem(adjust, suggestions?.items ?? []);
    if (lsProblem) return Response.json({ error: lsProblem }, { status: 400 });
    // `gym`: the gym the Try numbers are in (the toggle when made, ADR-096), so another gym's logger converts them.
    if (suggestions?.items.length) parsed.args.p_output = { ...(parsed.args.p_output as object), lift_suggestions: mergeSuggestions(suggestions, adjust), gym: built?.gym?.gym ?? "college" };
    // The brief (ADR-090): what code says this morning, each fact once; stored with every run so tomorrow's
    // note says only what changed. Without note_md it is the note, with the coach's findings and reviews in it.
    if (built && ctx) {
      const pc = parsed.args.p_coach as { notices?: NoticeLike[]; reviews?: ReviewLike[]; weekly_review_md?: string };
      const later = await db.from("workout_sessions").select("day, day_name").gt("day", through).order("day");
      const brief = composeBrief({ ...(built as unknown as BriefCoach), loggedSinceThrough: later.error ? null : (later.data ?? []) as { day: string; day_name: string }[] },
        through, lastBrief(built.raw, through), changedTries(adjust));
      const out = parsed.args.p_output as { summary?: unknown; insights?: unknown; coach: { headline: string | null; note_md: string | null } };
      if (parsed.compose) {
        const note = noteMd(brief, { notices: pc.notices, reviews: pc.reviews });
        out.coach = { headline: out.coach.headline ?? briefHeadline(brief, pc.notices), note_md: note };
        if (typeof out.summary !== "string" || !out.summary.trim()) out.summary = briefSummary(brief);
        // The coach's findings are its notices (stored and shown on Coach); the old per-area insights are optional.
        if (!Array.isArray(out.insights)) out.insights = [];
        const np = noteProblem({ note_md: note }, ctx);
        if (np) return Response.json({ error: np }, { status: 400 });
      }
      if (parsed.weekly) pc.weekly_review_md = weeklyMd(built as unknown as Parameters<typeof weeklyMd>[0], parsed.weekly);
      parsed.args.p_output = { ...out, brief: brief.record };
    }
  }
  const { data, error } = await db.rpc(parsed.fn, parsed.args);
  if (error) return Response.json({ error: error.message }, { status: error.code === "23505" ? 409 : 400 });
  if (detectors) {
    const problems = await recordRun(db, String(data), detectors).catch((e: unknown) => [String(e)]);
    if (problems.length) console.error("detector record", problems);
  }
  if (built && built.today === localToday()) {
    // Today's call (only for the current morning: a back-dated submit never writes a past day's call) (ADR-046): stored if the schedule hasn't yet, past calls scored. Never fails the submit.
    const problems = await recordCalls(db, built).catch((e: unknown) => [String(e)]);
    if (problems.length) console.error("call record", problems);
  }
  dataChanged(); // the dashboard shows the new note, flags and Try numbers on the next visit (ADR-035)
  return Response.json({ id: data });
}

/** The coach's Try changes this run, by exercise, for the brief's next-session line. */
function changedTries(adjust: unknown): Changed {
  const out: Changed = {};
  if (!Array.isArray(adjust)) return out;
  for (const a of adjust as { exercise?: unknown; sets?: unknown; reason?: unknown }[]) {
    if (typeof a?.exercise !== "string" || !Array.isArray(a.sets)) continue;
    const sets = (a.sets as { weight?: unknown; reps?: unknown }[]).filter((x) => typeof x?.weight === "number" && typeof x?.reps === "number") as { weight: number; reps: number }[];
    if (sets.length) out[a.exercise] = { sets, reason: typeof a.reason === "string" ? a.reason : "" };
  }
  return out;
}
