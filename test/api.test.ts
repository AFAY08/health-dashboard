/**
 * Contract tests for the analysis API used by the Claude scheduled task.
 * The database is replaced by a recording fake; these pin status codes, messages and RPC arguments.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: { fn: string; args: unknown }[] = [];
let rpcResult: Record<string, { data?: unknown; error?: { message: string } | null }> = {};
/** Rows a table returns (filters are ignored); every other table is empty. */
let tableRows: Record<string, unknown[]> = {};
/** Tables whose every query fails with this message. */
let tableErrors: Record<string, string> = {};
/** Chainable table query that resolves to `rows` (the coach loader reads tables). */
function emptyQuery(rows: unknown[] = [], error: string | null = null) {
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq", "gt", "gte", "lt", "lte", "in", "is", "not", "or", "order", "limit", "range"]) q[m] = () => q;
  q.maybeSingle = async () => ({ data: null, error: null });
  q.then = (ok: (v: unknown) => unknown) => Promise.resolve(error ? { data: null, error: { message: error } } : { data: rows, error: null }).then(ok);
  return q;
}
const COACH_RPCS = ["v7_program_as_of", "v7_movement_status", "v7_stall_cards", "v7_coverage", "v7_muscles", "v7_global", "coach_rollups", "gym_state"];
vi.mock("@/lib/supabase/admin", () => ({
  adminClient: () => ({
    rpc: async (fn: string, args: unknown) => {
      if (!COACH_RPCS.includes(fn)) calls.push({ fn, args });
      return { data: null, error: null, ...(rpcResult[fn] ?? {}) };
    },
    from: (t: string) => emptyQuery(tableRows[t], tableErrors[t] ?? null),
  }),
}));

const TOKEN = "t".repeat(32);
const req = (url: string, init: RequestInit & { token?: string | null } = {}) => {
  const headers = new Headers(init.headers);
  if (init.token !== null) headers.set("authorization", `Bearer ${init.token ?? TOKEN}`);
  return new Request(`http://x${url}`, { ...init, headers });
};

beforeEach(() => {
  calls.length = 0;
  rpcResult = {};
  tableRows = {};
  tableErrors = {};
  vi.stubEnv("ANALYSIS_API_TOKEN", TOKEN);
});

describe("analysis auth", () => {
  it("503 when the token is not configured", async () => {
    vi.stubEnv("ANALYSIS_API_TOKEN", "short");
    const { GET } = await import("@/app/api/analysis/input/route");
    const r = await GET(req("/api/analysis/input"));
    expect(r.status).toBe(503);
  });
  it("401 without or with a wrong token", async () => {
    const { GET } = await import("@/app/api/analysis/input/route");
    expect((await GET(req("/api/analysis/input", { token: null }))).status).toBe(401);
    expect((await GET(req("/api/analysis/input", { token: "x".repeat(32) }))).status).toBe(401);
    expect(calls).toEqual([]);
  });
});

describe("GET /api/analysis/input", () => {
  it("rejects a bad through date", async () => {
    const { GET } = await import("@/app/api/analysis/input/route");
    const r = await GET(req("/api/analysis/input?through=2026-1-1"));
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: "through must be YYYY-MM-DD" });
  });
  it("pins the philosophy, then returns the input", async () => {
    rpcResult.get_analysis_input = { data: { ok: 1 } };
    const { GET } = await import("@/app/api/analysis/input/route");
    const r = await GET(req("/api/analysis/input?through=2026-11-26"));
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const body = await r.json();
    expect(body).toMatchObject({ ok: 1 });
    // The coach section is computed even with no data: a plan gate and unlock progress.
    expect(body.coach).toMatchObject({ sessionsLogged: 0, memory: null, recent_notes: [], weekly_reviews: [] });
    expect(body.coach.unlocks.length).toBeGreaterThan(5);
    expect(calls.map((c) => c.fn)).toEqual(["ensure_philosophy", "get_analysis_input"]);
    expect(calls[1].args).toEqual({ p_through: "2026-11-26" });
  });
  it("adds all past data as finished-week and finished-month rollups (coach.history)", async () => {
    rpcResult.get_analysis_input = { data: { ok: 1 } };
    rpcResult.coach_rollups = { data: { weeks: [{ from: "2026-11-16", to: "2026-11-22", nights: 2 }], months: [{ from: "2026-10-01", to: "2026-10-31" }] } };
    const { GET } = await import("@/app/api/analysis/input/route");
    const body = await (await GET(req("/api/analysis/input?through=2026-11-26"))).json();
    expect(body.coach.history.weeks[0]).toMatchObject({ from: "2026-11-16", nights: 2 });
    expect(body.coach.history.months).toHaveLength(1);
  });
  it("a rollup failure leaves history null and the rest of the coach input intact", async () => {
    rpcResult.get_analysis_input = { data: { ok: 1 } };
    rpcResult.coach_rollups = { error: { message: "boom" } };
    const { GET } = await import("@/app/api/analysis/input/route");
    const body = await (await GET(req("/api/analysis/input?through=2026-11-26"))).json();
    expect(body.coach.history).toBeNull();
    expect(body.coach.unlocks.length).toBeGreaterThan(5);
  });
  it("a failed coach query is reported as coach_error, never read as empty data", async () => {
    rpcResult.get_analysis_input = { data: { ok: 1 } };
    tableErrors.workout_set_metrics = "boom";
    const { GET } = await import("@/app/api/analysis/input/route");
    const body = await (await GET(req("/api/analysis/input?through=2026-11-26"))).json();
    expect(body.coach).toBeNull();
    expect(body.coach_error).toBe("coach input: sets: boom");
  });
  it("passes a null through when omitted", async () => {
    const { GET } = await import("@/app/api/analysis/input/route");
    await GET(req("/api/analysis/input"));
    expect(calls[1].args).toEqual({ p_through: null });
  });
  it("500 when pinning fails, 400 when the input fails", async () => {
    const { GET } = await import("@/app/api/analysis/input/route");
    rpcResult.ensure_philosophy = { error: { message: "hash changed" } };
    let r = await GET(req("/api/analysis/input"));
    expect(r.status).toBe(500);
    expect(await r.json()).toEqual({ error: "hash changed" });
    rpcResult = { get_analysis_input: { error: { message: "boom" } } };
    r = await GET(req("/api/analysis/input"));
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: "boom" });
  });
});

describe("POST /api/analysis/submit", () => {
  const good = {
    through_date: "2026-11-26", generated_at: "2026-11-27T10:45:00Z", philosophy_version: "v7",
    model: "m".repeat(150), output: { summary: "s", insights: [] },
  };
  const post = async (body: unknown, raw = false) => {
    const { POST } = await import("@/app/api/analysis/submit/route");
    return POST(req("/api/analysis/submit", { method: "POST", body: raw ? (body as string) : JSON.stringify(body) }));
  };

  it.each([
    ["not json", "{", "body must be JSON"],
    ["bad through_date", { ...good, through_date: "x" }, "through_date must be YYYY-MM-DD"],
    ["bad generated_at", { ...good, generated_at: "nope" }, "generated_at must be the timestamp from the input"],
    ["missing philosophy_version", { ...good, philosophy_version: undefined }, "philosophy_version is required (from training_v7.philosophy.version)"],
    ["null output", { ...good, output: null }, "output must be an object"],
    ["bad proposals", { ...good, proposals: 3 }, "proposals must be an object"],
  ])("400: %s", async (label, body, message) => {
    const r = await post(body, label === "not json");
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: message });
    expect(calls).toEqual([]);
  });

  it("submits with mapped arguments and a truncated model name", async () => {
    rpcResult.submit_analysis = { data: "id-1" };
    const r = await post({ ...good, proposals: { credits: [] } });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ id: "id-1" });
    expect(calls).toEqual([{ fn: "submit_analysis", args: {
      p_through: "2026-11-26", p_generated_at: "2026-11-27T10:45:00Z", p_output: good.output,
      p_model: "m".repeat(100), p_philosophy_version: "v7", p_proposals: { credits: [] },
    } }]);
  });

  it("defaults model to unknown and proposals to null; db errors are 400", async () => {
    rpcResult.submit_analysis = { error: { message: "already submitted" } };
    const r = await post({ ...good, model: undefined });
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: "already submitted" });
    expect(calls[0].args).toMatchObject({ p_model: "unknown", p_proposals: null });
  });
});

describe("POST /api/analysis/submit: non-object bodies", () => {
  it.each([["null", null], ["array", []], ["number", 5]])("400 for a JSON %s", async (_l, body) => {
    const { POST } = await import("@/app/api/analysis/submit/route");
    const r = await POST(req("/api/analysis/submit", { method: "POST", body: JSON.stringify(body) }));
    expect(r.status).toBe(400);
    expect(calls).toEqual([]);
  });
});

describe("POST /api/analysis/submit with a coach block", () => {
  const good = {
    through_date: "2026-11-26", generated_at: "2026-11-27T10:45:00Z", philosophy_version: "v7", model: "m",
    output: { summary: "s", insights: [] },
    coach: {
      headline: "Anterior today: beat 190 x 6/5 on Bench.",
      note_md: "# Coach note", memory_md: "# Coach Memory",
      commitments: [{ domain: "sleep", text: "Lights out by 11", target: ">= 8 h on 4 of the next 5 nights", check_on: "2026-12-01" }],
      commitment_updates: [{ id: "6f1c2a8e-1111-4222-8333-944455556666", status: "done", outcome: "8.1 h avg" }],
    },
  };
  const post = async (body: unknown) => {
    const { POST } = await import("@/app/api/analysis/submit/route");
    return POST(req("/api/analysis/submit", { method: "POST", body: JSON.stringify(body) }));
  };
  it("stores everything through submit_coach_analysis", async () => {
    rpcResult.submit_coach_analysis = { data: "id-9" };
    const r = await post(good);
    expect(await r.json()).toEqual({ id: "id-9" });
    expect(calls).toHaveLength(1);
    expect(calls[0].fn).toBe("submit_coach_analysis");
    expect(calls[0].args).toMatchObject({
      p_output: { summary: "s", insights: [], coach: { headline: good.coach.headline, note_md: "# Coach note" } },
      p_coach: { memory_md: "# Coach Memory", commitments: good.coach.commitments, commitment_updates: good.coach.commitment_updates, actions: [] },
    });
  });
  it.each([
    ["missing headline", { ...good.coach, headline: "" }, "coach.headline is required"],
    ["missing memory", { ...good.coach, memory_md: undefined }, "coach.memory_md is required"],
    ["4 commitments", { ...good.coach, commitments: Array(4).fill(good.coach.commitments[0]) }, "at most 3 new commitments"],
    ["bad domain", { ...good.coach, commitments: [{ ...good.coach.commitments[0], domain: "vibes" }] }, "domain must be one of"],
    ["no target", { ...good.coach, commitments: [{ ...good.coach.commitments[0], target: " " }] }, "target is required"],
    ["past check date", { ...good.coach, commitments: [{ ...good.coach.commitments[0], check_on: "2026-11-01" }] }, "on or after through_date"],
    ["bad update id", { ...good.coach, commitment_updates: [{ id: "x", status: "done" }] }, "must be a commitment id"],
    ["bad update status", { ...good.coach, commitment_updates: [{ id: good.coach.commitment_updates[0].id, status: "maybe" }] }, "status must be one of"],
  ])("400: %s", async (_l, coach, message) => {
    const r = await post({ ...good, coach });
    expect(r.status).toBe(400);
    expect((await r.json()).error).toContain(message);
    expect(calls).toEqual([]);
  });
});

describe("coach actions validation", () => {
  const SID = "6f1c2a8e-1111-4222-8333-944455556666";
  const base = {
    through_date: "2026-11-27", generated_at: "2026-11-28T10:45:00Z", philosophy_version: "v7", output: { summary: "s", insights: [] },
    // With no data there are no flags (missing weigh-ins and nights are reminders, never reviewed).
    coach: { headline: "h", note_md: "n", memory_md: "m", reviews: [] },
  };
  const post = async (actions: unknown[]) => {
    const { POST } = await import("@/app/api/analysis/submit/route");
    return POST(req("/api/analysis/submit", { method: "POST", body: JSON.stringify({ ...base, coach: { ...base.coach, actions } }) }));
  };
  it("passes valid actions through to the database", async () => {
    rpcResult.submit_coach_analysis = { data: "id-a" };
    const actions = [
      { action: "flag_data", scope: "session", session_id: SID, kind: "different_gym", effect: "not_comparable", reason: "Session note: different gym, guessed stacks" },
      { action: "flag_data", scope: "metric", day: "2026-11-25", metric: "weight_body_mass", kind: "bad_reading", effect: "exclude", reason: "+6 lb vs trend, next day back to normal" },
      { action: "set_day_status", day: "2026-11-24", status: "incomplete", reason: "1,424 kcal logged, breakfast and lunch missing" },
      { action: "propose_correction", session_id: SID, exercise: "Bench", set_no: 2, field: "reps", new_value: 6, reason: "60 reps is a typo for 6" },
      { action: "clear_flag", flag_id: SID, reason: "Lifter confirmed the gym is the usual one" },
    ];
    const r = await post(actions);
    expect(r.status).toBe(200);
    expect((calls[0].args as { p_coach: { actions: unknown[] } }).p_coach.actions).toEqual(actions);
  });
  it.each([
    [[{ action: "delete_everything", reason: "x" }], "action must be flag_data"],
    [[{ action: "flag_data", scope: "session", session_id: SID, kind: "different_gym", effect: "not_comparable" }], "reason is required"],
    [[{ action: "flag_data", scope: "session", kind: "different_gym", effect: "not_comparable", reason: "r" }], "session_id is required"],
    [[{ action: "flag_data", scope: "metric", day: "2026-11-25", kind: "bad_reading", effect: "exclude", reason: "r" }], "metric is required"],
    [[{ action: "flag_data", scope: "session", session_id: SID, kind: "vibes", effect: "exclude", reason: "r" }], "kind must be one of"],
    [[{ action: "set_day_status", day: "2026-11-24", status: "great", reason: "r" }], "status must be complete, incomplete or auto"],
    [[{ action: "propose_correction", session_id: SID, exercise: "Bench", set_no: 1, field: "notes", new_value: 1, reason: "r" }], "field must be one of"],
    [Array(21).fill({ action: "clear_flag", flag_id: SID, reason: "r" }), "at most 20 per run"],
  ])("400: %j", async (actions, message) => {
    const r = await post(actions as unknown[]);
    expect(r.status).toBe(400);
    expect((await r.json()).error).toContain(message);
  });
});

import { coachProblem, questionLimitProblem } from "@/lib/analysis/submit";
describe("coach questions in a submit", () => {
  const c = (questions: unknown) => ({ headline: "h", note_md: "n", memory_md: "m", questions });
  it("accepts a well-formed question that changes the next session or an open call", () => {
    expect(coachProblem(c([{ domain: "training", question: "Did the stacks feel lighter?", why: "Decides the baseline.", changes: "next_session" }]), "2026-11-26")).toBeNull();
    expect(coachProblem(c(undefined), "2026-11-26")).toBeNull();
  });
  it("rejects too many, empty or badly typed questions", () => {
    const q = { question: "Was it travel?", changes: "open_call" };
    expect(coachProblem(c([q, q, q, q, q]), "2026-11-26")).toBeNull();
    expect(coachProblem(c([q, q, q, q, q, q]), "2026-11-26")).toMatch(/at most 5/);
    expect(coachProblem(c([{ question: "" }]), "2026-11-26")).toMatch(/question is required/);
    expect(coachProblem(c([{ question: "Was it travel?", domain: "work", changes: "open_call" }]), "2026-11-26")).toMatch(/domain must be one of/);
    expect(coachProblem(c("nope"), "2026-11-26")).toMatch(/must be an array/);
  });
  // ADR-045: only if the answer changes something; never about logging; one open, two a week, no repeats.
  it("needs `changes` and refuses logging-quality questions", () => {
    expect(coachProblem(c([{ question: "Was it travel?" }]), "2026-11-26")).toBe("coach.questions[0].changes must be next_session or open_call (ask only if the answer changes the next session or an open call)");
    expect(coachProblem(c([{ question: "Did you log RIR on every set?", changes: "next_session" }]), "2026-11-26")).toBe("coach.questions[0] is about logging or data quality: never ask those; drop it");
    expect(coachProblem(c([{ question: "Was the watch off on Tuesday night?", changes: "open_call" }]), "2026-11-26")).toMatch(/logging or data quality/);
  });
  it("one open at a time, two a week, never a repeat", () => {
    const q = (question: string) => ({ question });
    expect(questionLimitProblem([q("Was it travel?")], [], "2026-12-10")).toBeNull();
    expect(questionLimitProblem([q("Was it travel?")], [{ question: "Did the knee hurt?", asked_on: "2026-12-09", status: "open" }], "2026-12-10"))
      .toBe("coach.questions: at most 1 open at a time (1 already open); ask nothing new");
    expect(questionLimitProblem([q("Was it travel?"), q("Did the knee hurt?")], [], "2026-12-10")).toMatch(/at most 1 open/);
    const asked = [{ question: "Did the knee hurt?", asked_on: "2026-12-05", status: "answered" }, { question: "Was the gym packed?", asked_on: "2026-12-08", status: "answered" }];
    expect(questionLimitProblem([q("Was it travel?")], asked, "2026-12-10")).toBe("coach.questions: at most 2 a week (2 asked in the last 7 days); ask nothing new");
    expect(questionLimitProblem([q("Was it travel?")], asked, "2026-12-12")).toBeNull();   // Dec 5 is out of the week
    expect(questionLimitProblem([q("did your knee hurt?")], [{ question: "Did the knee hurt?", asked_on: "2026-11-20", status: "answered" }], "2026-12-10"))
      .toBe("coach.questions[0] was already asked on 2026-11-20: never repeat a question; drop it");
  });
});

describe("coach reviews and coach flags", () => {
  const NOTE = "6f1c2a8e-1111-4222-8333-944455556666";
  // Two pain notes: two safety flags to review (reminders like missing weigh-ins are never reviewed).
  const PAIN = [
    { id: "6f1c2a8e-aaaa-4222-8333-944455556601", day: "2026-11-26", category: "Injury/Pain", text: "Left knee pain on squats" },
    { id: "6f1c2a8e-aaaa-4222-8333-944455556602", day: "2026-11-27", category: null, text: "Elbow hurts after curls" },
  ];
  beforeEach(() => { tableRows = { journal_entries: PAIN }; });
  const reviews = [
    { flag_key: "safety:pain:2026-11-26", verdict: "agree", reason: "The knee note is a real complaint." },
    { flag_key: "safety:pain:2026-11-27", verdict: "disagree", reason: "The elbow note is from the 11-26 curl session; it says so." },
  ];
  const notice = {
    title: "Elbow mentioned after curls", area: "training", severity: "medium", confidence: "medium",
    evidence: "2 notes in 5 days mention the elbow after curls.", action: "Swap to hammer curls next Posterior.", due: "next Posterior session",
    refs: [{ kind: "day", id: "2026-11-27" }],
  };
  const body = (coach: Record<string, unknown>) => ({
    through_date: "2026-11-27", generated_at: "2026-11-28T10:45:00Z", philosophy_version: "v7", output: { summary: "s", insights: [] },
    coach: { headline: "h", note_md: "n", memory_md: "m", reviews, ...coach },
  });
  const post = async (b: unknown) => {
    const { POST } = await import("@/app/api/analysis/submit/route");
    return POST(req("/api/analysis/submit", { method: "POST", body: JSON.stringify(b) }));
  };
  it("503 when the coach checks can't load: nothing is stored unchecked", async () => {
    tableErrors.workout_sessions = "db down";
    const r = await post(body({ reviews: [] }));
    expect(r.status).toBe(503);
    expect((await r.json()).error).toBe("coach checks unavailable, retry shortly (coach input: sessionNotes: db down)");
    expect(calls).toEqual([]);
  });
  it("503 when the safety check itself failed to run: pain and failure flags would be missing", async () => {
    const { safety } = await import("@/lib/coach/detectors/safety");
    const spy = vi.spyOn(safety, "run").mockImplementation(() => { throw new Error("boom"); });
    try {
      const r = await post(body({ reviews: [] }));
      expect(r.status).toBe(503);
      expect((await r.json()).error).toBe("coach checks unavailable, retry shortly (the safety check failed to run: boom)");
      expect(calls).toEqual([]);
    } finally { spy.mockRestore(); }
  });
  it("409 when that day already has a coach run", async () => {
    tableRows.analyses = [{ id: "6f1c2a8e-aaaa-4222-8333-944455556699", output: { summary: "s", coach: { headline: "h" } } }];
    const r = await post(body({}));
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: "already coached 2026-11-27: that day's coach run is stored; don't submit it again" });
    expect(calls).toEqual([]);
  });
  it("400 when coach.focus_key isn't a flag the checks raised: the focus must be something the call can score (ADR-052)", async () => {
    const r = await post(body({ focus_key: "sleep:made_up" }));
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: "coach.focus_key sleep:made_up isn't a flag the call can take: send a key from coach.detectors.flags, or leave focus_key out" });
    expect(calls).toEqual([]);
  });
  it("coach.focus_key run_plan is accepted and never sent to SQL", async () => {
    const r = await post(body({ focus_key: "run_plan" }));
    expect(await r.json()).not.toHaveProperty("error", expect.stringMatching(/focus_key/));
    expect(JSON.stringify(calls)).not.toMatch(/focus_key/);
  });
  it("a plain analysis (no coach run) for that day doesn't block the coach", async () => {
    tableRows.analyses = [{ id: "6f1c2a8e-aaaa-4222-8333-944455556698", output: { summary: "s" } }];
    rpcResult.submit_coach_analysis = { data: "id-p" };
    expect((await post(body({}))).status).toBe(200);
  });
  // The note checker (ADR-083): the coach's words held to the rules, each a 400 that says what to change.
  it("400 when a Testing line is called on a date no gate gives; the message lists the dates that are", async () => {
    const r = await post(body({ note_md: "## What you might not have noticed\n- Testing: short nights cost you: n = 8. Called Tue Dec 1." }));
    expect(r.status).toBe(400);
    expect((await r.json()).error).toMatch(/^coach\.note_md: a "Testing:" line is called Tue Dec 1, a date no gate gives: copy the line from coach\.lab\.testing \(dates: /);
    expect(calls).toEqual([]);
  });
  it("400 on a Testing line with no call date, or a weekday that isn't the date's", async () => {
    let r = await post(body({ note_md: "- Testing: short nights cost you: n = 8." }));
    expect((await r.json()).error).toMatch(/^coach\.note_md: a "Testing:" line needs "Called <date>"/);
    r = await post(body({ note_md: "- Testing: short nights cost you: n = 8. Called Mon Dec 1." }));
    expect((await r.json()).error).toBe('coach.note_md: a "Testing:" line is called on Mon Dec 1, but 2026-12-01 is Tue Dec 1: copy dates from coach.calendar or coach.lab.testing');
  });
  it("400 on a calorie number anywhere, and on money in the note", async () => {
    let r = await post(body({ memory_md: "Weight flat on 2,800 kcal." }));
    expect(await r.json()).toEqual({ error: 'coach.memory_md has a calorie number ("2,800 kcal"): no calorie numbers anywhere (ADR-045); remove it' });
    r = await post(body({ note_md: "Net worth is up." }));
    expect(await r.json()).toEqual({ error: 'coach.note_md mentions money or a business ("Net worth"): the morning note and the weekly review are health and habits only (ADR-044); remove it' });
    expect(calls).toEqual([]);
  });
  it("400 on a Wins line with a PR code didn't give (ADR-088)", async () => {
    const r = await post(body({ note_md: "## Today's focus\nRun the plan.\nWins: Bench PR: 200 × 5 (Mon)." }));
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: 'coach.note_md: the Wins line has "Bench PR: 200 × 5 (Mon)", which isn\'t in coach.wins: copy coach.wins as it is (none this week), or drop the Wins line' });
    expect(calls).toEqual([]);
  });
  it("accepts a Testing line called when more data settles it, and stores the scan with the run", async () => {
    rpcResult.submit_coach_analysis = { data: "id-lab" };
    const r = await post(body({ note_md: "- Testing: short nights cost you: n = 8. Called when more data settles it." }));
    expect(await r.json()).toEqual({ id: "id-lab" });
    const stored = (calls[0].args as { p_output: { scan?: { through: string; status: Record<string, string> } } }).p_output.scan;
    expect(stored?.through).toBe("2026-11-27");
    expect(Object.keys(stored?.status ?? {}).length).toBeGreaterThan(10);
  });
  // Commitments priced from the lifter's data (ADR-084): one the data says can't succeed is refused before anything is stored.
  it("400 when a new commitment has under 5% at the lifter's recent rate; a reachable one is accepted", async () => {
    // Wake days Nov 29 - Dec 12: in bed at 00:20 ET on 12 nights, 23:50 ET on 2 (December is UTC-5).
    tableRows.sleep_sessions = Array.from({ length: 14 }, (_, k) => {
      const day = new Date(Date.UTC(2026, 10, 29 + k)).toISOString().slice(0, 10);
      return { day, total_sleep_hr: 7.5, sleep_start: `${day}T${k % 7 === 0 ? "04:50" : "05:20"}:00Z` };
    });
    const late = { through_date: "2026-12-12", generated_at: "2026-12-13T14:00:00Z", philosophy_version: "v7", output: { summary: "s", insights: [] } };
    const commit = (target: string) => ({ ...late, coach: { headline: "h", note_md: "n", memory_md: "m", reviews: [],
      commitments: [{ domain: "sleep", text: "Be in bed on time, Sun Dec 13 to Sat Dec 19.", target, check_on: "2026-12-20" }] } });
    let r = await post(commit("In bed by 00:00 on at least 5 of 7 nights, Dec 13-19"));
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: "coach.commitments[0] needs 5 of 7 nights in bed by 00:00: at the last 14 days (2 of 14 nights) its chance is under 1% (ADR-084). Commit to fewer nights, or none" });
    expect(calls).toEqual([]);
    r = await post(commit("In bed by 00:30 on at least 5 of 7 nights, Dec 13-19"));
    expect((await r.json()).error ?? "").not.toMatch(/ADR-084/);
  });
  it("409 when two submits race past the check and the unique index refuses the second", async () => {
    rpcResult.submit_coach_analysis = { error: { message: "duplicate key value violates unique constraint \"analyses_one_coach_per_day\"", code: "23505" } as { message: string } };
    const r = await post(body({}));
    expect(r.status).toBe(409);
  });
  it("stores reviews with a snapshot of each flag, and coach flags", async () => {
    rpcResult.submit_coach_analysis = { data: "id-r" };
    const r = await post(body({ notices: [notice] }));
    expect(r.status).toBe(200);
    const coach = (calls[0].args as { p_coach: { reviews: { flag_key: string; flag: { detector: string; severity: string } }[]; notices: unknown[] } }).p_coach;
    expect(coach.reviews.map((x) => x.flag_key)).toEqual(["safety:pain:2026-11-26", "safety:pain:2026-11-27"]);
    expect(coach.reviews[1].flag).toMatchObject({ detector: "safety", severity: "safety" });
    expect(coach.notices).toEqual([notice]);
  });
  // ADR-098: the coach writes flags only; reviews are optional and a flag needs no action or due.
  it("stores a run with no reviews and a flag with no action or due (defaults filled in)", async () => {
    rpcResult.submit_coach_analysis = { data: "id-f" };
    const bare: Record<string, unknown> = { ...notice };
    delete bare.action;
    delete bare.due;
    const r = await post({ ...body({ notices: [bare] }), coach: { memory_md: "m", notices: [bare] } });
    expect(r.status).toBe(200);
    const coach = (calls[0].args as { p_coach: { reviews: unknown[]; notices: { action: string; due: string }[] } }).p_coach;
    expect(coach.reviews).toEqual([]);
    expect(coach.notices[0]).toMatchObject({ title: notice.title, action: "None: information only.", due: "today" });
  });
  it.each([
    ["a review of a flag it wasn't shown", { reviews: [...reviews, { flag_key: "sleep:avg", verdict: "agree", reason: "yes" }] }, "coach.reviews[2].flag_key is not one of today's flags (sleep:avg)"],
    ["a bad verdict", { reviews: [{ ...reviews[0], verdict: "maybe" }, reviews[1]] }, "coach.reviews[0].verdict must be agree, disagree or context"],
    ["no reason", { reviews: [{ ...reviews[0], reason: "" }, reviews[1]] }, "coach.reviews[0].reason is required"],
    ["the same flag twice", { reviews: [reviews[0], reviews[0]] }, "coach.reviews: one review per flag (safety:pain:2026-11-26 appears twice)"],
    ["8 coach flags", { notices: Array(8).fill(notice) }, "coach.notices: at most 7 coach flags per run"],
    ["a safety coach flag", { notices: [{ ...notice, severity: "safety" }] }, "coach.notices[0].severity can't be safety"],
    ["a coach flag with no refs", { notices: [{ ...notice, refs: [] }] }, "coach.notices[0].refs must list 1 to 10 rows"],
    ["a made-up note", { notices: [{ ...notice, refs: [{ kind: "note", id: NOTE }] }] }, `coach.notices[0].refs[0]: no note with id ${NOTE}`],
    ["a made-up session", { notices: [{ ...notice, refs: [{ kind: "session", id: NOTE }] }] }, `coach.notices[0].refs[0]: no session with id ${NOTE}`],
    ["a day after through", { notices: [{ ...notice, refs: [{ kind: "day", id: "2026-11-29" }] }] }, "coach.notices[0].refs[0]: 2026-11-29 is after through_date"],
    ["a metric with no value", { notices: [{ ...notice, refs: [{ kind: "metric", id: "step_count", day: "2026-11-27" }] }] }, "coach.notices[0].refs[0]: no step_count value on 2026-11-27"],
  ])("400: %s", async (_l, coach, message) => {
    const r = await post(body(coach));
    expect(r.status).toBe(400);
    expect((await r.json()).error).toContain(message);
    expect(calls).toEqual([]);
  });
});

describe("GET /api/analysis/ready", () => {
  it("401 without the token; otherwise waits for a file that isn't in", async () => {
    const { GET } = await import("@/app/api/analysis/ready/route");
    expect((await GET(req("/api/analysis/ready", { token: null }))).status).toBe(401);
    const r = await GET(req("/api/analysis/ready"));
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body).toMatchObject({ already_coached: false, health_file: null });
    expect(typeof body.ready).toBe("boolean");
  });
});

describe("GET /api/analysis/days (drill-down)", () => {
  const get = async (qs: string, token?: string | null) => {
    const { GET } = await import("@/app/api/analysis/days/route");
    return GET(req(`/api/analysis/days${qs}`, { token }));
  };
  it("401 without the token", async () => {
    expect((await get("?from=2026-11-01&to=2026-11-07", null)).status).toBe(401);
  });
  it.each([
    ["no dates", "", "from and to must be YYYY-MM-DD"],
    ["a bad date", "?from=2026-11-1&to=2026-11-07", "from and to must be YYYY-MM-DD"],
    ["reversed", "?from=2026-11-08&to=2026-11-01", "from must be on or before to"],
    ["too long", "?from=2026-01-01&to=2026-11-07", "at most 92 days per request"],
  ])("400: %s", async (_l, qs, message) => {
    const r = await get(qs);
    expect(r.status).toBe(400);
    expect((await r.json()).error).toBe(message);
    expect(calls).toEqual([]);
  });
  it("returns the rows from coach_days", async () => {
    rpcResult.coach_days = { data: [{ day: "2026-11-01", sleep_h: 7.5 }] };
    const r = await get("?from=2026-11-01&to=2026-11-30");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ from: "2026-11-01", to: "2026-11-30", days: [{ day: "2026-11-01", sleep_h: 7.5 }] });
    expect(calls).toEqual([{ fn: "coach_days", args: { p_from: "2026-11-01", p_to: "2026-11-30" } }]);
  });
});


describe("lift suggestions on a coach run (ADR-024)", () => {
  const SID = "6f1c2a8e-2222-4222-8333-944455556666";
  const body = { through_date: "2026-11-28", generated_at: "2026-11-29T10:45:00Z", philosophy_version: "v7", output: { summary: "s" },
    coach: { headline: "h", note_md: "n", memory_md: "m" } };
  const row = (set_no: number, reps: number, rir: number) => ({ session_id: SID, day: "2026-11-27", day_name: "Anterior", exercise: "Bench", exercise_order: 1,
    set_no, weight: 185, reps, rir, is_warmup: false, rest_min: 3, e1rm: Math.round(185 * (1 + (reps + rir) / 30) * 10) / 10 });
  const withBench = () => {
    rpcResult.v7_program_as_of = { data: [{ day_name: "Anterior", exercise: "Bench", ex_order: 1, sets: 2, rep_min: 3, rep_max: 8 }] };
    tableRows.workout_set_metrics = [row(1, 5, 0), row(2, 3, 1)];
  };
  /** The coach must review whatever flags this data raises. */
  const reviews = async () => {
    const { GET } = await import("@/app/api/analysis/input/route");
    const input = await (await GET(req("/api/analysis/input?through=2026-11-28"))).json();
    calls.length = 0;
    return { input, reviews: (input.coach.detectors.flags as { key: string }[]).map((f) => ({ flag_key: f.key, verdict: "agree", reason: "Fits the data" })) };
  };
  const post = async (coach: Record<string, unknown>) => {
    const { POST } = await import("@/app/api/analysis/submit/route");
    return POST(req("/api/analysis/submit", { method: "POST", body: JSON.stringify({ ...body, coach: { ...body.coach, ...coach } }) }));
  };
  it("the input carries the engine's per-set numbers and the coach's limits", async () => {
    withBench();
    const { input } = await reviews();
    expect(input.coach.suggestions.items[0]).toMatchObject({ exercise: "Bench", basis_session_id: SID, sets: [{ weight: 185, reps: 6 }, { weight: 185, reps: 4 }], push: false });
  });
  it("stores the engine's numbers in the analysis output when the coach sends none", async () => {
    withBench();
    rpcResult.submit_coach_analysis = { data: "id-ls" };
    const r = await post({ reviews: (await reviews()).reviews });
    expect(r.status).toBe(200);
    const args = calls[0].args as { p_output: { lift_suggestions: { items: unknown[] } }; p_coach: Record<string, unknown> };
    expect(args.p_output.lift_suggestions.items).toEqual([expect.objectContaining({ exercise: "Bench", day_name: "Anterior", basis_session_id: SID,
      sets: [{ weight: 185, reps: 6 }, { weight: 185, reps: 4 }], source: "engine", reason: null })]);
    expect("lift_suggestions" in args.p_coach).toBe(false);
  });
  it("stores a coach adjustment inside the limits, with its reason", async () => {
    withBench();
    rpcResult.submit_coach_analysis = { data: "id-ls2" };
    const sets = [{ weight: 180, reps: 6 }, { weight: 180, reps: 4 }];
    const r = await post({ reviews: (await reviews()).reviews, lift_suggestions: [{ exercise: "Bench", sets, reason: "Slept 5.1 h avg this week" }] });
    expect(r.status).toBe(200);
    expect((calls[0].args as { p_output: { lift_suggestions: { items: unknown[] } } }).p_output.lift_suggestions.items[0])
      .toMatchObject({ sets, source: "coach", reason: "Slept 5.1 h avg this week" });
  });
  it("400 for a push that wasn't earned; nothing is stored", async () => {
    withBench();
    const r = await post({ reviews: (await reviews()).reviews, lift_suggestions: [{ exercise: "Bench", sets: [{ weight: 190, reps: 5 }, { weight: 190, reps: 3 }], reason: "Feels strong" }] });
    expect(r.status).toBe(400);
    expect((await r.json()).error).toMatch(/^coach\.lift_suggestions\[0\]\.sets\[0\] 190 × 5 is outside the allowed range \(lighter 180 × 4-8, same 185 × 4-6; heavier not earned:/);
    expect(calls).toEqual([]);
  });
  it("400 for an exercise with no suggestion today", async () => {
    const r = await post({ reviews: [], lift_suggestions: [{ exercise: "Bench", sets: [], reason: "xyz" }] });
    expect(r.status).toBe(400);
    expect((await r.json()).error).toBe("coach.lift_suggestions[0].exercise is not in coach.suggestions.items (Bench)");
  });
});

describe("the composed note (ADR-090): the coach sends its findings, the server writes the note", () => {
  const SID = "6f1c2a8e-3333-4222-8333-944455556666";
  const body = { through_date: "2026-11-28", generated_at: "2026-11-29T10:45:00Z", philosophy_version: "v7", output: {}, coach: { memory_md: "m" } };
  const row = (set_no: number, reps: number, rir: number) => ({ session_id: SID, day: "2026-11-27", day_name: "Anterior", exercise: "Bench", exercise_order: 1,
    set_no, weight: 185, reps, rir, is_warmup: false, rest_min: 3, e1rm: Math.round(185 * (1 + (reps + rir) / 30) * 10) / 10 });
  const withBench = () => {
    rpcResult.v7_program_as_of = { data: [{ day_name: "Anterior", exercise: "Bench", ex_order: 1, sets: 2, rep_min: 3, rep_max: 8 }] };
    tableRows.workout_set_metrics = [row(1, 5, 0), row(2, 3, 1)];
  };
  const notice = { title: "Bench stalls when the rest drops under 3 min", area: "training", severity: "medium", confidence: "low",
    evidence: "2 of 2 Bench sessions with rest under 3 min fell short of the Try (n = 2)", action: "Rest 3 min between Bench sets", due: "next Anterior session",
    refs: [{ kind: "day", id: "2026-11-27" }] };
  const input = async () => {
    const { GET } = await import("@/app/api/analysis/input/route");
    const r = await (await GET(req("/api/analysis/input?through=2026-11-28"))).json();
    calls.length = 0;
    return r;
  };
  const post = async (coach: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const { POST } = await import("@/app/api/analysis/submit/route");
    return POST(req("/api/analysis/submit", { method: "POST", body: JSON.stringify({ ...body, ...extra, coach: { ...body.coach, ...coach } }) }));
  };
  const reviewsOf = (i: { coach: { detectors: { flags: { key: string }[] } } }) => i.coach.detectors.flags.map((f) => ({ flag_key: f.key, verdict: "agree", reason: "Fits the data" }));
  it("the input says what the note will already carry (coach.brief), without the fields the brief owns", async () => {
    withBench();
    const i = await input();
    expect(i.coach.brief).toMatchObject({ focus: expect.any(String), next: expect.stringContaining("Bench"), said: expect.any(Array), alreadySaid: expect.any(Array) });
    for (const k of ["wins", "weightUp", "bedtimeWeek", "targetOffers"]) expect(i.coach).not.toHaveProperty(k);
  });
  it("without note_md the server composes the note, headline and summary, and stores the brief's record", async () => {
    withBench();
    const i = await input();
    rpcResult.submit_coach_analysis = { data: "id-c1" };
    const r = await post({ reviews: reviewsOf(i), notices: [notice] });
    expect(r.status).toBe(200);
    const out = (calls[0].args as { p_output: { summary: string; insights: unknown[]; coach: { headline: string; note_md: string }; brief: { through: string; items: unknown[] } } }).p_output;
    expect(out.coach.note_md).toMatch(/^## Today's focus\n/);
    expect(out.coach.note_md).toContain("## What you might not have noticed\n\n**Bench stalls when the rest drops under 3 min.** 2 of 2 Bench sessions");
    expect(out.coach.note_md).toContain("Do: Rest 3 min between Bench sets. By: next Anterior session.");
    // No split in this data, so no date: never "Anterior, ." (a missing part is left out).
    expect(out.coach.note_md).toContain("## Next session\n**Anterior.** Bench: 185-6 | 185-4.\nThe rest are in the logger.");
    expect(out.coach.headline).toBe(notice.title);
    expect(out.summary).toBe("Anterior. Bench: 185-6 | 185-4.");
    expect(out.insights).toEqual([]);
    expect(out.brief.through).toBe("2026-11-28");
  });
  it("the coach's Try change and its reason are what the next-session line says", async () => {
    withBench();
    const i = await input();
    rpcResult.submit_coach_analysis = { data: "id-c2" };
    const r = await post({ reviews: reviewsOf(i), lift_suggestions: [{ exercise: "Bench", sets: [{ weight: 180, reps: 6 }, { weight: 180, reps: 4 }], reason: "Slept 5.1 h avg this week" }] });
    expect(r.status).toBe(200);
    expect((calls[0].args as { p_output: { coach: { note_md: string } } }).p_output.coach.note_md).toContain("Bench: 180-6 | 180-4 (Slept 5.1 h avg this week).");
  });
  it("a note the coach writes whole is stored as it is, with the brief's record beside it", async () => {
    withBench();
    const i = await input();
    rpcResult.submit_coach_analysis = { data: "id-c3" };
    const r = await post({ headline: "h", note_md: "## Today's focus\nRun the plan.", reviews: reviewsOf(i) });
    expect(r.status).toBe(200);
    const out = (calls[0].args as { p_output: { coach: { note_md: string }; brief: { through: string } } }).p_output;
    expect(out.coach.note_md).toBe("## Today's focus\nRun the plan.");
    expect(out.brief.through).toBe("2026-11-28");
  });
  it("coach.weekly composes the week's review around code's scorecard", async () => {
    withBench();
    const i = await input();
    rpcResult.submit_coach_analysis = { data: "id-c4" };
    const r = await post({ reviews: reviewsOf(i), weekly: { verdict: "Too early to call: one session in.", next: "Run the plan." } });
    expect(r.status).toBe(200);
    const md = (calls[0].args as { p_coach: { weekly_review_md: string } }).p_coach.weekly_review_md;
    expect(md).toMatch(/^## Is it working\?\nToo early to call: one session in\.\n\n## The week/);
    expect(md).toContain("## Next week\nRun the plan.");
  });
  it.each([
    ["weekly and weekly_review_md together", { weekly: { verdict: "v", next: "n" }, weekly_review_md: "# w" }, "send coach.weekly or coach.weekly_review_md, not both"],
    ["a weekly without its next focus", { weekly: { verdict: "v" } }, "coach.weekly.next is required (next week's one focus, at most 1000 characters)"],
    ["an empty headline sent with a composed note", { headline: "" }, "coach.headline must be one line, at most 200 characters, when sent"],
  ])("400: %s", async (_l, coach, message) => {
    const r = await post({ reviews: [], ...coach });
    expect(r.status).toBe(400);
    expect((await r.json()).error).toBe(message);
    expect(calls).toEqual([]);
  });
  it("money or a calorie number in a finding or a review that the note would carry: 400 naming the field", async () => {
    withBench();
    const i = await input();
    let r = await post({ reviews: reviewsOf(i), notices: [{ ...notice, action: "Check the business before Bench" }] });
    expect(r.status).toBe(400);
    expect((await r.json()).error).toBe('coach.notices[0].action mentions money or a business ("business"): the morning note and the weekly review are health and habits only (ADR-044); remove it');
    // A pain note raises a flag, so a review's words reach the note.
    tableRows.journal_entries = [{ id: "6f1c2a8e-aaaa-4222-8333-944455556609", day: "2026-11-28", category: "Injury/Pain", text: "Left knee pain on squats" }];
    const revs = reviewsOf(await input());
    expect(revs.length).toBeGreaterThan(0);
    r = await post({ reviews: [{ ...revs[0], reason: "You ate 300 kcal under" }, ...revs.slice(1)] });
    expect((await r.json()).error).toBe('coach.reviews[0].reason has a calorie number ("300 kcal"): no calorie numbers anywhere (ADR-045); remove it');
    expect(calls).toEqual([]);
  });
});

describe("GET /api/analysis/v7 (the v7 text, fetched when the coach needs it; ADR-094)", () => {
  it("needs the analysis token", async () => {
    const { GET } = await import("@/app/api/analysis/v7/route");
    expect((await GET(req("/api/analysis/v7", { token: null }))).status).toBe(401);
  });
  it("returns the pinned v7 text as markdown with its version, the same text the input route pins", async () => {
    const { PHILOSOPHY } = await import("@/lib/philosophy");
    const { GET } = await import("@/app/api/analysis/v7/route");
    const r = await GET(req("/api/analysis/v7"));
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/markdown");
    expect(r.headers.get("x-philosophy-version")).toBe("v7");
    const text = await r.text();
    expect(text).toBe(PHILOSOPHY.text);
    expect(text).toMatch(/## USING THIS FILE/);
  });
});

describe("GET /api/analysis/instructions (the long coach instructions, served)", () => {
  it("needs the analysis token", async () => {
    const { GET } = await import("@/app/api/analysis/instructions/route");
    expect((await GET(req("/api/analysis/instructions", { token: null }))).status).toBe(401);
    vi.stubEnv("ANALYSIS_API_TOKEN", "short");
    expect((await GET(req("/api/analysis/instructions"))).status).toBe(503);
  });
  it("returns analysis/INSTRUCTIONS.md as markdown, uncached, with a version", async () => {
    const { readFileSync } = await import("node:fs");
    const { GET } = await import("@/app/api/analysis/instructions/route");
    const r = await GET(req("/api/analysis/instructions"));
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/markdown");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("x-instructions-version")).toMatch(/^[0-9a-f]{12}$/);
    expect(await r.text()).toBe(readFileSync("analysis/INSTRUCTIONS.md", "utf8"));
  });
  it("answers 500 with a message when the file cannot be read", async () => {
    const { loadInstructions } = await import("@/lib/analysis/instructions");
    expect(() => loadInstructions("/nonexistent-root")).toThrow();
  });
});
