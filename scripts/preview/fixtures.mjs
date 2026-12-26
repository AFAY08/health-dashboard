import { createHash } from "node:crypto";
export const PREVIEW_VAULT_KEY = "cvk_" + "p".repeat(43);
// Synthetic, deterministic data for the local dashboard preview. Not real health data.
const TZ = "America/New_York";
const today = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const addDays = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const around = (v, spread) => Math.round((v + (rnd() - 0.5) * 2 * spread) * 10) / 10;

const catalog = [
  ["dietary_energy", "Calories", "nutrition", "kcal", true], ["protein", "Protein", "nutrition", "g", true],
  ["carbohydrates", "Carbs", "nutrition", "g", true], ["total_fat", "Fat", "nutrition", "g", true],
  ["caffeine", "Caffeine", "nutrition", "mg", true], ["step_count", "Steps", "activity", "count", true],
  ["active_energy", "Active energy", "activity", "kcal", true], ["walking_running_distance", "Walk/run distance", "activity", "mi", true],
  ["resting_heart_rate", "Resting heart rate", "vitals", "count/min", true], ["heart_rate_avg", "Heart rate (avg)", "vitals", "count/min", true],
  ["respiratory_rate", "Respiratory rate", "vitals", "count/min", true], ["blood_oxygen_saturation", "Blood oxygen", "vitals", "%", true],
  ["weight_body_mass", "Weight", "body", "lb", true], ["sleep_total_hr", "Sleep", "sleep", "hr", true],
].map(([metric, display_name, category, expected_unit, key_metric]) => ({ metric, display_name, category, expected_unit, key_metric, is_known: true }));
const base = { dietary_energy: [2600, 450], protein: [150, 35], carbohydrates: [300, 70], total_fat: [85, 20], caffeine: [120, 80],
  step_count: [8500, 3500], active_energy: [520, 180], walking_running_distance: [3.8, 1.6], resting_heart_rate: [58, 4],
  heart_rate_avg: [72, 6], respiratory_rate: [15, 1.2], blood_oxygen_saturation: [97, 1.2], weight_body_mass: [158, 1.5], sleep_total_hr: [8, 1] };

const days = []; for (let i = 119; i >= 0; i--) days.push(addDays(today, -i));
const daily_metrics = [], day_coverage = [], day_status = [], sleep_sessions = [];
for (const d of days) {
  const ate = rnd() > 0.17;
  for (const m of catalog) {
    if (m.category === "nutrition" && !ate) continue;
    if (m.metric === "weight_body_mass" && rnd() > 0.45) continue;
    const [v, s] = base[m.metric];
    daily_metrics.push({ day: d, metric: m.metric, value: Math.max(0, around(v, s)), unit: m.expected_unit, is_outlier: false, source: null });
  }
  const sl = daily_metrics.find((x) => x.day === d && x.metric === "sleep_total_hr");
  const total = sl.value, deep = around(total * 0.18, 0.3), rem = around(total * 0.22, 0.3);
  sleep_sessions.push({ day: d, total_sleep_hr: total, deep_hr: deep, rem_hr: rem, core_hr: Math.round((total - deep - rem) * 100) / 100,
    awake_hr: around(0.3, 0.2), sleep_start: `${addDays(d, -1)}T23:${String(Math.floor(rnd() * 59)).padStart(2, "0")}:00-05:00`,
    sleep_end: `${d}T07:${String(Math.floor(rnd() * 59)).padStart(2, "0")}:00-05:00`, source: "Watch", stages_mismatch: false });
  const status = d >= today ? "in_progress" : ate ? "complete" : "incomplete";
  day_coverage.push({ day: d, has_nutrition: ate, has_sleep: true, has_vitals: true, has_activity: true, metric_count: 40, updated_at: `${d}T07:30:00Z` });
  day_status.push({ day: d, status, overridden: false, has_nutrition: ate, has_sleep: true, has_vitals: true, has_activity: true, metric_count: 40 });
}
const statusOf = Object.fromEntries(day_status.map((s) => [s.day, s.status]));
const metrics_counted = daily_metrics
  .filter((m) => statusOf[m.day] !== "in_progress" && (catalog.find((c) => c.metric === m.metric).category !== "nutrition" || statusOf[m.day] === "complete"))
  .map((m) => ({ ...m, category: catalog.find((c) => c.metric === m.metric).category }));

const program = {
  Anterior: [["Bench", 190, 3], ["Barbell Squat", 235, 3], ["Cable Lateral Raise", 22.5, 5], ["Low to High Cable Fly", 20, 7], ["Cuffed Tricep Extension", 47.5, 8]],
  Posterior: [["Lat Pulldown", 160, 8], ["Dumbbell Curl", 50, 4], ["Flared Machine Row", 175, 7], ["SLDL", 255, 6], ["Hamstring Curl", 220, 7]],
};
const workout_sessions = [], exercise_session_summary = [], workout_set_metrics = [];
let n = 0;
for (const d of days.slice(-42)) {
  const dow = new Date(`${d}T12:00:00Z`).getUTCDay();
  const dayName = dow === 1 || dow === 4 ? "Anterior" : dow === 2 || dow === 5 ? "Posterior" : null;
  if (!dayName || d >= today) continue;
  const sid = `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
  workout_sessions.push({ session_id: sid, day: d, day_name: dayName, session_note: n % 5 === 0 ? "felt strong" : null, start_time: "07:30:00", program_version: "v" });
  program[dayName].forEach(([ex, w, r], i) => {
    const top = w + Math.floor(n / 4) * 2.5;
    exercise_session_summary.push({ session_id: sid, day: d, day_name: dayName, exercise: ex, exercise_order: i + 1, sets: 2,
      top_weight: top, best_e1rm: Math.round(top * (1 + (r + 1) / 30) * 10) / 10, tonnage: top * r * 2, avg_rir: 1 });
    [r, Math.max(r - 1, 1)].forEach((reps, k) => workout_set_metrics.push({ session_id: sid, day: d, day_name: dayName, exercise: ex, exercise_order: i + 1,
      set_no: k + 1, weight: top, reps, rir: 1, is_warmup: false, rest_min: 3, unilateral: false, note: null, tonnage: top * reps, e1rm: Math.round(top * (1 + (reps + 1) / 30) * 10) / 10 }));
  });
}
const yesterday = addDays(today, -1);
const analyses = [0, 1, 2].map((i) => ({
  id: `a000000${i}-0000-4000-8000-000000000000`, through_date: addDays(yesterday, -i), created_at: `${addDays(today, -i)}T10:47:00Z`,
  model: "claude-opus-5-5", status: "complete", philosophy_version: "v7",
  output: {
    summary: i === 0
      ? "Sleep held at 8.1 h with steady bedtimes, and resting HR sits 3 bpm under its 28-day baseline. Training Philosophy v7: Bench is progressing; Flared Machine Row stalled but stopped at step 4 because Lat Chest Supported Low Row is still climbing."
      : "Earlier summary for comparison.",
    insights: [
      { category: "sleep", title: "Bedtime drifted 35 min later over 4 nights", body: "The two shortest nights followed the two latest bedtimes. Anchoring lights-out near 11:15 PM is the simplest lever.", confidence: "medium", evidence: [{ label: "Bedtime shift", value: 35, unit: "min" }] },
      { category: "training", title: "Bench beat its previous best", body: "195 × 3, 3 at RIR 1 beats 190 × 3, 3. Rep range 3–8: not at the top yet, so hold the weight.", confidence: "high", evidence: [{ label: "Top set", value: "195 × 3" }, { label: "Note", value: "the workout for today and tomorrow will be the baseline numbers, ant was done on Friday on purpose, and post on Saturday, after that it will be the normal schedule." }] },
      { category: "nutrition", title: "Protein averaged 148 g over 5 of 7 tracked days", body: "Two incomplete days are left out. That's about 0.94 g per lb at 158 lb.", confidence: "medium", evidence: [{ label: "Protein avg", value: 148, unit: "g" }] },
      { category: "vitals", title: "Resting HR 3 bpm under baseline", body: "Lowest 7-day average in 90 days, alongside steady sleep.", confidence: "medium", evidence: [{ label: "RHR 7d", value: 55.2, unit: "bpm", baseline: 58.1 }] },
    ],
    data_gaps: i === 0 ? ["Rest wasn't logged, so comparability can't be checked."] : [],
    ...(i === 0 ? { coach: {
      headline: "Posterior today: beat last time on every lift; SLDL stays at 267.5.",
      note_md: "## Today's focus\nSleep is the limiter: 6.4 h a night this week against 8. **Lights out by 11:15 tonight.**\n## Today\nPosterior. Lat Pulldown 172.5 for 8/7 or better; Dumbbell Curl goes to 65.\n## Last session\nAnterior: Bench 195 × 3, 3 at RIR 1 beat 190 × 3, 3. Squat held.\n## What I'm watching\n- SLDL flat 3 sessions: same weight, chase 6/5.\n- Bedtime drifted 35 min later; aim for lights-out by 11:15.\n## Commitments\nResolved: Bench +1 rep (done, 190 × 7/5). New: log RIR on every working set.\n## Data quality\nExcluded Tuesday's weigh-in (6.1 lb above trend).\n## Waiting for data\nRest times aren't logged yet.",
    } } : {}),
  },
}));
const journal_entries = [
  { id: "j1", day: addDays(today, -2), category: "Cardio", text: "Went on a run", minutes: 30, distance_mi: 3.1, read_by_analysis_id: analyses[0].id, read_at: `${today}T10:47:00Z`, edited_after_read: false, created_at: `${addDays(today, -2)}T20:00:00Z`, deleted_at: null },
  { id: "j2", day: addDays(today, -6), category: "Stress", text: "Exam week", minutes: null, distance_mi: null, read_by_analysis_id: analyses[1].id, read_at: `${addDays(today, -5)}T10:47:00Z`, edited_after_read: false, created_at: `${addDays(today, -6)}T20:00:00Z`, deleted_at: null },
  { id: "j3", day: yesterday, category: null, text: "Slept with the window open", minutes: null, distance_mi: null, read_by_analysis_id: null, read_at: null, edited_after_read: false, created_at: `${today}T01:00:00Z`, deleted_at: null },
];
const muscles = [["chest", "Chest"], ["front_delt", "Front delt"], ["side_delt", "Side delt"], ["rear_delt", "Rear delt"], ["traps", "Traps"], ["lats", "Lats"], ["triceps", "Triceps"], ["biceps", "Biceps"], ["quads", "Quads"], ["hamstrings", "Hamstrings"]]
  .map(([muscle, display_name], sort) => ({ muscle, display_name, sort }));
const v7_movement_status = Object.entries(program).flatMap(([day_name, list]) => list.map(([exercise, w, r], i) => ({
  day_name, exercise, status: ["progressing", "add_weight", "holding", "stalled", "learning"][i % 5], grooved: i % 5 !== 4,
  exposures_since_reset: 8 + i, last_day: yesterday, last_top_weight: w, last_reps_at_top: r * 2, best_top: w, best_reps: r * 2,
  rep_min: 3, rep_max: 8, top_of_range: i % 5 === 1, progressing: i % 5 < 2, stall_streak: i % 5 === 3 ? 3 : 0, raw_streak: i % 5 === 3 ? 3 : 0,
  in_recovery: false, rest_logged: false, limiters: [{ muscle: "chest", role: "limiter", status: i % 2 ? "provisional" : "confirmed" }],
  limiter_confirmed: i % 2 === 0, in_program: true })));
const v7_muscles = muscles.map((m, i) => ({ muscle: m.muscle, display_name: m.display_name, week_volume: i % 3 ? 4 + i * 0.5 : null, week_provisional: i % 2 === 1,
  last_week_volume: 6 + i * 0.5, last_week_provisional: i % 2 === 1, limiter_coverage_this_week: "covered", limiter_coverage_last_week: i === 6 ? "missing" : i % 2 ? "covered (provisional)" : "covered",
  movements: [{ exercise: "Bench", day_name: "Anterior", status: "progressing", role: "limiter" }], muscle_stalled: false, probe: i === 1 ? "eligible for a probe" : "not eligible: every movement must be grooved and progressing" }));

// PREVIEW_MISSING_SLEEP=1: the tracker wasn't worn the night before "yesterday" ends.
if (process.env.PREVIEW_MISSING_SLEEP) {
  const gone = new Set(["sleep_total_hr", "resting_heart_rate", "respiratory_rate", "heart_rate_avg"]);
  for (const arr of [daily_metrics, metrics_counted]) {
    for (let i = arr.length - 1; i >= 0; i--) if (arr[i].day === yesterday && gone.has(arr[i].metric)) arr.splice(i, 1);
  }
  for (let i = sleep_sessions.length - 1; i >= 0; i--) if (sleep_sessions[i].day === yesterday) sleep_sessions.splice(i, 1);
  for (const arr of [day_coverage, day_status]) arr.filter((r) => r.day === yesterday).forEach((r) => { r.has_sleep = false; });
}


// Finance (synthetic totals, never real money): 6 closed months, this month so far, 10 Sunday syncs with balances.
const finance = (() => {
  const monthStart = (d) => `${d.slice(0, 7)}-01`;
  const shiftMonth = (m, n) => { const x = new Date(`${m}T12:00:00Z`); x.setUTCMonth(x.getUTCMonth() + n); return x.toISOString().slice(0, 10); };
  const lastDay = (m) => addDays(shiftMonth(m, 1), -1);
  const usual = { housing: 95000, bills: 14000, groceries: 42000, dining: 21000, transport: 9000, shopping: 15000, subscriptions: 4600, fitness: 6000, entertainment: 7000 };
  const periods = [], spend = [], notes = [], balances = [];
  const cats = (scale) => Object.fromEntries(Object.entries(usual).map(([k, v]) => [k, Math.round(v * scale * (0.8 + rnd() * 0.4))]));
  const put = (kind, start, end, as_of, final, income, by, summary = null) => {
    periods.push({ kind, start_day: start, end_day: end, as_of, final, income_cents: income, spend_cents: Object.values(by).reduce((a, v) => a + v, 0), currency: "USD", summary, synced_at: `${as_of}T22:00:00Z` });
    for (const [category, amount_cents] of Object.entries(by)) spend.push({ kind, start_day: start, category, amount_cents });
  };
  const thisMonth = monthStart(today);
  for (let i = 6; i >= 1; i--) {
    const m = shiftMonth(thisMonth, -i);
    put("month", m, lastDay(m), lastDay(m), true, 400000 + Math.round(rnd() * 40000), cats(1), i === 1 ? "Spent about $2,300 of $4,200 in; saved 45%. Dining ran over its limit; groceries were under." : null);
    notes.push({ run: "monthly", start_day: m, position: 1, body: "Dining ran over its limit two months running.", written_on: addDays(lastDay(m), 1), created_at: `${lastDay(m)}T22:00:00Z` });
  }
  const elapsed = Number(today.slice(8, 10)) / Number(lastDay(thisMonth).slice(8, 10));
  const mtd = cats(elapsed); mtd.housing = 95000; mtd.dining = Math.round(26000 * elapsed * 1.5); mtd.travel = 18000;
  put("month", thisMonth, lastDay(thisMonth), today, false, Math.round(400000 * elapsed), mtd);
  const isoDow = (d) => (new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7;
  const lastSunday = addDays(today, -((isoDow(today) + 1) % 7));
  for (let w = 9; w >= 0; w--) {
    const sun = addDays(lastSunday, -7 * w), mon = addDays(sun, -6);
    put("week", mon, sun, sun, false, 100000, cats(0.23));
    balances.push({ as_of: sun, account: "Chase checking", kind: "checking", balance_cents: 380000 + (9 - w) * 9000 + Math.round(rnd() * 20000), currency: "USD", synced_at: `${sun}T22:00:00Z` });
    balances.push({ as_of: sun, account: "High yield savings", kind: "savings", balance_cents: 1200000 + (9 - w) * 25000, currency: "USD", synced_at: `${sun}T22:00:00Z` });
    if (w % 2 === 0) balances.push({ as_of: sun, account: "Discover card", kind: "credit", balance_cents: -(30000 + Math.round(rnd() * 40000)), currency: "USD", synced_at: `${sun}T22:00:00Z` });
  }
  ["Dining is past its limit with the month not over.", "Travel is new this month: one trip, not a trend.", "Groceries are on pace with usual."]
    .forEach((body, i) => notes.push({ run: "weekly", start_day: addDays(lastSunday, -6), position: i + 1, body, written_on: lastSunday, created_at: `${lastSunday}T22:00:00Z` }));
  const budgets = [["housing", 95000], ["groceries", 45000], ["dining", 20000], ["shopping", 15000], ["subscriptions", 5000]]
    .map(([category, monthly_limit_cents]) => ({ category, monthly_limit_cents, updated_at: `${today}T00:00:00Z` }));
  // The Sunday review's inputs (ADR-049): bills by due day, the cushion; no unlinked account in the full scenario.
  const finance_bills = [["Rent", 95000, 1], ["Phone", 4600, 15], ["Gym", 6000, 5]]
    .map(([name, amount_cents, due_day], i) => ({ id: `f0000000-0000-4000-8000-${String(i).padStart(12, "0")}`, name, amount_cents, due_day, created_at: `${today}T00:00:00Z` }));
  const finance_settings = [{ id: true, cushion_cents: 50000, updated_at: `${today}T00:00:00Z` }];
  return { finance_periods: periods, finance_spend: spend, finance_balances: balances, finance_budgets: budgets, finance_notes: notes, finance_bills, finance_settings, finance_unlinked: [] };
})();


// Business and goals (synthetic, ADR-042/043): a TikTok Shop affiliate tracker with 3 months of posts, a general
// business with entries, ideas at each stage, and this quarter's goals across areas.
const business = (() => {
  const tt = "b0000000-0000-4000-8000-000000000001", fr = "b0000000-0000-4000-8000-000000000002";
  const businesses = [
    { id: tt, name: "TikTok Shop affiliate", kind: "tiktok_affiliate", status: "live", started_on: addDays(today, -95), created_at: `${addDays(today, -95)}T12:00:00Z` },
    { id: fr, name: "Video editing gigs", kind: "general", status: "live", started_on: addDays(today, -120), created_at: `${addDays(today, -120)}T12:00:00Z` },
  ];
  const items = ["Mini blender, white", "LED desk lamp", "Gym water jug 64oz", "Phone tripod", "Resistance bands set", "Cable organizer", "Shower filter", "Posture corrector"];
  const hooks = ["I did not expect this to work", "Stop scrolling if you lift", "This fixed my desk setup", "Under $20 and it slaps"];
  const tiktok_posts = [], tiktok_snapshots = [];
  for (let i = 0; i < 26; i++) {
    const posted = addDays(today, -90 + i * 3 + Math.floor(rnd() * 2));
    if (posted > today) break;
    const id = `p0000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    tiktok_posts.push({ id, business_id: tt, posted_on: posted, link: `https://www.tiktok.com/@creator/video/${7000000000 + i}`, item: items[i % items.length],
      hook: hooks[i % hooks.length], cost_cents: i % 5 === 0 ? 1899 : null, minutes: 25 + Math.round(rnd() * 40), notes: null });
    const v72 = Math.round(80 + rnd() * 500 + i * 18), v24 = Math.round(v72 * (0.45 + rnd() * 0.25));
    const snap = (age, views, captured) => {
      const clicks = Math.round(views * (0.02 + rnd() * 0.03)), orders = Math.round(clicks * (0.05 + rnd() * 0.12));
      const gmv = orders * 2200, est = Math.round(gmv * 0.12);
      return { post_id: id, age, captured_on: captured, views, clicks, orders, gmv_cents: gmv, est_commission_cents: est,
        settled_commission_cents: age === "final" ? est : null, updated_at: `${captured}T12:00:00Z` };
    };
    if (addDays(posted, 1) <= today) tiktok_snapshots.push(snap("24h", v24, addDays(posted, 1)));
    if (addDays(posted, 3) <= today) tiktok_snapshots.push(snap("72h", v72, addDays(posted, 3)));
    if (addDays(posted, 20) <= today) tiktok_snapshots.push(snap("final", Math.round(v72 * 1.3), addDays(posted, 20)));
  }
  // Sunday screenshot readings (ADR-049): last Sunday's capture of the 8 newest posts (unknown commission stays blank).
  const sunday = addDays(today, -((new Date(`${today}T12:00:00Z`).getUTCDay()) % 7));
  const tiktok_readings = tiktok_posts.slice(-8).filter((p) => p.posted_on <= sunday).map((p, i) => ({ post_id: p.id, captured_on: sunday,
    views: 150 + i * 70, clicks: 4 + i, orders: i % 3 === 0 ? 1 : 0, est_commission_cents: i % 3 === 0 ? 260 : null, settled_commission_cents: null, updated_at: `${sunday}T20:00:00Z` }));
  const business_entries = [];
  for (let i = 0; i < 14; i++) {
    const d = addDays(today, -100 + i * 7);
    business_entries.push({ id: `e0000000-0000-4000-8000-${String(i).padStart(12, "0")}`, business_id: fr, day: d, kind: "revenue", amount_cents: 6000 + Math.round(rnd() * 9000), minutes: null, note: "Client edit" });
    business_entries.push({ id: `e1000000-0000-4000-8000-${String(i).padStart(12, "0")}`, business_id: fr, day: d, kind: "hours", amount_cents: null, minutes: 90 + Math.round(rnd() * 120), note: null });
  }
  business_entries.push({ id: "e2000000-0000-4000-8000-000000000001", business_id: fr, day: addDays(today, -40), kind: "cost", amount_cents: 2999, minutes: null, note: "Editing software" });
  business_entries.push({ id: "e2000000-0000-4000-8000-000000000002", business_id: tt, day: addDays(today, -60), kind: "cost", amount_cents: 1500, minutes: null, note: "Ring light" });
  const ideas = [["Amazon storefront", [["idea", "Same products, second payout", -30]]],
    ["Faceless product compilations", [["idea", "Less time per post", -50], ["testing", "Posting 3 a week for a month", -20]]],
    ["Live selling", [["idea", "Big GMV on lives", -70], ["testing", "Two lives", -45], ["kill", "Sold nothing in two hours each", -30]]],
    ["Gym gear niche", [["idea", "I already film at the gym", -80], ["testing", "10 posts", -60], ["keep", "Best views per post of any niche", -35]]]];
  const business_ideas = [], business_idea_steps = [];
  ideas.forEach(([title, steps], i) => {
    const id = `i0000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    business_ideas.push({ id, title, created_at: `${addDays(today, steps[0][2])}T12:00:00Z` });
    steps.forEach(([status, reason, off], j) => business_idea_steps.push({ id: `s${i}${j}000000-0000-4000-8000-000000000000`.slice(0, 36), idea_id: id, status, reason, day: addDays(today, off), created_at: `${addDays(today, off)}T12:00:00Z` }));
  });
  const q = `${today.slice(0, 4)}-Q${Math.floor((Number(today.slice(5, 7)) - 1) / 3) + 1}`;
  const goal = (n, area, title, metric, target, extra = {}) => ({ id: `g0000000-0000-4000-8000-${String(n).padStart(12, "0")}`, quarter: q, area, title, metric, metric_arg: null,
    target, start_value: null, manual_value: null, unit: null, status: "active", created_at: `${today}T00:00:0${n}Z`, updated_at: `${today}T00:00:00Z`, ...extra });
  const life_goals = [
    goal(1, "health", "Average 8 hours of sleep", "sleep_avg", 8),
    goal(2, "training", "Train 40 times this quarter", "workouts", 40),
    goal(3, "health", "Weigh 162 lb", "weight", 162, { start_value: 156 }),
    goal(4, "finance", "Save $3,000", "savings", 3000),
    goal(5, "business", "TikTok profit $250", "business_profit", 250, { metric_arg: tt }),
    goal(6, "life", "Read 6 books", null, 6, { unit: "books", manual_value: 2 }),
    goal(7, "habits", "Habits 80% of days", "habit_rate", 80),
  ];
  const isoDow = (d) => (new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7;
  const monday = addDays(today, -isoDow(today) - 7);
  const business_notes = ["Median views at 72h rose to 610 from 420 over the 4 weeks before; 9 of 10 posts cleared 300.",
    "Best post: LED desk lamp (\"Stop scrolling if you lift\"), 997 views at 72h; the lift-themed hooks averaged twice the others.",
    "2 posts are missing their 72h numbers.", "Try next week: two more lift-themed hooks on gym gear."]
    .map((body, i) => ({ week_start: monday, position: i + 1, body, written_on: addDays(monday, 6), created_at: `${addDays(monday, 6)}T22:00:00Z` }));
  return { businesses, business_entries, tiktok_posts, tiktok_snapshots, tiktok_readings, business_ideas, business_idea_steps, life_goals, business_notes };
})();

// PREVIEW_SCENARIO=early: a new account's first week (synthetic): one weekly sync with
// $0 spent this week, a month-to-date total in one category, three balances (one a card of kind "other"), no limits,
// no closed months, no notes from a close; no businesses, ideas or goals; no habits.
if (process.env.PREVIEW_SCENARIO === "early") {
  const isoDow = (d) => (new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7;
  const mon = addDays(today, -isoDow(today)), m1 = `${today.slice(0, 7)}-01`;
  const end = addDays(new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 1)).toISOString().slice(0, 10), -1);
  finance.finance_periods = [
    { kind: "week", start_day: mon, end_day: addDays(mon, 6), as_of: today, final: false, income_cents: 0, spend_cents: 0, currency: "USD", summary: null, synced_at: `${today}T22:00:00Z` },
    { kind: "month", start_day: m1, end_day: end, as_of: today, final: false, income_cents: 120000, spend_cents: 4300, currency: "USD", summary: null, synced_at: `${today}T22:00:00Z` },
  ];
  finance.finance_spend = [{ kind: "month", start_day: m1, category: "shopping", amount_cents: 4300 }];
  finance.finance_balances = [["Checking", "checking", 210000], ["Savings", "savings", 640000], ["Card", "other", -3100]]
    .map(([account, kind, balance_cents]) => ({ as_of: today, account, kind, balance_cents, currency: "USD", synced_at: `${today}T22:00:00Z` }));
  finance.finance_budgets = [];
  finance.finance_bills = []; finance.finance_settings = [];
  finance.finance_unlinked = [{ as_of: today, account: "Discover card" }];
  finance.finance_notes = ["Nothing spent this week so far.", "One shopping purchase this month.", "Link the card so its spending shows.", "Set monthly limits to see budget vs actual."]
    .map((body, i) => ({ run: "weekly", start_day: mon, position: i + 1, body, written_on: today, created_at: `${today}T22:00:00Z` }));
  for (const k of Object.keys(business)) business[k] = [];
}

export const tables = {
  ...finance,
  ...business,
  metric_catalog: catalog, daily_metrics, metrics_counted, day_coverage, day_status, sleep_sessions,
  workout_sessions, exercise_session_summary, analyses, journal_entries, muscles,
  day_overrides: [],
  raw_files: [{ id: "r1", name: "HealthAutoExport-x.json", kind: "health", status: "ingested", attempts: 1, error: null, modified_time: `${today}T07:00:00Z`, warnings: [] }],
  ingest_runs: [0, 1, 2].map((i) => ({ id: `i${i}`, trigger: i ? "schedule:ingest-0230" : "manual", started_at: `${addDays(today, -i)}T07:30:00Z`, finished_at: `${addDays(today, -i)}T07:30:40Z`, files_seen: 112, files_new: 2, files_ingested: 2, files_skipped: 110, files_failed: 0, files_quarantined: 0, error: null })),
  profile: [["age", "Age", "30"], ["height", "Height", "6'0\""], ["supplements", "Daily supplements", "Example supplement"], ["training_time", "Usual training time", "Mornings"], ["pre_workout", "Before training", "Carbs, caffeine, hydration"], ["schedule", "Split", "Anterior Mon + Thu, Posterior Tue + Fri"]]
    .map(([key, label, value], sort) => ({ key, label, value, sort })),
  philosophy_versions: [{ version: "v7", hash: "354cfcf0b4dcdd7c0c75", source_url: "https://claude.ai/artifact/x", created_at: today }],
  limiter_questions: [
    { id: "q1", exercise: "Barbell Squat", muscle: "quads", question: "When a squat set ends, what gives out first?", status: "open", asked_at: `${today}T00:00:00Z` },
    { id: "q2", exercise: "SLDL", muscle: "hamstrings", question: "What ends an SLDL set: hamstrings, glutes, lower back, or grip?", status: "open", asked_at: `${today}T00:00:00Z` },
  ],
  exercise_muscle_credits: [
    { exercise: "Bench", muscle: "chest", role: "limiter", credit: 1, status: "confirmed", source: "lifter", note: null },
    { exercise: "Bench", muscle: "triceps", role: "passenger", credit: 0.5, status: "provisional", source: "seed", note: null },
    { exercise: "SLDL", muscle: "hamstrings", role: "limiter", credit: 1, status: "provisional", source: "seed", note: null },
  ],
  actions: [{ action: "chest_across", display_name: "Arm across the body", muscle: "chest", sort: 0 }],
  exercise_actions: [{ exercise: "Bench", action: "chest_across", status: "provisional" }],
  movement_events: [], volume_changes: [],
  workout_set_metrics,
  coach_goals: [{ id: 1, goal: "lean_bulk", focus: "Get bigger and stronger", weekly_gain_lb: 0.2, weekly_rate_pct: 0.1, sleep_target_hr: 8, bedtime_target: "23:00:00", steps_target: 13000, protein_target_g: 150, diet_app_note: "", updated_at: `${today}T00:00:00Z` }],
  lift_goals: [{ exercise: "Bench", target_weight: 225, target_reps: 5, by_date: null, note: null }],
  coach_commitments: [
    { id: "c0000000-0000-4000-8000-000000000001", analysis_id: null, created_on: today, domain: "sleep", area_id: null, text: "Lights out by 11:00 PM", target: "8 h or more on 4 of the next 5 nights", check_on: addDays(today, 4), status: "open", status_source: null, status_at: null, outcome: null },
    { id: "c0000000-0000-4000-8000-000000000002", analysis_id: null, created_on: today, domain: "training", area_id: null, text: "Log RIR on every working set", target: "RIR on all working sets next session", check_on: addDays(today, 1), status: "open", status_source: null, status_at: null, outcome: null },
    { id: "c0000000-0000-4000-8000-000000000004", analysis_id: null, created_on: addDays(today, -4), domain: "activity", area_id: null, text: "Walk 8,000 steps a day", target: "8,000+ steps on 3 of the last 4 days", check_on: today, status: "open", status_source: null, status_at: null, outcome: null },
    { id: "c0000000-0000-4000-8000-000000000003", analysis_id: null, created_on: addDays(today, -6), domain: "training", area_id: null, text: "Beat 190 x 6/5 on Bench", target: "+1 rep on one set", check_on: addDays(today, -2), status: "done", status_source: "coach", status_at: null, outcome: "190 x 7/5" },
  ],
  coach_memory: [{ id: "m1", analysis_id: null, created_at: `${today}T10:47:00Z`, content: "# Coach Memory\n\n## Athlete\n18, lean bulk at +0.2 lb/week. Anterior/Posterior split.\n\n## Lifts\n- **Bench**: climbing ~2.5 lb every 2 weeks.\n- **Flared Machine Row**: stalled, Part 5 step 4.\n\n## What works\n- Short, specific commitments get done." }],
  coach_reviews: [{ week_start: addDays(today, -((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7) - 7), analysis_id: null, created_at: `${today}T10:47:00Z`, content: "## Week in review\n\n4 of 4 sessions. Bench +1 rep. Sleep 7.6 h average, under target." }],
  data_flags: workout_sessions.slice(-1).map((ws) => ({ id: "f0000000-0000-4000-8000-000000000001", scope: "session", session_id: ws.session_id, exercise: null, set_no: null, is_warmup: null,
    day: null, metric: null, kind: "different_gym", effect: "not_comparable", note: "Guessed the cable stacks; went by RIR", source: "lifter", analysis_id: null, created_at: `${today}T12:00:00Z`, cleared_at: null })),
  coach_actions: [
    { id: "e0000000-0000-4000-8000-000000000001", analysis_id: null, action: "flag_data", payload: { action: "flag_data", scope: "metric", day: addDays(today, -3), metric: "weight_body_mass", kind: "bad_reading", effect: "exclude" }, target_id: "f0000000-0000-4000-8000-000000000002", reason: "Weigh-in 6.1 lb above trend, next day back to normal", created_at: `${today}T10:47:00Z`, undone_at: null, undone_by: null },
    { id: "e0000000-0000-4000-8000-000000000002", analysis_id: null, action: "set_day_status", payload: { action: "set_day_status", day: addDays(today, -4), status: "incomplete", previous: null }, target_id: addDays(today, -4), reason: "1,424 kcal logged; breakfast and lunch missing", created_at: `${addDays(today, -1)}T10:47:00Z`, undone_at: `${today}T08:00:00Z`, undone_by: "lifter" },
  ],
  data_corrections: [{ id: "d0000000-0000-4000-8000-000000000001", source: "coach", analysis_id: null, session_id: workout_sessions.at(-1).session_id, exercise: "Bench", set_no: 2, is_warmup: false,
    field: "reps", old_value: 60, new_value: 6, reason: "60 reps at 202.5 lb is a typo for 6", status: "proposed", created_at: `${today}T10:47:00Z`, decided_at: null }],
  // Detector layer. Day one 45 days back so the synthetic history counts; one stored proposal awaiting a decision.
  app_config: [{ key: "timezone", value: "America/New_York" }, { key: "day_one", value: addDays(today, -45) }],
  coach_flag_log: [],
  coach_calls: [
    { id: "ca000000-0000-4000-8000-000000000001", day: addDays(today, -9), kind: "flag", key: "sleep:short", action: "Lights out by 23:00 on work nights.", number: "Sleep 6.4 h a night over 7 nights",
      metric: "sleep_total_hr", direction: "up", baseline: 6.4, check_on: addDays(today, -2), result: "worked", before: 6.4, after: 7.1, note: "sleep_total_hr: 6.4 → 7.1 (+10.9%) over 7 data points.", evaluated_on: addDays(today, -1), created_at: `${addDays(today, -9)}T13:00:00Z` },
    { id: "ca000000-0000-4000-8000-000000000002", day: addDays(today, -20), kind: "flag", key: "stall:Barbell Squat", action: "Squat: hold the weight, add a rep a week.", number: "Squat e1RM flat for 3 sessions",
      metric: "e1rm:Barbell Squat", direction: "up", baseline: 250, check_on: addDays(today, -6), result: "didnt", before: 250, after: 249, note: "e1rm:Barbell Squat: 250 → 249 (-0.4%) over 2 data points.", evaluated_on: addDays(today, -6), created_at: `${addDays(today, -20)}T13:00:00Z` },
  ],
  coach_changes: [{ id: "e0000000-0000-4000-8000-000000000001", analysis_id: null, key: "add:triceps_overhead", kind: "add_exercise", size: "big",
    title: "Add Overhead Cable Triceps Extension: 2 sets on Anterior", detail: "v7 Triceps: two movements, one overhead and one at your side; if there's only room for one, it's the overhead one.",
    metric: "sets:triceps", direction: "up", baseline: 0, status: "proposed", created_on: today, decided_at: null, applied_on: null, evaluation: null, evaluated_on: null, created_at: `${today}T10:47:00Z` }],
  coach_questions: [
    { id: "c1000000-0000-4000-8000-000000000001", analysis_id: null, asked_on: today, domain: "training", question: "Thursday's Anterior session was at a different gym: did the cable stacks feel heavier or lighter than yours?", why: "Decides whether to treat those loads as a rough baseline or ignore them.", status: "open", answer: null, asked_at: `${today}T10:47:00Z`, answered_at: null },
    { id: "c1000000-0000-4000-8000-000000000002", analysis_id: null, asked_on: today, domain: "sleep", question: "Two of the shortest nights followed late bedtimes. Was anything keeping you up (screens, study, caffeine)?", why: null, status: "open", answer: null, asked_at: `${today}T10:47:00Z`, answered_at: null },
  ],
  // Preview-only key (synthetic): PREVIEW_VAULT_KEY below authenticates GET /api/analysis/vault in the preview.
  vault_keys: [
    { id: "b0000000-0000-4000-8000-000000000001", key_hash: createHash("sha256").update(PREVIEW_VAULT_KEY).digest("hex"), label: "Desktop", created_at: `${today}T11:00:00Z`, last_used_at: `${today}T11:30:00Z`, revoked_at: null },
    { id: "b0000000-0000-4000-8000-000000000002", key_hash: "0".repeat(64), label: "Old laptop", created_at: `${addDays(today, -9)}T11:00:00Z`, last_used_at: null, revoked_at: `${addDays(today, -2)}T11:00:00Z` },
  ],
  // Habits as 14-day tests (ADR-048): three running (the max): one settled (kept), one due for its day-14 verdict
  // (Lights out, sleep), one automatic (steps); three archived, including two automatic ones (their rows keep working).
  life_areas: process.env.PREVIEW_SCENARIO === "early" ? [] : [
    { id: "a0000000-0000-4000-8000-000000000001", name: "Read 20 minutes", description: "", kind: "check", unit: null, target: null, cadence: "daily", active: true, auto: null, sort: 0, created_at: `${addDays(today, -60)}T15:00:00Z`, improves: "just_do_it", test_start: null, test_days: 14, verdict: "keep", verdict_on: addDays(today, -45) },
    { id: "a0000000-0000-4000-8000-000000000002", name: "Study hours", description: "", kind: "number", unit: "h", target: 2, cadence: "daily", active: false, auto: null, sort: 1, created_at: `${addDays(today, -30)}T15:00:00Z`, improves: null, test_start: null, test_days: 14, verdict: null, verdict_on: null },
    { id: "a0000000-0000-4000-8000-000000000003", name: "Protein target", description: "", kind: "check", unit: null, target: null, cadence: "daily", active: false, auto: "protein", sort: 2, created_at: `${addDays(today, -60)}T15:00:00Z`, improves: null, test_start: null, test_days: 14, verdict: null, verdict_on: null },
    { id: "a0000000-0000-4000-8000-000000000004", name: "10k steps", description: "", kind: "check", unit: null, target: null, cadence: "daily", active: true, auto: "steps", sort: 3, created_at: `${addDays(today, -5)}T15:00:00Z`, improves: "just_do_it", test_start: addDays(today, -5), test_days: 14, verdict: null, verdict_on: null },
    { id: "a0000000-0000-4000-8000-000000000005", name: "Trained", description: "", kind: "check", unit: null, target: null, cadence: "daily", active: false, auto: "trained", sort: 4, created_at: `${addDays(today, -60)}T15:00:00Z`, improves: null, test_start: null, test_days: 14, verdict: null, verdict_on: null },
    { id: "a0000000-0000-4000-8000-000000000006", name: "No phone in bed", description: "", kind: "check", unit: null, target: null, cadence: "daily", active: false, auto: null, sort: 5, created_at: `${addDays(today, -60)}T15:00:00Z`, improves: null, test_start: null, test_days: 14, verdict: null, verdict_on: null },
    { id: "a0000000-0000-4000-8000-000000000007", name: "Lights out 22:30", description: "", kind: "check", unit: null, target: null, cadence: "daily", active: true, auto: null, sort: 6, created_at: `${addDays(today, -15)}T15:00:00Z`, improves: "sleep", test_start: addDays(today, -15), test_days: 14, verdict: null, verdict_on: null },
  ],
  // Read 20 minutes: most days for two months (a pattern with gaps); Study hours: a value most days; one override (10k steps, yesterday: not done).
  area_checkins: Array.from({ length: 60 }, (_, k) => k + 1).filter((i) => i % 7 !== 3 && i % 11 !== 5).map((i) => ({ area_id: "a0000000-0000-4000-8000-000000000001", day: addDays(today, -i), value: 1, note: null, updated_at: today }))
    .concat([1, 2, 4, 5, 6, 8, 9, 12].map((i) => ({ area_id: "a0000000-0000-4000-8000-000000000002", day: addDays(today, -i), value: 1.5 + (i % 3) * 0.5, note: null, updated_at: today })))
    .concat([{ area_id: "a0000000-0000-4000-8000-000000000004", day: addDays(today, -1), value: 0, note: null, updated_at: today }])
    // Lights out 22:30 (sleep: due once the night after its 14th day is in): 11 of its 14 days, both Tuesdays missed.
    .concat(Array.from({ length: 14 }, (_, k) => addDays(today, -15 + k)).filter((d, k, all) => new Date(`${d}T12:00:00Z`).getUTCDay() !== 2 && k !== (new Date(`${all[0]}T12:00:00Z`).getUTCDay() === 2 ? 1 : 0))
      .map((day) => ({ area_id: "a0000000-0000-4000-8000-000000000007", day, value: 1, note: null, updated_at: today }))),
};

// PREVIEW_SCENARIO=empty: a brand-new owner (settings and the program only; nothing logged, no coach rows), for empty states.
// PREVIEW_SCENARIO=one: the same plus one stored call (the first one), for one-point states.
if (process.env.PREVIEW_SCENARIO === "empty" || process.env.PREVIEW_SCENARIO === "one") {
  const keep = new Set(["app_config", "profile", "coach_goals", "program_versions", "exercise_catalog", "muscles", "metric_catalog", "philosophy_versions"]);
  const first = tables.coach_calls.slice(0, 1).map((c) => ({ ...c, day: addDays(today, -1), check_on: addDays(today, 6), result: null, before: null, after: null, evaluated_on: null }));
  for (const k of Object.keys(tables)) if (!keep.has(k)) tables[k] = [];
  if (process.env.PREVIEW_SCENARIO === "one") tables.coach_calls = first;
}

export const rpcs = {
  is_owner: true,
  v7_movement_status, v7_muscles,
  v7_stall_cards: [{ day_name: "Posterior", exercise: "Flared Machine Row", stopped_at: 4, step: "Muscle still progressing", detail: "Another movement for the same muscle is progressing: Lat Chest Supported Low Row (Posterior). The muscle is not stalled. Don't act.", provisional: true, rest_unchecked: true, exposures: 3 }],
  v7_coverage: [{ action: "chest_across", muscle: "chest", display_name: "Arm across the body", optional: false, covered_by: [{ exercise: "Bench", status: "provisional", in_program: true }], in_program: true, working_sets_28d: 16 },
    { action: "obliques_rotation", muscle: "obliques", display_name: "Trunk rotation / side bend", optional: false, covered_by: [], in_program: false, working_sets_28d: 0 }],
  v7_untracked_exercises: [{ exercise: "Abductor Machine" }],
  v7_global: { global_stall: false, grooved_movements: 8, grooved_stalled: 2, progressing_fell_3_weeks: false },
  v7_program_as_of: Object.entries(program).flatMap(([day_name, l]) => l.map(([exercise], i) => ({ version: "v", day_name, exercise, ex_order: i + 1, sets: 2, rep_min: 3, rep_max: 8 }))),
};
