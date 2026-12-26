/**
 * When each waiting feature can switch on, at the earliest (ADR-067). A date only where the data can decide it:
 * night- and day-counted gates fill at most one a day, session-counted pattern gates at most one a lift day on the
 * split (ADR-083: the coach called "short nights cost you" on a date it worked out itself), the 4-week lift change
 * needs 28 days since day one, and the weight verdict has its own rule (`weightGateArrives`). Anything else
 * (resolved commitments, goals) gets none.
 */
import { addDays } from "../time";
import { weekday } from "./detectors/util";
import type { Gate } from "./types";
import { weightGateArrives, type WeightTrend } from "./weight";

/** Gates whose `have` grows by at most one a day. */
const ONE_A_DAY = new Set(["sleep_context", "readiness", "strength_trends", "pattern:bedtime_sleep", "pattern:caffeine_sleep", "pattern:caffeine_bedtime"]);
/** Pattern gates counted in sessions: at most one a scheduled lift day. */
const ONE_A_SESSION = new Set(["pattern:sleep_performance", "pattern:bedtime_performance", "pattern:kcal_performance", "pattern:rhr_performance"]);
/** Gates that need a 4-week change, so at least 28 days since day one. */
const FOUR_WEEKS = new Set(["bulk_quality", "program_progress"]);

/** The morning after the `left`-th scheduled lift day after `through` (weekday → day type), or null without a split. */
export function afterSessions(through: string, left: number, schedule: Map<number, string> | undefined): string | null {
  if (!schedule?.size || left <= 0) return null;
  for (let k = 1, seen = 0; k <= 120; k++) {
    const day = addDays(through, k);
    if (schedule.has(weekday(day)) && ++seen === left) return addDays(day, 1);
  }
  return null;
}

export function withArrivals(gates: Gate[], o: { through: string; dayOne: string; weight: WeightTrend; schedule?: Map<number, string> }): Gate[] {
  return gates.map((g) => {
    if (g.ready) return g;
    let arrives: string | null = null;
    if (ONE_A_DAY.has(g.key)) arrives = addDays(o.through, g.need - g.have + 1);
    else if (ONE_A_SESSION.has(g.key)) arrives = afterSessions(o.through, g.need - g.have, o.schedule);
    else if (g.key === "weight_trend") arrives = weightGateArrives(o.weight, o.through);
    else if (FOUR_WEEKS.has(g.key)) {
      const d = addDays(o.dayOne, 28);
      arrives = d > o.through ? d : null;
    }
    return arrives ? { ...g, arrives } : g;
  });
}
