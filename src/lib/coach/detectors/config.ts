/**
 * Every detector threshold in one place. COACH_ENGINE.md is generated from this file and the
 * detector registry (`npm run engine:doc`), so tuning a number here updates the docs too.
 * Training rules that Training Philosophy v7 Part 8 defines (top of range, stall, grooved) are
 * computed in SQL (v7_*) and are NOT tunable here: change them only with a new doc version.
 */
export const T = {
  /** Fallback if app_config.day_one is missing. Data before day one never counts toward performance,
   *  adherence or pattern trends; vitals and bodyweight may use it only as a low-confidence baseline. */
  dayOne: "2026-11-27",

  progression: {
    repMin: 3, repMax: 8, rirMax: 1,
    /** The owner's equipment (2026-11-29): machines and cables load in 2.5 lb steps unless listed below. */
    defaultIncrementLb: 2.5,
    /** Per-exercise load step (lb): barbell, dumbbell and lat pulldown in 5s; leg extension and hamstring curl stacks in 7.5s. */
    incrementLb: {
      "Bench": 5, "Barbell Squat": 5, "SLDL": 5, "Lat Pulldown": 5, "Dumbbell Shoulder Press": 5, "Dumbbell Curl": 5,
      "Leg Extension": 7.5, "Hamstring Curl": 7.5,
    } as Record<string, number>,
    /** For exercises not listed above, by name (case-insensitive, first match wins): barbell and dumbbell lifts load in 5s. */
    incrementByName: [{ contains: ["barbell", "dumbbell", "pulldown"], lb: 5 }] as { contains: string[]; lb: number }[],
  },
  /**
   * Try numbers (ADR-029): reps a set adds from one session to the next at the same weight, learned
   * from the lifter's own logs. Starts at the defaults (+1 at 0-1 RIR, +2 at 2+ RIR) and moves toward
   * what's logged: all lifts pooled first, then each lift toward the pool, each worth `priorSets` set pairs.
   */
  repGain: { defaultLow: 1, defaultHigh: 2, priorSets: 4, clampMin: -3, clampMax: 4 },
  /**
   * When the weight goes up (coach.weightUp, ADR-089): the Try engine's same-weight step, run session by
   * session from last time's sets until v7's top of the range. Past `maxSessions` it says so instead of
   * a date. The pace is "yours" once the lift has `T.repGain.priorSets` set pairs of its own.
   */
  weightUp: { maxSessions: 12 },
  /**
   * The signal read on each lift (coach.lifts[].signal): how big a session-to-session e1RM move usually
   * is for this lifter on this lift (median absolute % change between comparable exposures, needs
   * `minChanges`), and how far beyond that a change must be before the coach may call it a real move.
   */
  signal: { minChanges: 3, beyond: 1.5, floorPct: 1 },
  /**
   * The program scorecard (coach.progress): each lift's e1RM over ~4 weeks counts as up or down when it
   * moved more than `tiePct` (smaller = held, dropped from the test); a one-sided sign test across lifts
   * says the program is working (or going backwards) when p <= `alpha` with at least `minLifts` lifts,
   * once the lifts' changes span at least `minSpanDays` (median): one session to the next is wobble, not a program.
   */
  progress: { tiePct: 1, minLifts: 4, alpha: 0.1, minSpanDays: 14 },
  /**
   * A lift's e1RM trend (coach.lifts[].e1rmPerWeek, a least-squares slope) needs its comparable sessions to
   * span at least `minSpanDays`: three sessions in six days turned one good day into "+14.5 lb a week".
   * Feeds goal pace, the program's typical %/week and the Data cards; null (too early) until then.
   */
  liftTrend: { minSpanDays: 14 },
  /** A lift goal is "ahead" only from an e1RM trend spanning this many days; shorter runs are on track at best (ADR-047). */
  liftGoal: { aheadMinSpanDays: 28 },
  /** No stall or regression flag on a lift's first N exposures since day one. */
  calibrationExposures: 2,
  /** After a stall change (a set removed) is accepted, wait this many comparable exposures of the lift before judging it again (v7: three is a signal). */
  stall: { exposuresAfterChange: 3 },
  regression: { consecutiveDrops: 2 },
  /** A drop doesn't count when that session's median rest was this many minutes shorter than the
   *  lift's usual (median of its earlier sessions). Same 1-minute line as v7's COMPARABLE rule in SQL.
   *  `toleranceMin`: coach.lifts[].rest calls the last session clean when its rest is within this of usual, either way (v7 Part 6). */
  rest: { shortByMin: 1, toleranceMin: 1 },
  /** minPerSetUp: sessions in the last 7 days took 25%+ longer per working set than the 28 days before. */
  fatigue: { liftsRegressingInWeek: 3, rhrSd: 1, sleep7MinHr: 7, minPerSetUp: 0.25, minSessions: 2, minBaseSessions: 3,
    /** Fatigue watch (refine 2, Part 1; facts only, no proposal): lifts down past their wobble in 7 days, or mornings with resting HR past its own wobble plus a lift drop. */
    watchLifts: 3, watchRhrMornings: 3, watchMinBaseMornings: 7 },
  /** The same exercise skipped this many times within `days`. */
  skips: { count: 2, days: 21, /** Done in this many sessions of its day type since the last skip: the pattern is over. */ clearAfter: 2 },
  coverage: { setsPerAddedExercise: 2, maxDayImbalanceSets: 4 },

  /**
   * Bodyweight (the owner, 2026-12-10, ADR-045): only weigh-ins since day one; no verdict before minDays days
   * since day one and minWeighIns weigh-ins; below / above only when the 95% range of the rate excludes the goal.
   */
  /**
   * Commitments (ADR-045): scored from data whenever it can decide (a gap is never a miss: when the
   * data can't decide, the lifter marks it in the check-in on its date). Only commitments created on or after scoredFrom count toward
   * the follow-through rate. Questions: at most maxOpen open and maxPerWeek asked in 7 days.
   */
  commitments: { scoredFrom: "2026-12-10" },
  questions: { maxOpen: 1, maxPerWeek: 2 },
  weightTrend: { minDays: 28, minWeighIns: 20, windowDays: 28, minInWindow: 12 },
  /** The weight_rate flag fires only on a weightTrend verdict of below / above (goal fallback when none is set). */
  weightRate: { fallbackGoalLbPerWeek: 0.2 },
  /** belowTargetShare: with the diet app's target typed in, flag a 7-day average more than 10% under it. */
  protein: { gPerKg: 1.6, windowDays: 7, minDays: 4, belowTargetShare: 0.1 },
  partialLog: { kcalMin: 1800, shareOfUsual: 0.6 },
  /**
   * Fiber is information, never a target the app sets (the owner, 2026-12-12): logged fiber on fully logged days
   * against the Adequate Intake (US Dietary Reference Intakes, 2005: 38 g a day for males 14-50). A read needs 7 days.
   */
  fiber: { referenceG: 38, windowDays: 14, minDays: 7 },

  sleep: { avg7MinHr: 7.5, bedtimeLateMin: 30, minNights: 3 },
  rhr: { sd: 1, consecutiveDays: 3, baselineDays: 28 },

  /** minRelDiff: the two halves must also differ by 3%+ of their mean, so a tiny but very consistent gap isn't reported.
   *  minZ 2.576 = two-sided p < 0.01 (Welch t, df-corrected): with five pairings tested, |d| alone passes ~18% of pure noise at 30 pairs. */
  /**
   * Confirmed: |d| >= minAbsD and Welch p < 0.01 (minZ) past the gate. Leaning, could be chance (ADR-047):
   * leanMinGroup+ pairs per side, |d| >= minAbsD and a permutation p < leanP (leanShuffles shuffles, seeded).
   */
  patterns: { minAbsD: 0.5, minRelDiff: 0.03, minZ: 2.576, leanMinGroup: 6, leanP: 0.2, leanShuffles: 2000 },
  /**
   * The lab notebook (ADR-083): a hypothesis is dropped once quiet with p >= dropP (or quiet two runs in a row);
   * settled ones stay listed keepDays days.
   */
  lab: { dropP: 0.3, keepDays: 30 },
  /**
   * The discovery scan (`coach.scan`, ADR-082): every test in the family is corrected together (Benjamini-Hochberg).
   * A finding needs its `need` data points, q <= findQ, an effect of at least minD / minRho / minTau and a difference of
   * at least `minDiff` in the metric's own unit; a lead (could be chance) needs leadMin points, a raw p < leadP and the
   * same effect and difference. Shifts compare the last `recentDays` days with the days before them (since day one);
   * drifts need driftMin days; a finding is followed back up to `sinceDays` days to date it. Permutation tests run up
   * to `shuffles` and stop at `stopHits` shuffles that beat the data (a sequential p: a null test ends early).
   */
  scan: {
    findQ: 0.1, leadP: 0.2, minD: 0.5, minRho: 0.3, minTau: 0.3, shuffles: 2000, stopHits: 100, sinceDays: 14,
    recentDays: 7, shiftRecentMin: 5, shiftBeforeMin: 7, driftMin: 14,
    pairNeed: 10, pairLeadMin: 6, groupNeed: 6, groupLeadMin: 3, setPairNeed: 30, setPairLeadMin: 12,
    /** The smallest difference worth a line, per metric (its own unit). */
    minDiff: { sleep_h: 0.25, bedtime: 15, rhr: 2, steps: 1000, protein: 10, caffeine: 50, session_min: 5, rest: 0.3, rir: 0.3, hrv: 5, perf: 0.5, drop: 0.3 } as Record<string, number>,
  },
  /** Habits in the morning note (coach.habits): the window, and how many days a habit-vs-sleep/training link needs. */
  habits: { days: 28, minDays: 14, minGroup: 5 },
  /**
   * The ledger and monthly review (ADR-064): a feature's before/after needs `minAfterDays` days since it
   * shipped and `minPoints` values each side (`minWeeks` for a weekly series); a daily series moves (up / down) only when the means differ by
   * `z` standard errors (Welch), else same; a month is reviewed only with `minMonthDays` days in each month.
   */
  ledger: { minAfterDays: 14, minPoints: 7, minWeeks: 3, z: 2, minMonthDays: 14 },
  /** Targets nobody hits (ADR-050): hit on under hitBelow of at least minCounted of the last `days` days → Lower / Drop / Keep, once. */
  targetReview: { days: 28, hitBelow: 0.2, minCounted: 20 },
  /**
   * Commitments priced from the lifter's own data (ADR-084): the rate over the last `days` (at least `minDays` with
   * data), the chance of `need` of `window`; the step is the strictest rung toward the goal with at least `stretch`;
   * the submit refuses a new commitment under `minChance`. Rungs: 10 min later (to 3 h), 0.25 h less (to 2 h, never
   * under 4 h), 1,000 steps fewer (never under 2,000).
   */
  odds: { days: 14, minDays: 7, need: 5, window: 7, stretch: 0.25, minChance: 0.05, bedStepMin: 10, bedCapMin: 180, sleepStepHr: 0.25, sleepCapHr: 2, sleepFloorHr: 4, stepsStep: 1000, stepsFloor: 2000 },
  /**
   * The late-night test (ADR-085): sessions after a night in bed by the target vs after a late one, 6 a side
   * (`COST_MIN_SIDE`, lib/tonight.ts). A difference counts past the median lift wobble and at permutation p < `alpha`.
   * The plan looks `horizonDays` ahead for the lift days on the split; the nights before the next `showNights` count.
   */
  lateTest: { alpha: 0.1, horizonDays: 56, showNights: 4 },
  /** Habits as 14-day tests (ADR-048): max active, the verdict bands on completion, extension, weekday missed most. */
  habitTest: { days: 14, extendDays: 7, maxActive: 3, smallerBelow: 0.5, keepAt: 0.7, missMin: 2, gymMinLifts: 2, minCounted: 10 },
  anomaly: { sd: 1, days: 5, baselineDays: 28, rollingDays: 7 },

  gaps: { nightsPer7: 5, weighInsPer7: 5 },

  /**
   * Heavier-than-the-Try picks (ADR-072): tallied by lift type until `minPicks`, then a two-sided sign test
   * (up vs down past each lift's wobble) at `alpha`. A compound is a multi-joint lift by name; calf work isn't.
   */
  /** Coach-adjusted Try vs the engine's (ADR-075): a proposal only at 30 coach-adjusted sets and p < 0.05. */
  tryEngine: { minCoachSets: 30, alpha: 0.05 },
  heavierPicks: { minPicks: 12, alpha: 0.05, compound: /\b(squat|sldl|deadlift|rdl|bench|press|row|pulldown|pull-?ups?|chin-?ups?|dips?|lunges?|hip thrust)\b/i, notCompound: /\bcalf\b/i },

  safety: {
    painWords: /\b(pain|painful|injur\w*|hurt\w*|tweak\w*|strain\w*|sprain\w*|twinge\w*|pinch\w*|numb(?:ness|ing|ed)?|tingl\w*|sharp)\b/i,
    painCategories: ["Injury/Pain"],
    painLookbackDays: 7,
    pinLifts: ["Barbell Squat", "SLDL"],
    /** The cap record (ADR-086): a capped lift's newest sessions with RIR on every set, kept = every working set at 1+ RIR. */
    capSessions: 5,
  },

  rank: { maxShown: 3, repeatDays: 7, worseBy: 0.1, escalateAfterShown: 2, cycleGapDays: 14, knownDays: 28, knownWorseBy: 0.25, maxReminders: 4 },
  /** minExposures: strength metrics (e1RM) are judged on the mean of the last 3 exposures since the change, and not before this many exist (until day 28). */
  evaluation: { afterDays: 14, byDays: 28, minChangePct: 2, minExposures: 2 },
  /**
   * Today's call (ADR-046), scored by the same evaluator (`judge` in evaluate.ts). Days until we know, by
   * what it should move: a lift (two sessions of it), sleep, bedtime or resting HR (a week of nights),
   * the rest two weeks. `graceDays`: after the check date, how long to wait for data before "unscored".
   * Sleep counts as moved at 3%, bedtime at 15 minutes; a lift only beyond its usual wobble (T.signal).
   */
  call: { checkDays: { e1rm: 14, sleep_total_hr: 7, bedtime_min: 7, resting_heart_rate: 7, other: 14 }, graceDays: 7, minPoints: 3,
    bedtimeMovedMin: 15, runPlanDays: 7 },
  /**
   * The training audit (ADR-079, `lib/coach/audit.ts`): facts the coach plans the next weeks from.
   * `grooved`: v7 Part 8's GROOVED (6 exposures since the first or a form reset; the SQL computes the
   * verdict, this only dates when it arrives). `band`: the Muscles card's weekly sets band (ADR-059,
   * information only). `timedSessions`: sessions per day type the time budget reads. `conditioningDays`:
   * the window for cardio, steps and the HRV / VO2 max export check. `rhrBaseDays`: resting HR's first
   * days since day one, its own baseline.
   */
  audit: { grooved: 6, band: { low: 10, high: 20 }, timedSessions: 4, conditioningDays: 28, rhrBaseDays: 14, minRhr: 5,
    /** A session whose top weight fell this share below the lift's previous session, and its best e1RM 15%, with no form reset since: asked once as a data fix. */
    weightDrop: 0.2, e1rmDrop: 0.15,
    runWords: /\b(run|ran|running|jog\w*|treadmill)\b/i },
  /**
   * Home's daily flags (ADR-098, `lib/flags.ts`): zero or more a day, only these five, never made up.
   * A lift regressed: its best e1RM fell `regressSessions` sessions in a row, each by at least `dropPct`%.
   * A lift stalled: no better set (higher e1RM or a heavier top weight) for `stallDays`, with `stallMinSessions`
   * sessions since its best. A lift unseen for `staleDays` is not flagged. Sleep: the last `sleepDays` nights
   * average under the target (at least `sleepMinNights` recorded). Protein: `proteinDays` fully logged days
   * in a row under the target. Low carbs: yesterday's session had a lift down `dropPct`%+ and carbs that day
   * or the day before were under `lowCarbShare` of the median of the `carbBaseDays` before (at least `carbMinDays`).
   */
  daily: { regressSessions: 3, dropPct: 1, stallDays: 14, stallMinSessions: 2, staleDays: 21, sleepDays: 14, sleepMinNights: 10,
    proteinDays: 3, lowCarbShare: 0.75, carbBaseDays: 28, carbMinDays: 7 },
} as const;

/** Metrics that may use pre-day-one data as a (low-confidence) baseline. */
export const BASELINE_OK = new Set(["weight_body_mass", "resting_heart_rate", "heart_rate_avg", "heart_rate_min", "heart_rate_max", "respiratory_rate", "blood_oxygen_saturation"]);
