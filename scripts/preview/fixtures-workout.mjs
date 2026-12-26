// Workout logger and program editor in the preview (synthetic data; kept apart from fixtures.mjs).
// Adds the program file, set rows and session sources the Workout tab reads, and makes the workout_*
// RPCs stateful in memory so a session can really be started, logged, edited and finished in the
// preview (the rest of the mock still discards writes). Rules mirror migration 20261128000001;
// the SQL itself is tested on a real Postgres by scripts/db/test.sh.
import { randomUUID } from "node:crypto";

const TZ = "America/New_York";
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

/** Mutates the fixture tables/rpcs in place. */
export function addWorkoutFixtures(tables, rpcs) {
  const SETUP = { "Barbell Squat": "Wide, toes out · (5)", "Cable Lateral Raise": "(L)(18)", "Hamstring Curl": "(4)(1)(M)" };
  const days = new Map();
  for (const r of rpcs.v7_program_as_of) {
    if (!days.has(r.day_name)) days.set(r.day_name, []);
    days.get(r.day_name).push({ name: r.exercise, order: r.ex_order, sets: r.sets, unilateral: false, warmups: r.ex_order === 1 ? 1 : 0,
      rep_min: r.rep_min, rep_max: r.rep_max, ...(SETUP[r.exercise] ? { setup: SETUP[r.exercise] } : {}) });
  }
  // Midnight, not 6 AM: a save made between midnight and 6 AM must still sort as the newest version.
  const version = `${today()}T00:00:00-05:00`;
  tables.program_versions = [{ version: "v", applied_at: version, source: "sheet",
    payload: { schema_version: 2, type: "program", program_version: "v", applied_at: version, days: [...days].map(([day, exercises]) => ({ day, exercises })) } }];

  for (const s of tables.workout_sessions) Object.assign(s, { source: "sheet", finished_at: `${s.day}T08:30:00-05:00`, sent_at: `${s.day}T08:30:00-05:00` });
  tables.workout_sets = tables.workout_set_metrics.map(({ session_id, exercise, exercise_order, set_no, weight, reps, rir, is_warmup, rest_min, unilateral, note }) =>
    ({ session_id, exercise, exercise_order, set_no, weight, reps, rir, is_warmup, rest_min, unilateral, note, unit: "lb" }));

  const fail = (m) => { throw new Error(m); };
  const own = (id) => {
    const s = tables.workout_sessions.find((x) => x.session_id === id) ?? fail("That session no longer exists");
    if (s.source !== "dashboard") fail("Sheet sessions can't be edited here");
    return s;
  };
  const entry = (s, ex) => tables.program_versions.find((p) => p.version === s.program_version)?.payload.days
    .find((d) => d.day === s.day_name)?.exercises.find((e) => e.name === ex);
  // Rebuild the derived rows (views in Postgres) for one session.
  const refresh = (s) => {
    const sets = tables.workout_sets.filter((x) => x.session_id === s.session_id);
    const order = [...new Set(sets.map((x) => x.exercise))].sort((a, b) => (entry(s, a)?.order ?? 999) - (entry(s, b)?.order ?? 999));
    sets.forEach((x) => { x.exercise_order = order.indexOf(x.exercise) + 1; });
    const keep = (r) => r.session_id !== s.session_id;
    tables.workout_set_metrics = tables.workout_set_metrics.filter(keep).concat(sets.map((x) => ({ ...x, day: s.day, day_name: s.day_name,
      tonnage: x.weight * x.reps, e1rm: Math.round(x.weight * (1 + (x.reps + (x.rir ?? 0)) / 30) * 10) / 10 })));
    tables.exercise_session_summary = tables.exercise_session_summary.filter(keep).concat(order.map((ex) => {
      const w = sets.filter((x) => x.exercise === ex && !x.is_warmup);
      return w.length ? { session_id: s.session_id, day: s.day, day_name: s.day_name, exercise: ex, exercise_order: order.indexOf(ex) + 1, sets: w.length,
        top_weight: Math.max(...w.map((x) => x.weight)), avg_rir: w.reduce((n, x) => n + x.rir, 0) / w.length, tonnage: w.reduce((n, x) => n + x.weight * x.reps, 0),
        avg_rest: w.some((x) => x.rest_min !== null) ? Math.round(w.filter((x) => x.rest_min !== null).reduce((n, x) => n + x.rest_min, 0) / w.filter((x) => x.rest_min !== null).length * 10) / 10 : null } : null;
    }).filter(Boolean));
  };

  // Program editor: every save is a new version (program_save in migration 20261128000002); the
  // next-session program (v7_program_as_of) and new sessions follow the newest version.
  tables.exercise_catalog ??= [...days.values()].flat().map((e) => ({ name: e.name, unilateral: e.unilateral, how_i_do_it: null, how_updated_at: null }));
  // Exercise notes (migration 20261128000003): one written, the rest empty.
  const bench = tables.exercise_catalog.find((e) => e.name === [...days.values()][0]?.[0]?.name);
  if (bench) Object.assign(bench, { how_i_do_it: "Feet planted, slight arch, pinkies on the rings.\nTouch low on the sternum, press back toward the face.", how_updated_at: new Date().toISOString() });
  rpcs.exercise_save_notes = ({ p_name, p_text }) => {
    const e = tables.exercise_catalog.find((x) => x.name === p_name) ?? (tables.exercise_catalog.push({ name: p_name, unilateral: false }), tables.exercise_catalog.at(-1));
    const text = (p_text ?? "").trim() || null;
    if (text === (e.how_i_do_it ?? null)) fail("Nothing changed");
    Object.assign(e, { how_i_do_it: text, how_updated_at: new Date().toISOString() });
    return null;
  };

  // Coach review (migration 20261128000003): one open disagreement and one coach flag from the latest run.
  const through = tables.analyses?.map((a) => a.through_date).sort().at(-1) ?? today();
  const firstSession = tables.workout_sessions.at(-1);
  tables.coach_flag_reviews = [{ id: "a1000000-0000-4000-8000-000000000001", through_date: through, flag_key: "sleep:avg", detector: "sleep", severity: "medium",
    verdict: "disagree", reason: "Two of the short nights were the red-eye home (note on the 24th); the other five averaged 7.9 h.",
    status: "open", decided_at: null, flag: { title: "Sleep averaged 7.1 h over 7 nights", action: "Lights out by 23:00 for the next 3 nights.", magnitude: 0.4, to: through } }];
  tables.coach_notices = [{ id: "a2000000-0000-4000-8000-000000000001", through_date: through, title: "Session time is creeping up on Posterior",
    area: "training", severity: "low", confidence: "medium", evidence: "Last 3 Posterior sessions: 71, 78, 84 min, with rest between sets up from 2.5 to 3.4 min.",
    refs: firstSession ? [{ kind: "session", id: firstSession.session_id }] : [{ kind: "day", id: through }],
    action: "Keep rest at 2.5-3 min on accessories; use the rest timer.", due: "next Posterior session", feedback: null }];
  // Try numbers (ADR-024): the latest coach run suggests the first two lifts of every day type from
  // each lift's last session of that day type (+1 rep, capped at 8); the second one carries a coach reason.
  const latestRun = [...(tables.analyses ?? [])].sort((a, b) => (a.through_date < b.through_date ? 1 : -1))[0];
  if (latestRun?.output) {
    const items = [...days].flatMap(([day_name, exs]) => exs.slice(0, 2).flatMap((e, k) => {
      const rows = tables.workout_set_metrics.filter((r) => r.exercise === e.name && r.day_name === day_name && !r.is_warmup);
      const lastDay = rows.map((r) => r.day).sort().at(-1);
      const basis = rows.filter((r) => r.day === lastDay).sort((a, b) => a.set_no - b.set_no);
      if (!basis.length) return [];
      const sets = Array.from({ length: e.sets }, (_, i) => { const b = basis[Math.min(i, basis.length - 1)]; return { weight: b.weight, reps: Math.min(8, Math.max(b.reps, b.reps + 1)) }; });
      return [{ exercise: e.name, day_name, basis_session_id: basis[0].session_id, basis_day: lastDay, sets, engine: sets,
        source: k === 1 ? "coach" : "engine", reason: k === 1 ? "Held: 5.6 h sleep avg this week" : null,
        // The weight-up line stored with the Try (ADR-089), on the first lift of each day type.
        ...(k === 0 ? { weight_up: "Weight up after 3 sessions if you meet each Try (5 reps to go)" } : {}) }];
    }));
    latestRun.output = { ...latestRun.output, lift_suggestions: { for_day: today(), day_name: [...days.keys()][0], items } };
  }
  rpcs.v7_program_as_of = () => {
    const v = [...tables.program_versions].sort((a, b) => (a.applied_at < b.applied_at ? -1 : 1)).at(-1);
    return v.payload.days.flatMap((d) => d.exercises.map((e) => ({ version: v.version, day_name: d.day, exercise: e.name, ex_order: e.order, sets: e.sets, rep_min: 3, rep_max: 8 })));
  };
  rpcs.program_save = ({ p_days }) => {
    if (!Array.isArray(p_days) || !p_days.length) fail("The program needs at least one day type");
    const out = p_days.map((d) => {
      if (!d.day?.trim()) fail("Every day type needs a name");
      if (!d.exercises?.length) fail(`${d.day} has no exercises`);
      const seen = new Set();
      return { day: d.day.trim(), exercises: d.exercises.map((e, i) => {
        if (seen.has(e.name)) fail(`${e.name} is on ${d.day} twice`); seen.add(e.name);
        if (!(e.sets >= 1 && e.sets <= 20)) fail(`${e.name}: sets must be 1-20`);
        return { name: e.name.trim(), order: i + 1, sets: e.sets, unilateral: !!e.unilateral, warmups: e.warmups ?? 0, rep_min: 3, rep_max: 8, ...(e.setup?.trim() ? { setup: e.setup.trim() } : {}) };
      }) };
    });
    if (JSON.stringify(tables.program_versions.at(-1).payload.days) === JSON.stringify(out)) fail("Nothing changed");
    const version = new Date().toISOString().replace(/\.\d+Z$/, "Z");
    tables.program_versions.push({ version, applied_at: new Date().toISOString(), source: "dashboard",
      payload: { schema_version: 2, type: "program", program_version: version, applied_at: version, days: out } });
    return version;
  };

  // One-time order for a session (migration 20261130000001): same validation, no program change.
  rpcs.workout_set_order = ({ p_session, p_order }) => {
    const s = own(p_session);
    const prog = tables.program_versions.find((p) => p.version === s.program_version)?.payload.days.find((d) => d.day === s.day_name)?.exercises
      .slice().sort((a, b) => a.order - b.order).map((e) => e.name) ?? [];
    if (p_order && (p_order.length !== prog.length || [...p_order].sort().join("|") !== [...prog].sort().join("|"))) fail(`The new order must list exactly this session's ${s.day_name} exercises`);
    s.exercise_sequence = p_order && p_order.join("|") !== prog.join("|") ? p_order : null;
    return null;
  };
  rpcs.exercise_carry_credits = () => 0;
  // Home and college gyms (migration 20261213000003): the toggle, each lift's checkbox, a session's gym.
  // No ratios here: they need home sessions, which only scripts/db/gym-switch.test.sql builds.
  const gymNow = { gym: "college", updated_at: null };
  const gymPick = (g) => (g === "college" || g === "home" ? g : fail("Pick college or home"));
  const SEEDED = new Set(["Bench", "SLDL", "Wrist Curl", "Wrist Extension"]);  // barbell lifts the migration ticks off
  const differs = (name) => tables.exercise_catalog.find((e) => e.name === name)?.home_differs ?? (!SEEDED.has(name) && !/(barbell|dumbbell)/i.test(name));
  rpcs.gym_state = () => ({ ...gymNow, lifts: Object.fromEntries([...days.values()].flat().map((e) =>
    [e.name, { differs: differs(e.name), ratio: null, provisional: null, anchor_gym: null, ref_day: null, anchor_day: null }])) });
  rpcs.gym_set = ({ p_gym }) => {
    Object.assign(gymNow, { gym: gymPick(p_gym), updated_at: new Date().toISOString() });
    for (const s of tables.workout_sessions) if (s.source === "dashboard" && !s.finished_at && s.day === today()) s.gym = p_gym;
    return p_gym;
  };
  rpcs.workout_set_gym = ({ p_session, p_gym }) => { own(p_session).gym = gymPick(p_gym); return null; };
  rpcs.exercise_set_home_differs = ({ p_name, p_differs }) => {
    if (!p_name?.trim() || typeof p_differs !== "boolean") fail("Pick an exercise");
    if (differs(p_name) === p_differs) return false;
    const e = tables.exercise_catalog.find((x) => x.name === p_name) ?? (tables.exercise_catalog.push({ name: p_name, unilateral: false }), tables.exercise_catalog.at(-1));
    e.home_differs = p_differs;
    return true;
  };
  rpcs.workout_start = ({ p_day, p_day_name, p_start_time, p_note }) => {
    if (!p_day || p_day > today()) fail("Pick today or an earlier day");
    const v = [...tables.program_versions].sort((a, b) => (a.applied_at < b.applied_at ? -1 : 1)).at(-1);
    if (!v.payload.days.some((d) => d.day === p_day_name)) fail(`${p_day_name} is not a day in the current program`);
    const open = tables.workout_sessions.find((x) => x.source === "dashboard" && !x.finished_at);
    if (open) { if (open.day === p_day && open.day_name === p_day_name) return open.session_id; fail(`Finish or delete the open ${open.day_name} session first`); }
    if (tables.workout_sessions.some((x) => x.day === p_day && x.day_name === p_day_name)) fail(`${p_day_name} on ${p_day} is already logged. Open it from the list to edit it`);
    const s = { session_id: randomUUID(), day: p_day, day_name: p_day_name, program_version: v.version, session_note: p_note ?? null,
      start_time: p_start_time ? `${p_start_time}:00` : null, source: "dashboard", finished_at: null, sent_at: new Date().toISOString(),
      started_at: p_day === today() ? new Date().toISOString() : null, duration_min: null, gym: gymNow.gym, dropped_sets: {} };
    tables.workout_sessions.push(s);
    return s.session_id;
  };
  rpcs.workout_save_set = ({ p_session, p_exercise, p_warmup, p_set, p_weight, p_reps, p_rir, p_rest_min, p_note }) => {
    const s = own(p_session);
    if (!entry(s, p_exercise)) fail(`${p_exercise} is not on ${s.day_name} in this session's program`);
    if (!p_warmup && (p_rir === null || p_rir === undefined)) fail("RIR is required on working sets");
    if (!p_warmup && p_rir !== null && p_rir !== undefined && (p_rir < 0 || p_rir > 5)) fail("RIR must be 0-5");
    if (p_warmup && p_set > 10) fail("At most 10 warmup sets");
    if (p_reps < 0 || p_reps > 100 || !Number.isInteger(p_reps)) fail("Reps must be a whole number 0-100");
    const row = { session_id: p_session, exercise: p_exercise, is_warmup: !!p_warmup, set_no: p_set, weight: p_weight, reps: p_reps,
      rir: p_warmup ? null : p_rir, rest_min: p_warmup ? null : p_rest_min ?? null, note: p_warmup ? null : p_note ?? null, unilateral: false, unit: "lb", exercise_order: 1 };
    const i = tables.workout_sets.findIndex((x) => x.session_id === p_session && x.exercise === p_exercise && x.is_warmup === row.is_warmup && x.set_no === p_set);
    if (i >= 0) tables.workout_sets[i] = row; else tables.workout_sets.push(row);
    tables.workout_skips = tables.workout_skips.filter((k) => !(k.session_id === p_session && k.exercise === p_exercise));
    refresh(s);
    return null;
  };
  rpcs.workout_delete_set = ({ p_session, p_exercise, p_warmup, p_set }) => {
    const s = own(p_session);
    tables.workout_sets = tables.workout_sets.filter((x) => !(x.session_id === p_session && x.exercise === p_exercise && x.is_warmup === !!p_warmup && x.set_no === p_set));
    refresh(s);
    return null;
  };
  rpcs.workout_update_session = ({ p_session, p_day, p_start_time, p_note, p_duration_min }) => {
    const s = own(p_session);
    if (!p_day || p_day > today()) fail("Pick today or an earlier day");
    if (p_duration_min !== null && p_duration_min !== undefined && !(p_duration_min > 0 && p_duration_min <= 600)) fail("Duration must be 1-600 minutes");
    Object.assign(s, { day: p_day, start_time: p_start_time ? `${p_start_time}:00` : null, session_note: p_note ?? null, duration_min: p_duration_min ?? null });
    refresh(s);
    return null;
  };
  rpcs.workout_finish = ({ p_session }) => {
    const s = own(p_session);
    if (!tables.workout_sets.some((x) => x.session_id === p_session && !x.is_warmup)) fail("Log at least one working set before finishing");
    if (!s.finished_at) {
      const min = s.started_at ? Math.round((Date.now() - Date.parse(s.started_at)) / 6000) / 10 : null;
      Object.assign(s, { finished_at: new Date().toISOString(), duration_min: s.duration_min ?? (min > 0 && min <= 600 ? min : null) });
    }
    return null;
  };
  tables.workout_skips = [];
  rpcs.workout_skip_exercise = ({ p_session, p_exercise, p_reason }) => {
    const s = own(p_session);
    if (!entry(s, p_exercise)) fail(`${p_exercise} is not on ${s.day_name} in this session's program`);
    if (tables.workout_sets.some((x) => x.session_id === p_session && x.exercise === p_exercise)) fail(`${p_exercise} has sets logged. Delete them first to mark it skipped`);
    tables.workout_skips = tables.workout_skips.filter((k) => !(k.session_id === p_session && k.exercise === p_exercise))
      .concat({ session_id: p_session, exercise: p_exercise, reason: p_reason?.trim() || null, "workout_sessions.day": s.day });
    return null;
  };
  rpcs.workout_unskip_exercise = ({ p_session, p_exercise }) => {
    own(p_session);
    tables.workout_skips = tables.workout_skips.filter((k) => !(k.session_id === p_session && k.exercise === p_exercise));
    return null;
  };
  // Sets not done (migration 20261214000001, ADR-097): an unfinished set off this session; the program keeps its sets.
  rpcs.workout_drop_set = ({ p_session, p_exercise, p_drop = true }) => {
    const s = own(p_session);
    const e = entry(s, p_exercise);
    if (!e) fail(`${p_exercise} is not on ${s.day_name} in this session's program`);
    const dropped = (s.dropped_sets ??= {});
    if (p_drop === false) { delete dropped[p_exercise]; return 0; }
    const done = tables.workout_sets.filter((x) => x.session_id === p_session && x.exercise === p_exercise && !x.is_warmup).length;
    const cur = dropped[p_exercise] ?? 0;
    if (!done) fail(`Nothing saved on ${p_exercise} yet: Skip it if you didn't do it`);
    if (e.sets - cur - 1 < done) fail(`Every set left on ${p_exercise} is saved. Delete a set to take it off`);
    dropped[p_exercise] = cur + 1;
    return cur + 1;
  };
  rpcs.workout_delete_session = ({ p_session }) => {
    own(p_session);
    const keep = (r) => r.session_id !== p_session;
    for (const t of ["workout_sessions", "workout_sets", "workout_set_metrics", "exercise_session_summary", "workout_skips"]) tables[t] = tables[t].filter(keep);
    return null;
  };
}
