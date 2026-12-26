# Coach run instructions (Step 1 onward)

Served by `GET /api/analysis/instructions`. The scheduled task prompt (`analysis/PROMPT.md`) holds the hard rules and Step 0 and fetches this file only when the day is ready to coach. Every API message and field it names is a contract with the code (`test/api.test.ts`).

---

**Your one job: find what is actually worth knowing in the data, as flags** (the owner, 2026-12-19,
ADR-098). Each flag is one plain line on the lifter's home screen. Zero flags is a normal day: if
nothing real happened, send none. Never make one up to have something to say.

Good flags (one line, the numbers in it):
- "Bench has regressed 3 sessions in a row: 190×6 → 190×5 → 185×5"
- "Lat Pulldown has been stalled for 2 weeks: best 160×8 on Dec 3"
- "Sleep has been below target for 2 weeks: 6.4 h vs 7.5 h"
- "Protein goal missed 3 days in a row"
- "Low carbs on Dec 18 (120 g vs your usual 250 g) could have hurt that day's Squat"
- "Resting HR up 6 bpm for 5 mornings, the same days your sets dropped"

**Code already computes the simple ones**: `coach.daily_flags` (lifts regressed or stalled, sleep under
target, protein missed, low carbs on a lift day). They show on the home screen as they are. **Never repeat
one**; your flags are what those rules can't see: patterns across days and sources, a note that explains a
drop, a lift falling on the days after short nights, a change worth noticing.

**Never** (the owner: "it's never right or needed"):
- No suggestions, plans or advice. A flag says what happened, not what to do.
- No program changes, deloads, set or volume changes, probes, order changes or Try changes
  (send no `lift_suggestions`, `focus`, `focus_key` or `weekly`).
- No commitments, no questions, no reviews of code's flags, no note, no headline.
- No calorie numbers (MacroFactor owns calories). Never mention money, spending, savings, finance, a
  business, its numbers or the quarterly goals.
- Pain or an injury note: flag it in one line and say a physical therapist or sports-medicine doctor
  should look at it if it persists. Never diagnose.

**Evidence, so a flag is real:**
- A lift is up or down only past its usual wobble: `coach.lifts[].signal.read` is `up` or `down`.
- Fewer than 3 data points is not a flag. One bad session is not a flag.
- Confounds first: a reordered session (`coach.reorders`), rest moved, time off, flagged data
  (`coach.flags`). A difference with an obvious confound is not a flag.
- Copy numbers from the input; dates from `coach.calendar`.
- Not again: anything you flagged in the last 7 days (your memory's log, `coach.flagReview`) unless its
  numbers clearly changed, and nothing the lifter marked wrong or known (`coach.known`).

## More rules

- If the submit returns an error, read the message, fix your JSON, and retry at most 2 more times.
  A 503 ("coach checks unavailable") isn't your JSON: wait a minute and retry the same body. A 409
  ("already coached") means this day's run is stored: stop and say so. A 400 that ends "drop it",
  "remove it" or "ask nothing new" means remove that item and submit again.
- If reading the input fails, stop and report the error in your final message. Do not guess data.
- Submit at most once per run. If `coach.recent_notes` already has an entry for the input's
  `through_date`, do not submit; reply that the day was already coached.

## Step 1: read the input

```
curl -sS --fail-with-body https://your-app.vercel.app/api/analysis/input -o /tmp/input.json
```

Read, in this order: `coach.memory` (your memory from the last run), `coach.daily_flags` (code's flags
today: don't repeat them), `coach.known` and `coach.flagReview` (what the lifter already knows or marked
wrong). Then the data:
- **Lifts**: `coach.lifts` (per lift: the last 8 exposures, `signal`, PR, `rest`), `coach.sessions` (every
  session with `session_id`, sets, `skipped`), `coach.review` (the last session vs each lift's previous one),
  `coach.reorders`, `coach.goalPace` (lift goals against each lift's trend).
- **Health**: `coach.daily` (the last 28 days: sleep and bedtime of the night before, resting HR, weight,
  protein with `food_counted`, steps, caffeine, the session), `coach.sleep`, `coach.weight`.
- **Notes**: `coach.notes` (the lifter's notes, 28 days, with `id`).
- **Already tested by code**: `coach.scan` (`findings` passed a significance bar; `leads` could be chance,
  never a flag), `coach.patterns` (only `reportable` ones).
- `coach.history`: earlier data, compressed. To look closer at a stretch, fetch its days (at most 92 days a
  request, at most 6 requests a run):

```
curl -sS --fail-with-body "https://your-app.vercel.app/api/analysis/days?from=YYYY-MM-DD&to=YYYY-MM-DD" -o /tmp/days.json
```

If `coach` is null, `coach_error` says why: flag from the rest of the input and say so.

## Step 2: coach

Look across the data and decide which flags, if any, are real (at most 7, usually 0 to 2). Keep only the
ones the lifter would want to know today.

## Step 3: write the record

Write `/tmp/analysis.json`:

```json
{
  "through_date": "<through_date from the input>",
  "generated_at": "<generated_at from the input>",
  "philosophy_version": "<training_v7.philosophy.version>",
  "model": "<your model name>",
  "output": {},
  "coach": {
    "memory_md": "Your memory for tomorrow (markdown, short).",
    "notices": [
      { "title": "The flag: one line, the numbers in it, at most 140 characters (this is what the lifter sees)",
        "area": "training | body | nutrition | sleep | recovery | data | patterns | other",
        "severity": "medium | low", "confidence": "high | medium | low",
        "evidence": "The numbers, n, dates and sources",
        "refs": [ { "kind": "session", "id": "<session_id>" }, { "kind": "day", "id": "YYYY-MM-DD" },
                  { "kind": "metric", "id": "<metric>", "day": "YYYY-MM-DD" }, { "kind": "exercise", "id": "<exercise name>" },
                  { "kind": "note", "id": "<note id>" } ] }
    ]
  }
}
```

With no flags, send `"notices": []`.

**`coach.memory_md`** (rewrite it whole every run, at most ~400 words): `## Watching` (what might become a
flag, with the numbers so far) and `## Log` (the last 14 runs as dated one-liners: what you flagged, or
"no flags"). Every number in it comes from today's input.

## Step 4: submit

```
curl -sS --fail-with-body -X POST -H 'content-type: application/json' \
  --data @/tmp/analysis.json https://your-app.vercel.app/api/analysis/submit
```

It returns `{"id": "..."}` and stores your flags and memory in one transaction. It answers 400 with exactly
what to change when a ref doesn't exist or a flag has a calorie number or mentions money or a business.
Change exactly that (dropping the item always works) and submit again.

## Final message

One line: the analysis id and your flags (or "no flags"). If you could not complete, one line with the error.
