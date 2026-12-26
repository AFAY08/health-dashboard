/**
 * The coach engine: raw rows in, everything the coach (and the dashboard) reasons over out.
 * Pure. Every section carries a Gate; nothing is concluded before its gate is ready, so the
 * coach switches features on by itself as data accumulates (see `unlocks`).
 */
import { bedtimeByWeekday, bedtimeTarget, lastNight, tonightView } from "../tonight";
import { adherence } from "./adherence";
import { areaSummaries, habitCoach, habitMarks } from "./areas";
import { habitTests } from "./habit-test";
import { targetOffers } from "./targets";
import { activityContext, sleepContext, timeOffNotes } from "./context";
import { liftSummary } from "./lifts";
import { oneLeaning, patterns } from "./patterns";
import { allPatterns } from "./detectors/patterns";
import { nextSession } from "./plan";
import { readiness } from "./readiness";
import { lastSessionReview } from "./review";
import { stallContext } from "./stalls";
import { suspects } from "./suspects";
import { dailyLog } from "./daily";
import { effortCalibration } from "./effort";
import { goalProgress } from "./goals";
import { bulkQuality } from "./energy";
import { programProgress, progressPoint, TREND_WEEKS_BACK } from "./progress";
import { dataGapLines, gate, type CoachRaw, type Gate } from "./types";
import { withArrivals } from "./unlock-dates";
import { weightLine, weightTrend } from "./weight";
import { addDays, calendar14, localDayOf } from "../time";
import { T } from "./detectors/config";
import { liftSuggestions, type Suggestions, withNextDay } from "./suggest";
import { reorderSummary } from "./reorders";
import { applyToPlan, runDetectors, type DetectorResult } from "./detectors";
import type { DetectorInput } from "./detectors/types";
import { callView, callWrites, makeCall, runningCommitments, winsThisWeek, type CoachFocus } from "./call";
import { heavierPicks, picksVsTry, tryTrack } from "./try-track";
import { fiberFact, proteinDayGap, weekdayBedFacts } from "./hypotheses";
import { trySourceLine } from "./detectors/try-engine";
import { parseSchedule } from "./detectors/util";
import { trainingAudit, type CoachAudit } from "./audit";
import { probePlan, type ProbePlan } from "./probe";
import { discoveryScan, noticeRecord, type DiscoveryScan } from "./scan";
import { labNotebook, type LabNotebook } from "./lab";
import { lateNightTest, type LateNightTest } from "./late-test";
import { oddsContext, type Odds } from "./odds";
import { capRecord } from "../gym";
import { underCapSessions, weekReview, type WeekReview } from "./week-review";
import { weightUps, type WeightUps } from "./weight-up";

export const STRENGTH_SESSIONS = 6;   // about three exposures per day type before lift trends mean much

/**
 * Day one: data before it never counts toward performance, adherence or pattern trends.
 * Vitals and bodyweight keep their full history, but only as a (low-confidence) baseline.
 */
export function fromDayOne(input: CoachRaw): CoachRaw {
  const d1 = input.dayOne ?? T.dayOne;
  const after = <X extends { day: string }>(xs: X[]) => xs.filter((x) => x.day >= d1);
  return {
    ...input, dayOne: d1,
    sets: after(input.sets), sessionNotes: after(input.sessionNotes), nights: after(input.nights),
    caffeine: after(input.caffeine), steps: after(input.steps), checkins: after(input.checkins),
    commitments: input.commitments.filter((c) => c.status === "open" || c.created_on >= d1),
  };
}

export function buildCoach(input: CoachRaw, opts: { focusKey?: string | null; focus?: CoachFocus | null } = {}) {
  const raw = fromDayOne(input);
  const dayOne = raw.dayOne as string;
  const today = addDays(raw.through, 1);
  const schedule = parseSchedule(raw.schedule, [...new Set(raw.program.map((p) => p.day_name))]);
  const exercises = [...new Set([...raw.program.map((p) => p.exercise), ...raw.sets.filter((s) => !s.is_warmup).map((s) => s.exercise)])];
  const lifts = new Map(exercises.map((e) => [e, liftSummary(raw.sets, e, raw.liftGoals.find((g) => g.exercise === e), raw.flags)]));
  const sessions = new Set(raw.sets.filter((s) => !s.is_warmup).map((s) => s.session_id)).size;

  const weight = weightTrend(raw.weights, raw.through, raw.goals.weekly_gain_lb, dayOne);
  // Sleep and recovery are vitals: they read every night (earlier ones as a low-confidence baseline,
  // like resting HR); patterns and performance stay day-one only.
  // One bedtime target everywhere (Part 10, ADR-067): a running bedtime commitment's time beats the Settings goal for
  // the sleep read, the detectors (so the call and flags name it), Tonight, Your week, the feed and the push.
  const bed = bedtimeTarget(raw.goals.bedtime_target, raw.commitments, today);
  const goals = bed?.source === "commitment" ? { ...raw.goals, bedtime_target: bed.time } : raw.goals;
  const sleep = sleepContext(input.nights, raw.through, raw.goals.sleep_target_hr, goals.bedtime_target, dayOne);
  // Memory numbers are copied from here, never carried over (ADR-077): the same numbers through each of the last
  // 14 days, by today's formulas, so a block's start is recomputed whenever a definition changes.
  const sleepByDay = Array.from({ length: 14 }, (_, k) => addDays(raw.through, -k)).map((d) => {
    const c = sleepContext(input.nights, d, raw.goals.sleep_target_hr, goals.bedtime_target, dayOne);
    return { through: d, avg7: c.avg7 === null ? null : Math.round(c.avg7 * 10) / 10, debt7Hr: c.debt7Hr, debt14Hr: c.debt14Hr, bedtimeMedian: c.bedtimeMedian, afterMidnight14: c.afterMidnight14 };
  });
  // The night just slept (wake day = today) is usually in by mid-morning: it counts wherever the night before
  // today matters. Every other window still ends at `through`.
  const nightsIn = raw.nightToday && raw.nightToday.day === today ? [...raw.nights, raw.nightToday] : raw.nights;
  const ready = readiness(nightsIn, raw.rhr, raw.through, raw.goals.sleep_target_hr, dayOne);
  const off = timeOffNotes(raw.notes);
  const basePlan = nextSession(raw.program, raw.movements, lifts, raw.stallCards, schedule, today);
  // Recovery may affect a session only when the night before that session is in (nights are keyed by the
  // day you wake up). Last night is in once the phone's morning file for today arrives (ADR-045).
  const recoveryFor = (day: string | null | undefined) => (day && ready.latestNight?.day === day ? ready.level : null);
  if (recoveryFor(basePlan.dueDate) === "low") {
    for (const e of basePlan.exercises) e.text += " Recovery looks low: still train, go by RIR, don't force a PR.";
  }
  const review = lastSessionReview(lifts, raw.through);
  const stalls = stallContext(raw.stallCards, weight, sleep, ready, off);
  const evData = { nights: nightsIn, steps: input.steps, today, lifts,
    protein: (input.nutrition ?? []).flatMap((d) => (d.protein !== null && d.status !== "incomplete" ? [{ day: d.day, value: d.protein }] : [])) };
  const acct = adherence(raw.commitments, raw.through, evData);
  // Commitments priced from the lifter's own recent rate, and the step within reach (ADR-084). Never fails the build.
  let odds: Odds | null = null;
  try { odds = oddsContext({ goals: raw.goals, protein: raw.goals.diet?.protein_g ?? null, data: evData, through: raw.through, open: acct.open, evidence: acct.evidence }); }
  catch (e) { console.error("commitment odds", e); }
  const pats = patterns(raw.nights, raw.caffeine, lifts, (raw.nutrition ?? []).filter((d) => d.day >= dayOne), raw.rhr.filter((r) => r.day >= dayOne));
  const marks = habitMarks(raw);
  const areas = areaSummaries(raw.areas, marks, raw.through);
  const habits = habitCoach(raw, marks);
  const bulk = bulkQuality([...lifts.values()], weight);
  const progress = programProgress([...lifts.values()], bulk);
  // The same answer 2 weeks and 1 week ago, from the data up to then: holding, improving or slipping?
  progress.trend = [...TREND_WEEKS_BACK.map((w) => {
    const day = addDays(raw.through, -7 * w);
    const sets = raw.sets.filter((s) => s.day <= day);
    const then = exercises.map((e) => liftSummary(sets, e, undefined, raw.flags));
    return progressPoint(day, programProgress(then, bulkQuality(then, weightTrend(raw.weights.filter((x) => x.day <= day), day, raw.goals.weekly_gain_lb, dayOne))));
  }), progressPoint(raw.through, progress)];
  const effort = effortCalibration(raw.sets, raw.flags, raw.through);
  const goalPace = goalProgress(raw.liftGoals, lifts, today, { schedule, program: raw.program });

  // The detector layer: flags, auto-applied progression, proposals, the watching list, evaluations.
  const track = tryTrack(raw.tryOutputs ?? [], raw.sets, raw.gym ?? null);
  const detectorInput: DetectorInput = {
    trySources: track.bySourceAll,
    through: raw.through, today, dayOne, program: raw.program, schedule, plan: basePlan, lifts, goalProgress: goalPace.goals,
    movements: raw.movements, stallCards: raw.stallCards, global: raw.v7Global ?? null, coverage: raw.coverage ?? [], muscles: raw.muscles ?? [],
    sets: raw.sets, sessions: raw.sessionNotes, nights: raw.nights, weights: input.weights, rhr: input.rhr,
    nutrition: (raw.nutrition ?? []).filter((d) => d.day >= dayOne), metrics: { ...(raw.metrics ?? {}), step_count: raw.steps },
    notes: input.notes, goals, commitments: raw.commitments, patterns: pats, volumeChanges: raw.volumeChanges ?? [],
    accountability: { evidence: acct.evidence, done: acct.resolved28.done, resolved: acct.resolved28.done + acct.resolved28.skipped + acct.resolved28.missed },   // not gate.have: a gate caps it at 5
    history: {
      flags: raw.flagLog ?? [], changes: raw.changes ?? [], known: raw.known ?? [],
      reviews: (raw.reviews ?? []).map((r) => ({ flag_key: r.flag_key, status: r.status, decided_at: r.decided_at,
        magnitude: r.flag?.magnitude === undefined || r.flag?.magnitude === null ? null : Number(r.flag.magnitude), to: r.flag?.to ?? null })),
    },
  };
  const detectors: DetectorResult = runDetectors(detectorInput);
  const plan = applyToPlan(basePlan, detectors.autoApplied);
  // The session after today's, for the dashboard once today's is logged or the evening has come (Tonight is the
  // night-before preview): `plan` is built through yesterday, so on a lift day it names today's session all day.
  const planAfterToday = plan.dueDate === today && schedule.size
    ? applyToPlan(nextSession(raw.program, raw.movements, lifts, raw.stallCards, schedule, addDays(today, 1)), detectors.autoApplied) : null;
  // Per-set "Try" numbers for the next lift day (ADR-024). A bug here must not take the coach down.
  let suggestions: Suggestions;
  try {
    const make = (p: typeof plan) => liftSuggestions({ plan: p, sets: raw.sets, flags: raw.flags, lifts, readiness: recoveryFor(p.dueDate), today, gym: raw.gym ?? null });
    suggestions = make(plan);
    // Today is a lift day and tomorrow is a different one: make tomorrow's numbers now too.
    const tomorrow = addDays(today, 1);
    const next = plan.dueDate === today && schedule.size
      ? applyToPlan(nextSession(raw.program, raw.movements, lifts, raw.stallCards, schedule, tomorrow), detectors.autoApplied) : null;
    suggestions = withNextDay(suggestions, next && next.dueDate === tomorrow ? make(next) : null);
  }
  catch (e) {
    console.error("lift suggestions", e);
    suggestions = { for_day: plan.dueDate ?? null, day_name: plan.day_name, items: [], skipped: [], reason: `Suggestions failed to compute: ${e instanceof Error ? e.message : String(e)}` };
  }

  const strengthGate = gate("strength_trends", "Strength trends per lift", sessions, STRENGTH_SESSIONS, "logged sessions");
  const goalGates = [...lifts.values()].filter((l) => l.goal).map((l) => gate(`goal:${l.exercise}`, `${l.exercise} goal projection`, l.exposures.length, 4, "sessions of this lift"));
  const unlocks: Gate[] = withArrivals([plan.gate, review.gate, strengthGate, weight.gate, bulk.gate, progress.gate, effort.gate, sleep.gate, ready.gate, acct.gate, ...goalGates, ...pats.map((p) => p.gate), ...areas.map((a) => a.gate)], { through: raw.through, dayOne, weight, schedule });
  // Today's call (ADR-046): one action, the number behind it, the date we'll know; computed here, stored and scored elsewhere.
  const evalInput: DetectorInput = { ...detectorInput, plan };
  const call = makeCall({ today, through: raw.through, flags: detectors.flags, all: detectors.all, held: detectors.notShown, focusKey: opts.focusKey ?? null, focus: opts.focus ?? null, rows: raw.calls ?? [], plan, weight, unlocks, input: evalInput,
    progress: { read: progress.read, up: progress.up.length, down: progress.down.length } });
  const view = callView(call, raw.calls ?? [], evalInput);
  const calls = { ...view, writes: callWrites(call, raw.calls ?? [], evalInput),
    /** Commitments the call depends on, with the running score from data (Today shows them under the call). */
    running: runningCommitments(view.current, acct.open, acct.evidence, today) };
  // Habits as 14-day tests (ADR-048): the checkins load the last 28 days (through - 27 on).
  const tests0 = habitTests(raw.areas, marks, evalInput, addDays(raw.through, -27));
  // The coach's hypotheses on the day they apply (ADR-074): a protein habit test carries protein on training vs rest days.
  const trainingDays = new Set(raw.sets.filter((s) => !s.is_warmup).map((s) => s.day));
  const proteinArea = (id: string) => raw.areas.find((a) => a.id === id && (a.auto === "protein" || /protein/i.test(a.name)));
  const tests = tests0.map((t) => (proteinArea(t.id) && !t.settled ? { ...t, fact: proteinDayGap(raw.nutrition ?? [], trainingDays, raw.through, dayOne, raw.goals?.diet?.protein_g ?? null).line } : t));
  const bedtimeWeek = bedtimeByWeekday(input.nights, raw.through);
  // The training audit (ADR-079): planning facts for the coach. A failure leaves it null (logged), never the page.
  let audit: CoachAudit | null = null;
  try {
    audit = trainingAudit({ through: raw.through, today, dayOne, program: raw.program, movements: raw.movements, muscles: raw.muscles ?? [],
      coverage: raw.coverage ?? [], sessions: raw.sessionNotes, sets: raw.sets, schedule, notes: input.notes.filter((n) => n.day >= dayOne),
      metrics: raw.metrics ?? {}, steps: raw.steps, rhr: input.rhr, stepsTarget: raw.goals.steps_target });
  } catch (e) { console.error("training audit", e); }
  // The probe autopilot's state (ADR-080): the running probe and its score, or the next pick. Never the page.
  let probe: ProbePlan | null = null;
  try {
    probe = probePlan({ volumeChanges: raw.volumeChanges ?? [], muscles: raw.muscles ?? [], program: raw.program, sessions: raw.sessionNotes, sets: raw.sets,
      queue: audit?.probes.queue ?? [] });
  } catch (e) { console.error("probe plan", e); }
  // The discovery scan (ADR-082): every relationship the data can test, corrected together; findings, leads with the
  // morning each can be called, and what waits for data. A failure leaves it null (logged), never the page or the run.
  let scan: DiscoveryScan | null = null;
  try {
    scan = discoveryScan({ through: raw.through, dayOne, nights: raw.nights, rhr: raw.rhr, steps: raw.steps, caffeine: raw.caffeine,
      nutrition: raw.nutrition ?? [], sessions: raw.sessionNotes, sets: raw.sets, flags: raw.flags, lifts,
      hrv: raw.metrics?.heart_rate_variability ?? [], schedule, firing: detectors.all.map((f) => f.key) });
  } catch (e) { console.error("discovery scan", e); }
  // The lab notebook (ADR-083): each hypothesis followed from run to run (stored scans), and the "Testing:" lines the
  // note may use with the dates code gives. A failure leaves it null (logged).
  // Tonight (ADR-058) and the late-night test it carries (ADR-085): which coming nights count toward "does a night in
  // bed by the target help the next session", and when it can be answered. A failure leaves the test null (logged).
  const tv = tonightView({ goalBedtime: raw.goals.bedtime_target, open: acct.open, evidence: acct.evidence, tests, today, lifts: [...lifts.values()], nights: nightsIn });
  let lateTest: LateNightTest | null = null;
  try { lateTest = lateNightTest({ cost: tv.cost, target: tv.target, nights: nightsIn, schedule, today }); } catch (e) { console.error("late-night test", e); }
  let lab: LabNotebook | null = null;
  try { lab = labNotebook({ log: raw.scanLog ?? [], scan, unlocks, lateTest }); } catch (e) { console.error("lab notebook", e); }
  // The week in numbers (ADR-088): the weekly review's scorecard, copied by the coach. A failure leaves it null (logged).
  let week: WeekReview | null = null;
  try {
    week = weekReview({ through: raw.through, dayOne, lifts: [...lifts.values()], sets: raw.sets, sessions: raw.sessionNotes, schedule,
      nights: raw.nights, rhr: input.rhr, steps: raw.steps, nutrition: raw.nutrition ?? [],
      sleepTarget: raw.goals.sleep_target_hr, bedtimeTarget: goals.bedtime_target, stepsTarget: raw.goals.steps_target, proteinTarget: raw.goals.diet?.protein_g ?? null,
      weight, weightArrives: unlocks.find((g) => g.key === "weight_trend")?.arrives ?? null,
      tries: track.lifts.flatMap((l) => l.attempts.map((a) => ({ exercise: l.exercise, day: a.day, met: a.met, of: a.of, under_cap: a.under_cap }))),
      commitments: raw.commitments, effective: acct.effective, evidence: acct.evidence, chores: acct.chores, calls: raw.calls ?? [] });
  } catch (e) { console.error("week review", e); }
  // When the weight goes up, per lift (ADR-089): the Try engine's same-weight step, session by session, from each
  // day type's next date (a day type already logged today counts from tomorrow). A failure leaves it null (logged).
  let weightUp: WeightUps | null = null;
  try {
    const plans = [...new Set(raw.program.map((p) => p.day_name))].map((dt) => {
      const doneToday = [...lifts.values()].some((l) => l.exposures.some((e) => e.day === today && e.day_name === dt));
      return applyToPlan(nextSession(raw.program.filter((p) => p.day_name === dt), raw.movements, lifts, raw.stallCards, schedule,
        doneToday ? addDays(today, 1) : today), detectors.autoApplied);
    });
    weightUp = weightUps({ plans, sets: raw.sets, flags: raw.flags, lifts, movements: raw.movements, schedule });
    // The logger shows the line under the Try (stored with the Try numbers at submit).
    for (const it of suggestions.items) it.weight_up = weightUp.items.find((x) => x.exercise === it.exercise && x.day_name === it.day_name)?.short ?? null;
  } catch (e) { console.error("weight up", e); }

  return {
    through: raw.through,
    today, dayOne,
    /** Today's day number since day one (day one = 1): copy it, never count days. */
    dayNo: Math.round((Date.parse(`${today}T12:00:00Z`) - Date.parse(`${dayOne}T12:00:00Z`)) / 864e5) + 1,
    /** 14 days with weekdays (7 back, today, 6 ahead): copy dates and weekdays from here (ADR-045). */
    calendar: calendar14(today),
    goals: raw.goals,
    /** The program file, summarized: the only source for exercise counts in notes. */
    program: [...new Set(raw.program.map((p) => p.day_name))].map((d) => {
      const rows = raw.program.filter((p) => p.day_name === d);
      return { day_name: d, exercises: rows.length, working_sets: rows.reduce((a, p) => a + p.sets, 0), list: rows.map((p) => `${p.exercise} ×${p.sets}`) };
    }),
    detectors,
    /** Today's call: `call` is computed from today's data; `calls.current` is what Today shows (a stored call still running keeps its dates). */
    call, calls,
    /** Up to three wins in the last 7 days: PRs, Try numbers met, weight increases earned. */
    wins: winsThisWeek({ through: raw.through, dayOne, lifts: [...lifts.values()], plan, underCap: underCapSessions(raw.sets),
      tries: track.lifts.flatMap((l) => l.attempts.map((a) => ({ exercise: l.exercise, day: a.day, met: a.met, of: a.of }))) }),
    /** Per lift: did your own picks (off the Try's load) or the Try do better on the next session's e1RM, past the wobble? Facts only; v7 decides loads. */
    picks: picksVsTry(lifts.values(), raw.sets, track.given, raw.triesShown ?? []),
    /** Sessions loaded heavier than their Try, by lift type, judged on the session past the wobble; a verdict at 12 (ADR-072). */
    /** Coach-adjusted Try vs the engine's, every Try set in 120 days; `line` to copy (ADR-075). */
    trySources: { ...track.bySourceAll, line: trySourceLine(track.bySourceAll) },
    heavierPicks: heavierPicks(lifts.values(), raw.sets, track.given, raw.triesShown ?? []),
    /**
     * The 1 RIR cap (ADR-086): per capped lift in the program, its newest sessions with RIR on every set and how many
     * kept every working set at 1+ RIR. The same record the gym shows on the lift's card; copy `line`.
     */
    cap: (T.safety.pinLifts as readonly string[]).filter((l) => raw.program.some((p) => p.exercise === l))
      .map((l) => capRecord(raw.sets.filter((s) => s.day >= dayOne), l)).filter((c) => c !== null)
      .map((c) => ({ ...c, line: `${c.exercise}: 1 RIR cap ${c.line} (${c.sessions.map((s) => `${s.day.slice(5)} ${s.sets}`).join("; ")})` })),
    sessionsLogged: sessions,
    /** The training audit (ADR-079): when lifts groove, volume per muscle, the probe order, the time budget, conditioning, data fixes. Copy its lines. */
    audit,
    /** The probe autopilot (ADR-080): `running` (exposures of 4, the verdict at 4) or `next` (the pick and when it opens). Copy `line`. */
    probe,
    /** The discovery scan (ADR-082): findings (q <= 0.1 across the whole family), leads that could be chance with their call date, quiet and waiting tests. Copy `line`s. */
    scan,
    /** The lab notebook (ADR-083): open, confirmed and dropped hypotheses, what changed since the last run, and the "Testing:" lines with their code-given dates. */
    lab,
    /** The week in numbers (ADR-088): the weekly review's week (Monday to Sunday, holding `through`), each part with its n; copy `lines` as the review's scorecard. */
    week,
    /** When the weight goes up per lift if each Try is met (ADR-089): `items[].line` per lift, `line` for the soonest; copy them, never forecast yourself. */
    weightUp,
    plan, suggestions, review,
    /**
     * The gym toggle (ADR-096): every weight in this input is in `gym`'s numbers, the Try numbers too. `converted`: the
     * checked lifts done at both gyms, with home e1RM per college e1RM (`provisional` until the second session there).
     */
    gym: raw.gym ? { gym: raw.gym.gym, converted: Object.entries(raw.gym.lifts).filter(([, l]) => l.differs && l.ratio !== null)
      .map(([exercise, l]) => ({ exercise, home_per_college: l.ratio, provisional: l.provisional })) } : null,
    /** Dashboard only (dropped from the analysis input): the next session after today's, when `plan` is today's. */
    planAfterToday,
    /** One-off session orders in the last 28 days: context for the AI, never a v7 verdict (ADR-027). */
    reorders: reorderSummary(raw.sessionNotes, raw.flags, lifts, raw.program, raw.through),
    lifts: [...lifts.values()].filter((l) => l.exposures.length || raw.program.some((p) => p.exercise === l.exercise)),
    /** `weight.line`: copy it (the gate's countdown with its earliest day, or the rate, its range and the verdict; ADR-045). */
    weight: { ...weight, line: weightLine(weight, raw.through) }, bulk, progress, effort, goalPace, sleep: { ...sleep, byDay: sleepByDay }, readiness: { ...ready, affectsNextSession: recoveryFor(plan.dueDate) !== null }, activity: activityContext(raw.steps, raw.through, raw.goals.steps_target),
    /** Tonight (ADR-058): one bedtime target (a running bedtime commitment's, else the goal), wind-down, the running bedtime commitment or test, what late nights did to the next session (gated 6 each side, past the wobble and p < 0.1); `lateTest` (ADR-085): which coming nights count, the earliest and the likely morning it is answered, the lab's "Testing:" line; the newest night in, scored. */
    tonight: { ...tv, lateTest, weekdayFacts: weekdayBedFacts(bedtimeWeek.rows), lastNight: lastNight(nightsIn, bedtimeTarget(raw.goals.bedtime_target, acct.open, today)) },
    /** Bedtime by the weekday of the evening, last 14 nights vs the 14 before, and the spread of each (Data → Sleep). */
    bedtimeWeek,
    timeOff: off, stalls, adherence: acct,
    /**
     * Commitments priced from the lifter's own data (ADR-084): per kind (bedtime, sleep, steps, protein) the goal's rate
     * over the last 14 days, the chance of 5 of 7 at that rate, and `step` (the strictest rung with at least 25%):
     * commit to the step's `target`. `open[id]`: each open commitment's chance when made and to finish now. The submit
     * refuses a new commitment under 5%. `recent` holds the values the rates come from.
     */
    odds, patterns: oneLeaning(allPatterns(detectorInput)), areas, habits, habitTests: tests,
    /** Targets hit on under 20% of the last 28 days, not yet decided: Lower / Drop / Keep in the check-in (ADR-050). */
    /** Logged fiber vs the reference intake, fully logged days, last 14 (information only, never a target; ADR-081). */
    fiber: fiberFact(raw.metrics?.fiber ?? [], raw.nutrition ?? [], raw.through, dayOne),
    targetOffers: targetOffers({ goals: raw.goals, nights: raw.nights, steps: raw.steps, through: raw.through, reviewed: raw.targetReviews ?? [] }),
    // Data quality: active flags, things worth a look, the coach's own recent actions (an undone
    // one means the lifter disagreed: don't repeat it) and corrections awaiting the lifter.
    flags: raw.flags,
    /** Every session in the window with its id and note (ids are what flag_data needs). */
    sessions: [...raw.sessionNotes].sort((a, b) => (a.day < b.day ? 1 : -1)),
    suspects: suspects([...lifts.values()], raw.sessionNotes, weight, raw.flags),
    recentActions: raw.actions,
    pendingCorrections: raw.corrections,
    /** Questions the coach asked: open ones (waiting for the lifter) and recent answers (read them; don't re-ask). */
    questions: {
      open: (raw.questions ?? []).filter((q) => q.status === "open"),
      answered: (raw.questions ?? []).filter((q) => q.status === "answered"),
    },
    /**
     * Review loop: the coach's reviews of detector flags (open = waiting for the owner; check/coach =
     * the owner's decision) and its own flags with the owner's "Wrong" marks. Read them to learn
     * where your reading was wrong.
     */
    flagReview: {
      open: (raw.reviews ?? []).filter((r) => r.status === "open"),
      decided: (raw.reviews ?? []).filter((r) => r.status === "check" || r.status === "coach"),
      latest: latestRun(raw.reviews ?? []),
      notices: raw.notices ?? [],
      latestNotices: latestRun(raw.notices ?? []),
      /** How your own findings landed (last 30 days): raised, already known, wrong, by area (ADR-082). */
      record: noticeRecord(raw.notices ?? []),
    },
    /**
     * What the lifter already knows: flags they marked "Knew this" and coach flags they marked known.
     * Never raise these again (or anything that says the same thing) unless it got clearly worse.
     */
    known: [
      ...(raw.known ?? []).map((k) => ({ source: "flag" as const, key: k.flag_key, title: k.title, marked: localDayOf(k.marked_at) })),
      ...(raw.notices ?? []).filter((n) => n.feedback === "known").map((n) => ({ source: "coach" as const, key: n.id, title: n.title, marked: n.through_date })),
    ],
    /** The lifter's notes (last 28 days) with ids: what a coach flag's `note` refs point at. */
    notes: [...input.notes].sort((a, b) => (a.day < b.day ? 1 : -1)),
    /** How the owner does each exercise, in their words (plain text). */
    exerciseNotes: raw.exerciseNotes ?? [],
    /**
     * The last 28 days, one row per day: the night before, bedtime, resting HR, weight, food, steps,
     * caffeine and the session. Mine it for connections the lifter can't see in any single entry.
     */
    daily: dailyLog({ through: raw.through, dayOne, nights: input.nights, rhr: input.rhr, weights: input.weights, steps: input.steps ?? [],
      caffeine: input.caffeine ?? [], nutrition: input.nutrition ?? [], sessions: raw.sessionNotes, sets: raw.sets, flags: raw.flags }),
    /** Waiting features with their exact have/need counts: use these as `data_gaps` (verbatim), add none the detectors already flag. */
    // A detector that threw (or a check that couldn't run) is a gap the lifter must hear about, never silence.
    dataGaps: [...dataGapLines(unlocks), ...detectors.errors.map((e) => `The "${e.detector}" check failed to run (${e.message}); its flags are missing today`)],
    unlocks,
  };
}
export type CoachContext = ReturnType<typeof buildCoach>;

/** Rows from the most recent run only (rows come newest first). */
function latestRun<X extends { through_date: string }>(rows: X[]): X[] {
  const top = rows.reduce<string | null>((m, r) => (m === null || r.through_date > m ? r.through_date : m), null);
  return rows.filter((r) => r.through_date === top);
}
