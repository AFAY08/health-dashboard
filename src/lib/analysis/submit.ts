import { FOCUS_METRICS, focusMetricOk, type CoachFocus } from "../coach/call";
import { addDays, isDay } from "../time";
import { isLoggingChore } from "../coach/commitments";
import { T } from "../coach/detectors/config";

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/**
 * Body checks for POST /api/analysis/submit, in order; the first failure is returned.
 * The messages are part of the contract: the scheduled task reads them to fix and retry.
 */
const RULES: [field: string, ok: (v: unknown) => boolean, message: string][] = [
  ["through_date", isDay, "through_date must be YYYY-MM-DD"],
  ["generated_at", (v) => typeof v === "string" && !Number.isNaN(Date.parse(v)), "generated_at must be the timestamp from the input"],
  ["philosophy_version", (v) => typeof v === "string", "philosophy_version is required (from training_v7.philosophy.version)"],
  ["output", isObject, "output must be an object"],
  ["proposals", (v) => v === undefined || isObject(v), "proposals must be an object"],
];

const DOMAINS = ["training", "recovery", "sleep", "nutrition", "activity", "body", "life", "other"];
const STATUSES = ["done", "missed", "skipped", "dropped", "open"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v: unknown, max: number) => typeof v === "string" && v.trim().length > 0 && v.length <= max;
const MAX_MD = 40000;

/**
 * The optional `coach` block (the AI coach run). Returns the first problem, or null.
 * headline + note_md + memory_md are required whenever the block is sent.
 */
const LOGGING_Q = /\b(log(ged|ging|s)?|weigh(ed)?[- ]?in|tracker|watch (on|off)|tracked|tracking|recorded|missing (data|entries|rir)|data (quality|gap)|fill(ed)? (in|out))\b/i;
const STOP = new Set(["the", "and", "you", "your", "did", "does", "was", "were", "are", "how", "what", "when", "why", "that", "this", "for", "with", "feel", "felt", "any", "have", "had", "today", "yesterday", "last", "next", "session",
  "from", "now", "still", "into", "will", "about", "then", "than", "there", "their", "they", "been", "being", "should", "would", "could",
  "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec", "january", "february", "march", "april", "june", "july", "august", "september", "october", "november", "december",
  "mon", "tue", "wed", "thu", "fri", "sat", "sun", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "week", "night", "morning"]);
/** A crude stem, so "leaned" and "leaning", "squats" and "squat" match. */
const stem = (w: string) => {
  if (/(?:ch|sh|x|z|ss)es$/.test(w)) return w.slice(0, -2);              // presses, crunches → press, crunch
  if (/ss$/.test(w)) return w;                                              // press stays press
  const m = /(ing|ed)$/.exec(w);
  if (m) return w.length - m[1].length >= 4 ? w.slice(0, -m[1].length) : w;  // leaning → lean; "bed" stays
  return /s$/.test(w) && w.length - 1 >= 3 ? w.slice(0, -1) : w;            // knees, lunges, raises → knee, lunge, raise
};
const words = (q: string) => new Set(q.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w)).map(stem));
/**
 * Two questions are the same when most of their content words are (Jaccard >= 0.6), or when a question
 * of 3+ content words is mostly inside the other (>= 75% of the shorter one's words): the coach re-asked
 * a dismissed question in longer words on 2026-12-07 (Jaccard 0.41). Dates, weekdays and stopwords are
 * dropped; "squat" vs "bench" still differ.
 */
export const sameQuestion = (a: string, b: string) => {
  const x = words(a), y = words(b);
  if (!x.size || !y.size) return a.trim().toLowerCase() === b.trim().toLowerCase();
  const inter = [...x].filter((w) => y.has(w)).length;
  const small = Math.min(x.size, y.size);
  const jaccard = inter / (x.size + y.size - inter);
  return jaccard >= 0.6 || (small >= 3 && inter / small >= 0.75 && jaccard >= 0.35);
};

/**
 * Question limits against what is already stored (ADR-045): at most T.questions.maxOpen open (including
 * new ones), at most T.questions.maxPerWeek asked in the 7 days ending at the run's day, never one asked before.
 */
export function questionLimitProblem(qs: { question: string }[], existing: { question: string; asked_on: string; status: string }[], through: string): string | null {
  if (!qs.length) return null;
  const open = existing.filter((q) => q.status === "open").length;
  if (open + qs.length > T.questions.maxOpen) return `coach.questions: at most ${T.questions.maxOpen} open at a time (${open} already open); ask nothing new`;
  // asked_on is the run's day (through + 1): the 7 days are through - 5 .. through + 1.
  const week = existing.filter((q) => q.asked_on >= addDays(through, -5)).length;
  if (week + qs.length > T.questions.maxPerWeek) return `coach.questions: at most ${T.questions.maxPerWeek} a week (${week} asked in the last 7 days); ask nothing new`;
  for (const [i, q] of qs.entries()) {
    const dup = existing.find((e) => sameQuestion(e.question, q.question));
    if (dup) return `coach.questions[${i}] was already asked on ${dup.asked_on}: never repeat a question; drop it`;
  }
  return null;
}

export function coachProblem(c: unknown, through: unknown): string | null {
  if (!isObject(c) || Array.isArray(c)) return "coach must be an object";
  // Without note_md the server composes the note from the brief and the coach's findings (ADR-090); a note
  // written whole (the older way) still needs its headline.
  if (c.note_md !== undefined && c.note_md !== null) {
    if (!str(c.headline, 200)) return "coach.headline is required (one line, at most 200 characters)";
    if (!str(c.note_md, MAX_MD)) return "coach.note_md is required (today's coaching note, markdown)";
  } else if (c.headline !== undefined && c.headline !== null && !str(c.headline, 200)) return "coach.headline must be one line, at most 200 characters, when sent";
  if (!str(c.memory_md, MAX_MD)) return "coach.memory_md is required (the full updated Coach Memory, markdown)";
  if (c.weekly_review_md !== undefined && !str(c.weekly_review_md, MAX_MD)) return "coach.weekly_review_md must be non-empty markdown when sent";
  if (c.weekly !== undefined && c.weekly !== null) {
    const w = c.weekly;
    if (!isObject(w) || Array.isArray(w)) return "coach.weekly must be an object { verdict, next }";
    if (!str(w.verdict, 2000)) return "coach.weekly.verdict is required (is it working, in your words, at most 2000 characters)";
    if (!str(w.next, 1000)) return "coach.weekly.next is required (next week's one focus, at most 1000 characters)";
    if (c.weekly_review_md !== undefined) return "send coach.weekly or coach.weekly_review_md, not both";
  }
  if (c.focus_key !== undefined && c.focus_key !== null && !str(c.focus_key, 120)) return "coach.focus_key must be a flag key (at most 120 characters) or run_plan";
  if (c.focus !== undefined && c.focus !== null) {
    const f = c.focus;
    if (!isObject(f) || Array.isArray(f)) return "coach.focus must be an object { action, metric, direction, number? }";
    if (!str(f.action, 300)) return "coach.focus.action is required (what to do, at most 300 characters)";
    if (!focusMetricOk(f.metric)) return `coach.focus.metric must be one of ${FOCUS_METRICS.join(", ")} or e1rm:<lift>`;
    if (f.direction !== "up" && f.direction !== "down") return "coach.focus.direction must be up or down";
    if (f.number !== undefined && f.number !== null && !str(f.number, 300)) return "coach.focus.number must be text (at most 300 characters)";
    if (c.focus_key) return "send coach.focus or coach.focus_key, not both";
  }
  const list = c.commitments ?? [];
  if (!Array.isArray(list)) return "coach.commitments must be an array";
  if (list.length > 3) return "coach.commitments: at most 3 new commitments per run";
  for (const [i, x] of list.entries()) {
    if (!isObject(x)) return `coach.commitments[${i}] must be an object`;
    if (!DOMAINS.includes(String(x.domain))) return `coach.commitments[${i}].domain must be one of ${DOMAINS.join(", ")}`;
    if (!str(x.text, 300)) return `coach.commitments[${i}].text is required (what to do, at most 300 characters)`;
    if (!str(x.target, 300)) return `coach.commitments[${i}].target is required (how it will be checked, measurable)`;
    if (isLoggingChore({ text: String(x.text) })) return `coach.commitments[${i}] is a logging chore (log, weigh in, wear the watch, track, answer questions): not a commitment; drop it`;
    if (!isDay(x.check_on) || (isDay(through) && x.check_on < through)) return `coach.commitments[${i}].check_on must be YYYY-MM-DD, on or after through_date`;
    if (x.area_id !== undefined && x.area_id !== null && !(typeof x.area_id === "string" && UUID.test(x.area_id))) return `coach.commitments[${i}].area_id must be a life area id`;
  }
  const ups = c.commitment_updates ?? [];
  if (!Array.isArray(ups)) return "coach.commitment_updates must be an array";
  for (const [i, x] of ups.entries()) {
    if (!isObject(x) || typeof x.id !== "string" || !UUID.test(x.id)) return `coach.commitment_updates[${i}].id must be a commitment id`;
    if (!STATUSES.includes(String(x.status))) return `coach.commitment_updates[${i}].status must be one of ${STATUSES.join(", ")}`;
    if (x.outcome !== undefined && !(typeof x.outcome === "string" && x.outcome.length <= 500)) return `coach.commitment_updates[${i}].outcome must be text (at most 500 characters)`;
  }
  const acts = c.actions ?? [];
  if (!Array.isArray(acts)) return "coach.actions must be an array";
  if (acts.length > MAX_ACTIONS) return `coach.actions: at most ${MAX_ACTIONS} per run`;
  for (const [i, a] of acts.entries()) { const p = actionProblem(a, i); if (p) return p; }
  const qs = c.questions ?? [];
  if (!Array.isArray(qs)) return "coach.questions must be an array";
  if (qs.length > MAX_QUESTIONS) return `coach.questions: at most ${MAX_QUESTIONS} per run`;
  for (const [i, q] of qs.entries()) {
    if (!isObject(q)) return `coach.questions[${i}] must be an object`;
    if (!(typeof q.question === "string" && q.question.trim().length >= 3 && q.question.length <= 400)) return `coach.questions[${i}].question is required (3 to 400 characters)`;
    if (q.domain !== undefined && !QUESTION_DOMAINS.includes(String(q.domain))) return `coach.questions[${i}].domain must be one of ${QUESTION_DOMAINS.join(", ")}`;
    if (q.why !== undefined && q.why !== null && !(typeof q.why === "string" && q.why.length <= 400)) return `coach.questions[${i}].why must be text (at most 400 characters)`;
    if (q.changes !== "next_session" && q.changes !== "open_call") return `coach.questions[${i}].changes must be next_session or open_call (ask only if the answer changes the next session or an open call)`;
    if (LOGGING_Q.test(String(q.question))) return `coach.questions[${i}] is about logging or data quality: never ask those; drop it`;
  }
  const revs = c.reviews ?? [];
  if (!Array.isArray(revs)) return "coach.reviews must be an array";
  for (const [i, r] of revs.entries()) {
    if (!isObject(r) || !str(r.flag_key, 200)) return `coach.reviews[${i}].flag_key is required (the key of a flag in coach.detectors.flags)`;
    if (!VERDICTS.includes(String(r.verdict))) return `coach.reviews[${i}].verdict must be agree, disagree or context`;
    if (!(typeof r.reason === "string" && r.reason.trim().length >= 3 && r.reason.length <= 600)) return `coach.reviews[${i}].reason is required (3 to 600 characters; for disagree, the evidence)`;
  }
  const keys = revs.map((r) => (r as { flag_key: string }).flag_key);
  const dup = keys.find((k, i) => keys.indexOf(k) !== i);
  if (dup) return `coach.reviews: one review per flag (${dup} appears twice)`;
  const nots = c.notices ?? [];
  if (!Array.isArray(nots)) return "coach.notices must be an array";
  if (nots.length > MAX_NOTICES) return `coach.notices: at most ${MAX_NOTICES} coach flags per run`;
  for (const [i, n] of nots.entries()) { const p = noticeProblem(n, i); if (p) return p; }
  return null;
}

export const MAX_QUESTIONS = 5;
/** Up to 7 findings of the coach's own a run (the owner, 2026-12-11: more AI analysis of the data; was 3). */
export const MAX_NOTICES = 7;
const VERDICTS = ["agree", "disagree", "context"];
/** Detector areas a coach flag may use. Never "safety": safety flags are the detectors' job. */
export const NOTICE_AREAS = ["training", "body", "nutrition", "sleep", "recovery", "data", "commitments", "patterns", "other"];
const SEVERITIES = ["high", "medium", "low"];
export const REF_KINDS = ["note", "session", "day", "metric", "exercise"] as const;
export type NoticeRef = { kind: (typeof REF_KINDS)[number]; id: string; day?: string };

/** The table keeps an action and a due (both required there); a flag sent without them stores neutral words. */
const withDefaults = (n: Record<string, unknown>) => ({ ...n, action: typeof n.action === "string" && n.action.trim().length >= 3 ? n.action : "None: information only.",
  due: typeof n.due === "string" && n.due.trim() ? n.due : "today" });

/** One coach flag (coach.notices[i]). Returns the problem, or null. */
export function noticeProblem(n: unknown, i: number): string | null {
  const at = `coach.notices[${i}]`;
  if (!isObject(n)) return `${at} must be an object`;
  if (!str(n.title, 200)) return `${at}.title is required (what happened, one line, at most 200 characters)`;
  if (n.severity === "safety") return `${at}.severity can't be safety (safety flags come only from the detectors)`;
  if (!SEVERITIES.includes(String(n.severity))) return `${at}.severity must be high, medium or low`;
  if (!NOTICE_AREAS.includes(String(n.area))) return `${at}.area must be one of ${NOTICE_AREAS.join(", ")}`;
  if (!SEVERITIES.includes(String(n.confidence))) return `${at}.confidence must be high, medium or low`;
  if (!str(n.evidence, 1500)) return `${at}.evidence is required (the numbers and where they come from, at most 1500 characters)`;
  // A flag says what happened, not what to do (ADR-098): action and due are optional.
  if (n.action !== undefined && n.action !== null && !str(n.action, 600)) return `${at}.action must be text, at most 600 characters, when sent`;
  if (n.due !== undefined && n.due !== null && !str(n.due, 120)) return `${at}.due must be text, at most 120 characters, when sent`;
  if (!Array.isArray(n.refs) || n.refs.length < 1 || n.refs.length > 10) return `${at}.refs must list 1 to 10 rows the flag rests on`;
  for (const [k, r] of n.refs.entries()) {
    if (!isObject(r) || !REF_KINDS.includes(r.kind as NoticeRef["kind"])) return `${at}.refs[${k}].kind must be one of ${REF_KINDS.join(", ")}`;
    if (!str(r.id, 120)) return `${at}.refs[${k}].id is required`;
    if ((r.kind === "note" || r.kind === "session") && !UUID.test(String(r.id))) return `${at}.refs[${k}].id must be a ${r.kind} id from the input`;
    if (r.kind === "day" && !isDay(r.id)) return `${at}.refs[${k}].id must be YYYY-MM-DD for kind day`;
    if (r.kind === "metric" && !isDay(r.day)) return `${at}.refs[${k}].day (YYYY-MM-DD) is required for kind metric`;
  }
  return null;
}

/**
 * Reviews are optional (ADR-098: the coach writes flags, it doesn't grade code's); one sent must name a flag it was shown. `flags` = the detector layer's
 * shown flags for the same through date. Returns the problem, or null.
 */
export function reviewCoverageProblem(reviews: unknown[], flagKeys: string[]): string | null {
  const got = reviews.map((r) => String((r as { flag_key?: unknown }).flag_key));
  const unknown = got.findIndex((k) => !flagKeys.includes(k));
  if (unknown >= 0) return `coach.reviews[${unknown}].flag_key is not one of today's flags (${got[unknown]})`;
  return null;
}
const QUESTION_DOMAINS = ["training", "recovery", "sleep", "nutrition", "activity", "body", "life", "general"];

const SCOPES = ["session", "exercise", "set", "metric", "sleep", "day"];
const KINDS = ["different_gym", "different_equipment", "estimated_load", "form_change", "partial_log", "device_error", "bad_reading", "typo", "other"];
const EFFECTS = ["not_comparable", "exclude"];
const FIELDS = ["weight", "reps", "rir", "rest_min"];
export const MAX_ACTIONS = 20;

/** One coach action (flag_data, clear_flag, set_day_status, propose_correction). Returns the problem, or null. */
export function actionProblem(a: unknown, i: number): string | null {
  const at = `coach.actions[${i}]`;
  if (!isObject(a)) return `${at} must be an object`;
  if (!str(a.reason, 500)) return `${at}.reason is required (why, with the evidence; at most 500 characters)`;
  const uuid = (k: string) => typeof a[k] === "string" && UUID.test(a[k] as string);
  switch (a.action) {
    case "flag_data": {
      if (!SCOPES.includes(String(a.scope))) return `${at}.scope must be one of ${SCOPES.join(", ")}`;
      if (!KINDS.includes(String(a.kind))) return `${at}.kind must be one of ${KINDS.join(", ")}`;
      if (!EFFECTS.includes(String(a.effect))) return `${at}.effect must be not_comparable or exclude`;
      if (["session", "exercise", "set"].includes(String(a.scope)) && !uuid("session_id")) return `${at}.session_id is required for scope ${a.scope}`;
      if (["exercise", "set"].includes(String(a.scope)) && !str(a.exercise, 120)) return `${at}.exercise is required for scope ${a.scope}`;
      if (a.scope === "set" && !(Number.isInteger(a.set_no) && (a.set_no as number) >= 1)) return `${at}.set_no is required for scope set`;
      if (["metric", "sleep", "day"].includes(String(a.scope)) && !isDay(a.day)) return `${at}.day (YYYY-MM-DD) is required for scope ${a.scope}`;
      if (a.scope === "metric" && !str(a.metric, 80)) return `${at}.metric is required for scope metric`;
      return null;
    }
    case "clear_flag":
      return uuid("flag_id") ? null : `${at}.flag_id must be an active flag id`;
    case "set_day_status":
      if (!isDay(a.day)) return `${at}.day must be YYYY-MM-DD`;
      return ["complete", "incomplete", "auto"].includes(String(a.status)) ? null : `${at}.status must be complete, incomplete or auto`;
    case "propose_correction":
      if (!uuid("session_id") || !str(a.exercise, 120) || !(Number.isInteger(a.set_no) && (a.set_no as number) >= 1)) return `${at} needs session_id, exercise and set_no`;
      if (!FIELDS.includes(String(a.field))) return `${at}.field must be one of ${FIELDS.join(", ")}`;
      return typeof a.new_value === "number" && Number.isFinite(a.new_value) && a.new_value >= 0 ? null : `${at}.new_value must be a number >= 0`;
    default:
      return `${at}.action must be flag_data, clear_flag, set_day_status or propose_correction`;
  }
}

/** RPC name and arguments, or the first validation message. */
export function parseSubmitBody(body: unknown): { ok: true; fn: "submit_analysis" | "submit_coach_analysis"; args: Record<string, unknown>; focusKey: string | null; focus: CoachFocus | null;
  /** The server composes the note (no note_md sent, ADR-090), and the week's review from `weekly` when sent. */
  compose: boolean; weekly: { verdict: string; next: string } | null } | { ok: false; error: string } {
  if (!isObject(body) || Array.isArray(body)) return { ok: false, error: "body must be a JSON object" };
  for (const [field, ok, message] of RULES) if (!ok(body[field])) return { ok: false, error: message };
  if (body.coach !== undefined) {
    const problem = coachProblem(body.coach, body.through_date);
    if (problem) return { ok: false, error: problem };
  }
  const coach = body.coach as Record<string, unknown> | undefined;
  const compose = !!coach && (coach.note_md === undefined || coach.note_md === null);
  // headline and note_md live with the analysis output (dashboard + vault read them from there); a composed note is
  // filled in by the route before the write.
  const output = coach ? { ...(body.output as object), coach: { headline: coach.headline ?? null, note_md: coach.note_md ?? null } } : body.output;
  const w = coach && isObject(coach.weekly) ? coach.weekly : null;
  return {
    ok: true,
    compose,
    weekly: w ? { verdict: String(w.verdict), next: String(w.next) } : null,
    // The coach's Today's focus when it beats the computed call: stored as the call (ADR-052), never sent to SQL.
    focusKey: coach && typeof coach.focus_key === "string" ? coach.focus_key.trim() : null,
    focus: coach && isObject(coach.focus) ? { action: String((coach.focus as Record<string, unknown>).action), metric: String((coach.focus as Record<string, unknown>).metric),
      direction: (coach.focus as Record<string, unknown>).direction as "up" | "down", number: typeof (coach.focus as Record<string, unknown>).number === "string" ? String((coach.focus as Record<string, unknown>).number) : null } : null,
    fn: coach ? "submit_coach_analysis" : "submit_analysis",
    args: {
      p_through: body.through_date,
      p_generated_at: body.generated_at,
      p_output: output,
      // Free text from the caller; anything that isn't a string is recorded as "unknown".
      p_model: typeof body.model === "string" ? body.model.slice(0, 100) : "unknown",
      p_philosophy_version: body.philosophy_version,
      p_proposals: body.proposals ?? null,
      ...(coach ? { p_coach: { memory_md: coach.memory_md, weekly_review_md: coach.weekly_review_md, commitments: coach.commitments ?? [], commitment_updates: coach.commitment_updates ?? [], actions: coach.actions ?? [], questions: coach.questions ?? [], reviews: coach.reviews ?? [], notices: ((coach.notices ?? []) as Record<string, unknown>[]).map(withDefaults), ...(coach.lift_suggestions !== undefined && coach.lift_suggestions !== null ? { lift_suggestions: coach.lift_suggestions } : {}) } } : {}),
    },
  };
}
