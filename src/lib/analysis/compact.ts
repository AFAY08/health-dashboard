/**
 * The coach input, trimmed for the scheduled coach only (ADR-038). The dashboard keeps the full
 * coach context; the analysis input drops what the instructions never describe and what is already
 * summarised elsewhere, so each run reads less without losing a fact it uses:
 * - each lift keeps its last INPUT_EXPOSURES exposures (trend, signal, rest and 4-week change are
 *   computed from all of them) plus `exposuresTotal`; `last` and `previous` duplicate exposures
 *   (`lastComparable` stays, the next session is judged against it);
 * - `detectors.all` and `detectors.notShown` (lists the coach is never told about);
 * - the coach's own past flags keep what they said and the lifter's mark, without evidence and refs;
 * - the newest INPUT_FULL_NOTES daily notes in full, older ones as their headline;
 * - bodyweight in `history` only for periods starting on or after day one, and never a period's
 *   slope (ADR-045, ADR-078: `coach.weight` is the one weight read, gated and since day one);
 * - what the brief now writes itself (ADR-090) and the coach only ever copied: the wins, the weight-up
 *   forecast, the evening view (the late-night test stays, a finding can rest on it), the week's bedtimes
 *   and the check-in's target offers. `coach.brief` says what the note already carries.
 * Pure: returns a new object and never mutates the (cached, shared) coach.
 */
export const INPUT_EXPOSURES = 8;
/** The brief remembers what was said (ADR-090), so 3 past notes in full are enough to avoid repeating a finding. */
export const INPUT_FULL_NOTES = 3;
/** Fields the brief writes and the coach never needs to read (ADR-090). */
export const BRIEF_OWNED = ["wins", "weightUp", "bedtimeWeek", "targetOffers"];

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
/** A copy of `o` without `keys`. */
const omit = (o: Obj, ...keys: string[]): Obj => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

/** A history period's bodyweight fields (`coach_rollups`). */
export const HISTORY_WEIGHT_KEYS = ["weigh_ins", "weight_avg_lb", "weight_first_lb", "weight_last_lb", "weight_slope_lb_wk"];

/**
 * History periods without weigh-ins from before day one (a period that starts earlier drops its
 * weight fields) and without any period's weight slope: a week's slope is a direction on a few
 * weigh-ins, which ADR-045 allows only past the weight gate, and only from `coach.weight`.
 */
export function historySinceDayOne(history: unknown, dayOne: string | null): unknown {
  if (!isObj(history)) return history;
  const out: Obj = { ...history };
  for (const tier of ["weeks", "months", "quarters"]) {
    const periods = history[tier];
    if (!Array.isArray(periods)) continue;
    out[tier] = periods.map((p) => {
      if (!isObj(p)) return p;
      const before = dayOne === null || typeof p.from !== "string" || p.from < dayOne;
      return before ? omit(p, ...HISTORY_WEIGHT_KEYS) : omit(p, "weight_slope_lb_wk");
    });
  }
  return out;
}

/** Where the coach fetches the v7 text (ADR-094). */
export const V7_TEXT_URL = `${process.env.APP_URL ?? "https://your-app.vercel.app"}/api/analysis/v7`;

/**
 * The SQL input (`get_analysis_input`) without its two pre-day-one weight summaries:
 * `training_v7.weight_trend` (last 7 vs prior 7 days, no gate) and `baselines.weight_body_mass`
 * (28- and 90-day averages over weigh-ins before day one). `coach.weight` replaces both (ADR-078).
 * The v7 text (35 KB, a tenth of the input) is served on its own: the input keeps its version and hash (ADR-094).
 */
export function compactSqlInput(data: unknown): Obj {
  if (!isObj(data)) return { ...(data as object) };
  const out: Obj = { ...data };
  if (isObj(data.training_v7)) {
    const v7 = omit(data.training_v7, "weight_trend");
    if (isObj(v7.philosophy)) v7.philosophy = { ...omit(v7.philosophy, "text"), text_url: V7_TEXT_URL };
    out.training_v7 = v7;
  }
  if (isObj(data.baselines)) out.baselines = omit(data.baselines, "weight_body_mass");
  return out;
}

export function compactCoachInput<C extends Obj>(coach: C): C {
  const out: Obj = { ...coach };
  if (Array.isArray(coach.lifts)) {
    out.lifts = coach.lifts.map((l) => {
      if (!isObj(l)) return l;
      const ex = Array.isArray(l.exposures) ? l.exposures : [];
      return { ...omit(l, "last", "previous"), exposures: ex.slice(-INPUT_EXPOSURES), exposuresTotal: ex.length };
    });
  }
  if (isObj(coach.detectors)) {
    out.detectors = omit(coach.detectors, "all", "notShown");
  }
  if (isObj(coach.flagReview) && Array.isArray(coach.flagReview.notices)) {
    out.flagReview = { ...coach.flagReview, notices: coach.flagReview.notices.map((n) => (isObj(n) ? omit(n, "evidence", "refs") : n)) };
  }
  // `areas` (the 14-day habit summary) repeats `habits` (28 days, what the note uses), and each habit's
  // "consistency" gate in `unlocks` says nothing the note reports; both stay for the dashboard and the vault.
  if ("areas" in coach) delete out.areas;
  // The session after today's is for the dashboard's evening view; the coach plans from `plan`.
  if ("planAfterToday" in coach) delete out.planAfterToday;
  // The call's pending database writes are for the recorder, not the coach.
  if (isObj(coach.calls)) out.calls = omit(coach.calls, "writes");
  for (const k of BRIEF_OWNED) delete out[k];
  if (isObj(coach.tonight)) out.tonight = { lateTest: coach.tonight.lateTest ?? null };
  if (Array.isArray(coach.unlocks)) out.unlocks = coach.unlocks.filter((g) => !(isObj(g) && typeof g.key === "string" && g.key.startsWith("area:")));
  if ("history" in coach) {
    const dayOne = isObj(coach.weight) && typeof coach.weight.dayOne === "string" ? coach.weight.dayOne : null;
    out.history = historySinceDayOne(coach.history, dayOne);
  }
  if (Array.isArray(coach.recent_notes)) {
    out.recent_notes = coach.recent_notes.map((n, i) => {
      return i < INPUT_FULL_NOTES || !isObj(n) ? n : omit(n, "note_md", "summary");
    });
  }
  return out as C;
}

/**
 * Every non-integer in the analysis input to 6 significant digits (158.50018849644425 → 158.5,
 * 4883.502933554031 → 4883.5): the coach copies numbers, and float noise reads as false precision and
 * costs tokens. Integers, dates and strings are untouched; pure, returns a copy.
 */
export function roundFloats<T>(x: T): T {
  if (typeof x === "number") return (Number.isFinite(x) && !Number.isInteger(x) ? Number(x.toPrecision(6)) : x) as T;
  if (Array.isArray(x)) return x.map((v) => roundFloats(v)) as T;
  // Plain objects only: a Date, Map or anything with its own toJSON serializes as it did.
  if (isObj(x) && [Object.prototype, null].includes(Object.getPrototypeOf(x))) return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, roundFloats(v)])) as T;
  return x;
}
