# COACH_ENGINE

The coach's detector layer. Every detector is its own module returning flags of one shape:
`{id, area, severity (safety|high|medium|low), evidence (numbers + n + date range), action, due, confidence, auto_apply, expires}`.
Generated from `src/lib/coach/detectors/` (`npm run engine:doc`); edit the code, not this file.
Thresholds live in `src/lib/coach/detectors/config.ts`; Training Philosophy v7 Part 8 rules (top of range, stall, grooved) are computed in SQL (`v7_*`) and change only with a new doc version.

## Pipeline
1. **Day one** (`app_config.day_one`, now 2026-11-27): earlier data never counts toward performance, adherence or patterns. Vitals and bodyweight may use it only as a baseline, labelled low confidence. SQL drops pre-day-one sets from every v7 computation (`flag_excludes_set`); the TS engine filters the rest (`fromDayOne` in `src/lib/coach/index.ts`).
2. **Detectors** (below) run on the coach engine's input (`runDetectors`, `src/lib/coach/detectors/index.ts`).
3. **Rank, dedupe, escalate** (`rank.ts`). The coach is for what the lifter doesn't already know (ADR-019): each flag has a kind, set per detector (`FLAG_KIND` in `index.ts`): **reminder** (gaps, skips, partial_log, commitments: logging hygiene the lifter can see themselves) is never a flag, only one line under Reminders (top 4); **safety** and **insight** (everything else) are flags. A flag the lifter marked "Knew this" (Today check-in) is held back for 28 days unless it grows 25%+ (safety: unless it happens again, i.e. newer evidence). Safety flags otherwise always shown, never capped or deduped. Auto-applied (small) changes are listed with the next session, outside the cap. Others: one per key; a key shown in the last 7 days is held back unless its magnitude grew 10%+; a key shown on 2+ consecutive cycles (gaps <= 14 days) and still firing escalates one severity level and says "Repeating". Top 3 by severity x confidence x impact x (what worked for you before). A key the owner sided with the coach on (Today check-in, "Coach is right") in the last 7 days is held back, safety included, unless it grew 10%+ or has newer evidence.
4. **Changes** (table `coach_changes`): big changes (add/swap/remove an exercise, sets, deload, probe) are proposed and accepted/rejected in the Today check-in; small ones (load progression, partial-log days) are applied automatically and listed. Rejected proposals aren't re-proposed for 30 days; undecided ones expire 14 days after their detector stops firing.
5. **Closing the loop** (`evaluate.ts`): 14-28 days after a change is accepted or auto-applied, its metric is compared with the baseline (moved >= 2% the right way = worked). Results go to the coach's input (`coach.detectors.evaluations`), which writes them under "What works / what doesn't" in Coach Memory, and into ranking (kinds that worked get x1.25, ones that didn't x0.75).
6. **Storage**: the submit (`src/lib/coach/detectors/record.ts`) writes `coach_flag_log` (every flag, shown or not), new proposals, auto-applied changes, expiries and evaluations, and adds partial-log days as audited set_day_status actions.
7. **Output**: the daily note and Coach Home start with Flags, then Next session (auto-applied progressions marked), then Proposed changes. Nothing fired: "No flags." and the next session only.
8. **Coach review** (ADR-016): the morning run reviews every shown flag (agree / context / disagree, with evidence) and may add up to 7 flags of its own (ADR-069), each pointing at real rows (checked at submit). A disagreement waits in the Today check-in; undecided, the check stands.

## Detectors
### safety (safety)
- **File:** `src/lib/coach/detectors/safety.ts`
- **Looks at:** Journal and session notes from the last 7 days; the last Barbell Squat / SLDL session.
- **Rule:** A note in category Injury/Pain or a note or skip reason mentioning pain/injury words; any working set under 1 RIR (0 or 0.5; the cap, ADR-086) in the last session of Barbell Squat or SLDL.
- **Action:** Always shown (never capped or deduped): don't train through pain; safety pins, and every working set on the pinned lifts stops with 1+ rep in reserve.
- **Source:** Owner's rule; v7 Part 6 'Don't train through injury'.

### progression (training)
- **File:** `src/lib/coach/detectors/progression.ts`
- **Looks at:** Each program lift's last comparable exposure since day one.
- **Rule:** Load up when v7 marks it top of range (every working set within 1 rep of the top, one at the top) and every working set was logged at <= 1 RIR. Load down when any working set at the top weight is under 3 reps. Increment (the owner's equipment): per-lift config, else a name rule (barbell, dumbbell, pulldown: 5 lb), else 2.5 lb.
- **Action:** Auto-applied to the next-session plan (marked) and recorded as a small change.
- **Source:** Training Philosophy v7 Part 6 + Part 8 TOP OF RANGE; the load-down rule is the owner's addition (v7 doesn't cover it).

### stall (training)
- **File:** `src/lib/coach/detectors/stall.ts`
- **Looks at:** v7_stall_cards (SQL): lifts with 3 consecutive comparable exposures that don't beat the previous best, run through the Part 5 checklist.
- **Rule:** Skipped on a lift's first 2 exposures since day one, and for 3 exposures after a removed set is accepted (it needs time to show). Step 1 (time off), 3 (global) and 4 (another movement progressing) mean don't act: logged to Watching. Step 2: new baseline. Step 5: add coverage. Step 6 (MRV): propose removing one set; if that already happened and it stalls again, propose a swap (derivation).
- **Action:** One proposed change (big: accept/reject).
- **Source:** Training Philosophy v7 Part 5 and Part 8 STALL. v7 says 'one flat session is noise, two is probably noise, three is a signal', so the stall count is 3, not 2.

### regression (training)
- **File:** `src/lib/coach/detectors/regression.ts`
- **Looks at:** Each lift's comparable exposures since day one (estimated 1RM and median rest).
- **Rule:** e1RM dropped (by more than 0.5%) on 2 consecutive exposures, none of them among the first 2. If one of those sessions rested 1+ min shorter than the lift's usual (median of earlier sessions), it's a low flag that says rest your usual time, not lost strength. Otherwise cross-checks the night before (hours vs target and own usual), bedtime vs target + 30 min, calories/protein the day before (< 80% of the prior week), and that morning's resting HR (>= +1 SD).
- **Action:** Repeat the load, go by RIR, fix the named cause; otherwise let the v7 stall checklist decide.
- **Source:** Owner's rule. v7 reads regressions inside its stall definition; this flag doesn't change volume.

### fatigue (recovery)
- **File:** `src/lib/coach/detectors/fatigue.ts`
- **Looks at:** Lifts that dropped vs their previous exposure in the last 7 days; resting HR; sleep; workout clock (minutes per working set); v7 global stall.
- **Rule:** 3+ lifts down in the last 7 days (a drop on rest 1+ min shorter than usual doesn't count) AND (resting HR 7-day avg > 28-day baseline + 1 SD OR sleep 7-day avg < 7 h OR workouts 25%+ longer per working set than the 28 days before, with 2+ recent and 3+ earlier timed sessions). Also fires on v7 GLOBAL STALL: half or more grooved movements stalled, or the number progressing falling 3 weeks in a row (SQL v7_global).
- **Action:** Propose a deload week (big change). Otherwise a fatigue watch (facts only, no proposal): 3+ lifts down past their own wobble in 7 days, or resting HR past its wobble on 3+ of the last 7 mornings with a lift down.
- **Source:** Owner's rule + v7 Part 5 step 3 / Part 8 GLOBAL STALL. Deload format and the workout-clock signal are derivations.

### skips (training)
- **File:** `src/lib/coach/detectors/skips.ts`
- **Looks at:** Exercises marked skipped in Log > Workout, with their reasons.
- **Rule:** The same exercise skipped 2+ times in 21 days, unless it was done in the 2 sessions of its day type since the last skip. A skip reason with a pain word is a safety flag instead (Safety).
- **Action:** Keep it on purpose (do it next session) or swap it for a movement with the same action.
- **Source:** Owner's rule (derivation). v7 reads a skipped lift as an order change for that session; it doesn't define repeated skips.

### coverage (training)
- **File:** `src/lib/coach/detectors/coverage.ts`
- **Looks at:** v7_coverage (actions and which program exercises cover them), v7_muscles (weekly volume from the Part 4 ledger, limiter coverage, probe status).
- **Rule:** Non-optional action with no program exercise -> propose a v7 Part 3 movement, 2 sets, on the day that already trains that muscle unless it ends up more than 4 sets longer than the other day. Muscle trained last week but never the limiter -> flag. Probe-eligible muscle -> propose a probe: the fewest sets last week, a limiter movement in the program, on a day type with no probe running (one per day type, ADR-091; never a movement that is a probed muscle's limiter) with the most room under 120 min (none if no room). Each running probe at 4 exposures -> propose keep (no movement stalled or in recovery, the probed lift's e1RM within the tie band of the session before) or remove. v7 defines no weekly set targets, so no target flags.
- **Action:** Proposed changes (big: accept/reject).
- **Source:** Training Philosophy v7 Parts 3, 4, 5 (probes, step 5), Part 8 LIMITER COVERAGE / PROBE.

### weight_rate (body)
- **File:** `src/lib/coach/detectors/body.ts`
- **Looks at:** Weigh-ins since day one only (earlier ones are never read, not even for smoothing).
- **Rule:** Silent until 28+ days since day one and 20+ weigh-ins. Then the least-squares rate over the last 28 days with a 95% range (widened for day-to-day carry-over); flags only when that range excludes the goal rate (Settings → Goals; +0.2 if none). Otherwise the verdict is "too close to call" and nothing fires.
- **Action:** Always: check the diet app's adjustment and your logging. Never prescribes calories.
- **Source:** Owner's rule; the diet app owns calories.

### protein (nutrition)
- **File:** `src/lib/coach/detectors/body.ts`
- **Looks at:** Protein on complete, fully logged days since day one; bodyweight (last 7 weigh-ins).
- **Rule:** 7-day average (needs 4+ days) more than 10% under the diet app's protein target (Settings > Goals), or, with no target typed in, under 1.6 g/kg of bodyweight.
- **Action:** Check the diet app's protein target and how close you get. Never prescribes an amount to eat.
- **Source:** Owner's rule.

### partial_log (data)
- **File:** `src/lib/coach/detectors/body.ts`
- **Looks at:** Daily calories since day one.
- **Rule:** A day under 1800 kcal is already incomplete in the day status (SQL, ADR-002), so it only drops out of protein and averages. This detector's own action is the other case: a day at 1800+ kcal but under 60% of the median day (with 5+ days). Days the owner overrode are left alone.
- **Action:** Auto-applied: the day is set to incomplete (an audited, undoable coach action), so it drops out of averages.
- **Source:** Owner's rule; ADR-002 day status.

### sleep (sleep)
- **File:** `src/lib/coach/detectors/recovery.ts`
- **Looks at:** Nights since day one in the last 7 days (needs 3+).
- **Rule:** Average under 7.5 h, or median bedtime more than 30 min past the bedtime target (default 23:00).
- **Action:** Bedtime for the next 3 nights, tied to the next session.
- **Source:** Owner's rule.

### rhr (recovery)
- **File:** `src/lib/coach/detectors/recovery.ts`
- **Looks at:** Daily resting HR; each day's own prior 28-day baseline (10+ readings).
- **Rule:** Above baseline + 1 SD on 3+ consecutive days ending yesterday or the day before. A baseline using pre-day-one readings is labelled low confidence.
- **Action:** Recovery risk for the next session: keep loads, go by RIR, no PRs; extra rest day if it persists.
- **Source:** Owner's rule.

### patterns (patterns)
- **File:** `src/lib/coach/detectors/patterns.ts`
- **Looks at:** Paired data since day one: bedtime→sleep, caffeine→sleep, and before a session → its performance: sleep, bedtime, kcal the day before, morning resting HR; days between sessions → a lift's change (src/lib/coach/patterns.ts), steps→sleep, sleep→next-morning resting HR.
- **Rule:** Median split; effect size d = difference / pooled SD. Reported once when the pairing's threshold is met (30 pairs, 10 per half; 10 sessions, 5 per half for performance; 20 lift sessions, 8 per half for days between), |d| >= 0.5, the difference is significant (Welch t, p < 0.01, so noise rarely passes) and the halves differ by 3%+ of their mean. Silent before; repeated only if |d| grows by 0.2.
- **Action:** A concrete way to use the pattern.
- **Source:** Owner's rule.

### anomaly (other)
- **File:** `src/lib/coach/detectors/anomaly.ts`
- **Looks at:** Every tracked metric (metrics_counted), except ones a dedicated detector owns (resting HR, weight, sleep, calories, protein, caffeine). Non-vitals use data since day one only.
- **Rule:** Candidate when the 7-day mean is more than 1 SD from the prior 28-day baseline (14+ points) on 5 consecutive days, or the last 5 values all sit beyond 1 SD on one side (step change).
- **Action:** Shown only for metrics with a mapped action (step_count, respiratory_rate, blood_oxygen_saturation, heart_rate_avg, heart_rate_min) on the problem side; everything else goes to the Watching list in COACH_ENGINE.md.
- **Source:** Owner's rule.

### gaps (data)
- **File:** `src/lib/coach/detectors/gaps.ts`
- **Looks at:** The last 7 days since day one: working sets, weigh-ins, nights, the split from Settings → Profile (schedule).
- **Rule:** Any working set without RIR; fewer than 5 of 7 days weighed; fewer than 5 of 7 nights tracked (both scaled when fewer than 7 days have passed since day one); a scheduled training day with no session.
- **Action:** Fix the gap (how and when).
- **Source:** Owner's rule.

### commitments (commitments)
- **File:** `src/lib/coach/detectors/safety.ts`
- **Looks at:** Open commitments at or past their check date; what the data says about each; scored ones resolved in the last 28 days.
- **Rule:** Once, the first run after the due date: the data's verdict when it can score it (ADR-045), else ask whether it was done; the evidence carries the follow-through rate the coach reads (scored commitments, no chores).
- **Action:** Data-scored: Override in the Today check-in if wrong. Otherwise: mark it Done or Missed there.
- **Source:** Owner's rule; ADR-013.

### goal (training)
- **File:** `src/lib/coach/detectors/goal.ts`
- **Looks at:** Lift goals (Settings > Lift goals) against each lift's own e1RM trend (src/lib/coach/goals.ts).
- **Rule:** A goal with a date, on a lift in the program, whose weight jumps (one per session at most) outnumber its sessions left on the split; or, with 4+ comparable sessions, whose e1RM gain per week is under 85% of what the date needs (or whose date has passed). "Ahead" needs a trend over 28+ days. Ahead, on track, no date and met goals are never flagged.
- **Action:** Beat the plan's target next session; if the date is unrealistic, move it in Settings. Changes nothing in the program, loads or order.
- **Source:** Owner's rule. v7 owns every training change; this only reports pace.

### try_engine (training)
- **File:** `src/lib/coach/detectors/try-engine.ts`
- **Looks at:** Every Try set given since Try numbers began, by who wrote it: the engine (suggest.ts) or the coach's adjustment (tryTrack.bySource).
- **Rule:** Only at 30+ coach-adjusted sets, and only when the two hit rates differ (two-proportion test, p < 0.05).
- **Action:** Proposes the engine change as a big change in the check-in (accept / reject). Never applied automatically; v7 is never edited by the app.
- **Source:** Owner's rule (coach round, 2026-12-11).

## Thresholds (config.ts)
```json
{
  "dayOne": "2026-11-27",
  "progression": {
    "repMin": 3,
    "repMax": 8,
    "rirMax": 1,
    "defaultIncrementLb": 2.5,
    "incrementLb": {
      "Bench": 5,
      "Barbell Squat": 5,
      "SLDL": 5,
      "Lat Pulldown": 5,
      "Dumbbell Shoulder Press": 5,
      "Dumbbell Curl": 5,
      "Leg Extension": 7.5,
      "Hamstring Curl": 7.5
    },
    "incrementByName": [
      {
        "contains": [
          "barbell",
          "dumbbell",
          "pulldown"
        ],
        "lb": 5
      }
    ]
  },
  "repGain": {
    "defaultLow": 1,
    "defaultHigh": 2,
    "priorSets": 4,
    "clampMin": -3,
    "clampMax": 4
  },
  "weightUp": {
    "maxSessions": 12
  },
  "signal": {
    "minChanges": 3,
    "beyond": 1.5,
    "floorPct": 1
  },
  "progress": {
    "tiePct": 1,
    "minLifts": 4,
    "alpha": 0.1,
    "minSpanDays": 14
  },
  "liftTrend": {
    "minSpanDays": 14
  },
  "liftGoal": {
    "aheadMinSpanDays": 28
  },
  "calibrationExposures": 2,
  "stall": {
    "exposuresAfterChange": 3
  },
  "regression": {
    "consecutiveDrops": 2
  },
  "rest": {
    "shortByMin": 1,
    "toleranceMin": 1
  },
  "fatigue": {
    "liftsRegressingInWeek": 3,
    "rhrSd": 1,
    "sleep7MinHr": 7,
    "minPerSetUp": 0.25,
    "minSessions": 2,
    "minBaseSessions": 3,
    "watchLifts": 3,
    "watchRhrMornings": 3,
    "watchMinBaseMornings": 7
  },
  "skips": {
    "count": 2,
    "days": 21,
    "clearAfter": 2
  },
  "coverage": {
    "setsPerAddedExercise": 2,
    "maxDayImbalanceSets": 4
  },
  "commitments": {
    "scoredFrom": "2026-12-10"
  },
  "questions": {
    "maxOpen": 1,
    "maxPerWeek": 2
  },
  "weightTrend": {
    "minDays": 28,
    "minWeighIns": 20,
    "windowDays": 28,
    "minInWindow": 12
  },
  "weightRate": {
    "fallbackGoalLbPerWeek": 0.2
  },
  "protein": {
    "gPerKg": 1.6,
    "windowDays": 7,
    "minDays": 4,
    "belowTargetShare": 0.1
  },
  "partialLog": {
    "kcalMin": 1800,
    "shareOfUsual": 0.6
  },
  "fiber": {
    "referenceG": 38,
    "windowDays": 14,
    "minDays": 7
  },
  "sleep": {
    "avg7MinHr": 7.5,
    "bedtimeLateMin": 30,
    "minNights": 3
  },
  "rhr": {
    "sd": 1,
    "consecutiveDays": 3,
    "baselineDays": 28
  },
  "patterns": {
    "minAbsD": 0.5,
    "minRelDiff": 0.03,
    "minZ": 2.576,
    "leanMinGroup": 6,
    "leanP": 0.2,
    "leanShuffles": 2000
  },
  "lab": {
    "dropP": 0.3,
    "keepDays": 30
  },
  "scan": {
    "findQ": 0.1,
    "leadP": 0.2,
    "minD": 0.5,
    "minRho": 0.3,
    "minTau": 0.3,
    "shuffles": 2000,
    "stopHits": 100,
    "sinceDays": 14,
    "recentDays": 7,
    "shiftRecentMin": 5,
    "shiftBeforeMin": 7,
    "driftMin": 14,
    "pairNeed": 10,
    "pairLeadMin": 6,
    "groupNeed": 6,
    "groupLeadMin": 3,
    "setPairNeed": 30,
    "setPairLeadMin": 12,
    "minDiff": {
      "sleep_h": 0.25,
      "bedtime": 15,
      "rhr": 2,
      "steps": 1000,
      "protein": 10,
      "caffeine": 50,
      "session_min": 5,
      "rest": 0.3,
      "rir": 0.3,
      "hrv": 5,
      "perf": 0.5,
      "drop": 0.3
    }
  },
  "habits": {
    "days": 28,
    "minDays": 14,
    "minGroup": 5
  },
  "ledger": {
    "minAfterDays": 14,
    "minPoints": 7,
    "minWeeks": 3,
    "z": 2,
    "minMonthDays": 14
  },
  "targetReview": {
    "days": 28,
    "hitBelow": 0.2,
    "minCounted": 20
  },
  "odds": {
    "days": 14,
    "minDays": 7,
    "need": 5,
    "window": 7,
    "stretch": 0.25,
    "minChance": 0.05,
    "bedStepMin": 10,
    "bedCapMin": 180,
    "sleepStepHr": 0.25,
    "sleepCapHr": 2,
    "sleepFloorHr": 4,
    "stepsStep": 1000,
    "stepsFloor": 2000
  },
  "lateTest": {
    "alpha": 0.1,
    "horizonDays": 56,
    "showNights": 4
  },
  "habitTest": {
    "days": 14,
    "extendDays": 7,
    "maxActive": 3,
    "smallerBelow": 0.5,
    "keepAt": 0.7,
    "missMin": 2,
    "gymMinLifts": 2,
    "minCounted": 10
  },
  "anomaly": {
    "sd": 1,
    "days": 5,
    "baselineDays": 28,
    "rollingDays": 7
  },
  "gaps": {
    "nightsPer7": 5,
    "weighInsPer7": 5
  },
  "tryEngine": {
    "minCoachSets": 30,
    "alpha": 0.05
  },
  "heavierPicks": {
    "minPicks": 12,
    "alpha": 0.05,
    "compound": "\\b(squat|sldl|deadlift|rdl|bench|press|row|pulldown|pull-?ups?|chin-?ups?|dips?|lunges?|hip thrust)\\b",
    "notCompound": "\\bcalf\\b"
  },
  "safety": {
    "painWords": "\\b(pain|painful|injur\\w*|hurt\\w*|tweak\\w*|strain\\w*|sprain\\w*|twinge\\w*|pinch\\w*|numb(?:ness|ing|ed)?|tingl\\w*|sharp)\\b",
    "painCategories": [
      "Injury/Pain"
    ],
    "painLookbackDays": 7,
    "pinLifts": [
      "Barbell Squat",
      "SLDL"
    ],
    "capSessions": 5
  },
  "rank": {
    "maxShown": 3,
    "repeatDays": 7,
    "worseBy": 0.1,
    "escalateAfterShown": 2,
    "cycleGapDays": 14,
    "knownDays": 28,
    "knownWorseBy": 0.25,
    "maxReminders": 4
  },
  "evaluation": {
    "afterDays": 14,
    "byDays": 28,
    "minChangePct": 2,
    "minExposures": 2
  },
  "call": {
    "checkDays": {
      "e1rm": 14,
      "sleep_total_hr": 7,
      "bedtime_min": 7,
      "resting_heart_rate": 7,
      "other": 14
    },
    "graceDays": 7,
    "minPoints": 3,
    "bedtimeMovedMin": 15,
    "runPlanDays": 7
  },
  "audit": {
    "grooved": 6,
    "band": {
      "low": 10,
      "high": 20
    },
    "timedSessions": 4,
    "conditioningDays": 28,
    "rhrBaseDays": 14,
    "minRhr": 5,
    "weightDrop": 0.2,
    "e1rmDrop": 0.15,
    "runWords": "\\b(run|ran|running|jog\\w*|treadmill)\\b"
  },
  "daily": {
    "regressSessions": 3,
    "dropPct": 1,
    "stallDays": 14,
    "stallMinSessions": 2,
    "staleDays": 21,
    "sleepDays": 14,
    "sleepMinNights": 10,
    "proteinDays": 3,
    "lowCarbShare": 0.75,
    "carbBaseDays": 28,
    "carbMinDays": 7
  }
}
```

## Watching
Candidates the general anomaly detector (and "don't act" stall steps) found but that aren't tied to an action. Never shown as flags.
_Live list: Obsidian `Coach/COACH_ENGINE.md` and the analysis input (`coach.detectors.watching`)._
