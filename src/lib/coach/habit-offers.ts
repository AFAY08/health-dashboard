/**
 * Habit tests offered in Today's check-in when none is running (refine brief Part 4, ADR-055). Pure.
 * Each offer comes from the owner's own numbers (never a guess), the current call's area first, at most 2.
 * One tap starts a 14-day test; "Not now" hides that offer for 7 days (`coach_habit_offers`). Never offered
 * while a habit test runs, or past the cap of running habits. Health only: never money, business or goals.
 */
import { T } from "./detectors/config";
import type { Improves } from "./habit-test";
import type { Area } from "./types";

export type OfferKey = "bedtime" | "sleep" | "protein";
export interface HabitOffer {
  key: OfferKey; name: string; improves: Improves;
  /** The automatic tick (Log → Habits) when the app can see it; null = ticked by hand. */
  auto: "sleep" | "protein" | null;
  /** The numbers behind it, one line. */
  why: string;
}

const CALL_AREA: Record<string, OfferKey> = { bedtime_min: "bedtime", sleep_total_hr: "sleep", protein: "protein" };

export function habitOffers(x: {
  today: string;
  areas: Pick<Area, "name" | "active" | "auto" | "verdict">[];
  /** Tests still running (unsettled). */
  running: number;
  snoozed: { key: string; until: string }[];
  callMetric: string | null; callKey: string | null;
  sleep: { avg14: number | null; target: number | null; nights14: number; bedtimeTarget: string | null; bedNights14: number; afterTarget14: number | null };
  protein: { target: number | null; days: { day: string; value: number }[] };
  /** Targets up for review in the same check-in (Lower / Drop / Keep): their offer waits, so the two never ask opposite things. */
  reviewing?: string[];
  /** How many to return (the check-in shows 2; Start validates against all of them). */
  max?: number;
}): HabitOffer[] {
  const active = x.areas.filter((a) => a.active).length;
  if (x.running > 0 || active >= T.habitTest.maxActive) return [];
  const hidden = new Set(x.snoozed.filter((s) => s.until > x.today).map((s) => s.key));
  const names = new Set(x.areas.map((a) => a.name.toLowerCase()));
  const autos = new Set(x.areas.filter((a) => a.active).map((a) => a.auto).filter(Boolean));
  const out: HabitOffer[] = [];
  const s = x.sleep;
  const bt = s.bedtimeTarget ? s.bedtimeTarget.slice(0, 5) : null;
  if (bt && s.afterTarget14 !== null && s.bedNights14 >= 7 && s.afterTarget14 * 2 >= s.bedNights14) {
    out.push({ key: "bedtime", name: `In bed by ${bt}`, improves: "bedtime", auto: null, why: `${s.afterTarget14} of the last ${s.bedNights14} nights started after ${bt}` });
  }
  if (s.target && s.avg14 !== null && s.nights14 >= 7 && s.avg14 < s.target - 0.25) {
    out.push({ key: "sleep", name: `Sleep ${s.target} h`, improves: "sleep", auto: "sleep", why: `${Math.round(s.avg14 * 10) / 10} h a night over the last ${s.nights14} nights vs your ${s.target} h target` });
  }
  const p = x.protein;
  if (p.target) {
    const recent = p.days.slice(-14);
    const hit = recent.filter((d) => d.value >= p.target!).length;
    if (recent.length >= 7 && hit / recent.length < 0.7) {
      out.push({ key: "protein", name: `Protein ${p.target} g`, improves: "gym", auto: "protein", why: `Hit on ${hit} of the last ${recent.length} logged days` });
    }
  }
  // The current call's area first; a run-the-plan or lift call puts protein (it feeds the gym) first.
  const first = x.callMetric ? CALL_AREA[x.callMetric] ?? (x.callMetric.startsWith("e1rm:") ? "protein" : null) : x.callKey === "run_plan" ? "protein" : null;
  return out.filter((o) => !hidden.has(o.key) && !(x.reviewing ?? []).includes(o.key) && !names.has(o.name.toLowerCase()) && !(o.auto && autos.has(o.auto)))
    .sort((a, b) => Number(b.key === first) - Number(a.key === first)).slice(0, x.max ?? 2);
}
