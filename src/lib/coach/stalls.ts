/**
 * Context for each v7 stall card: things outside the program that commonly sit behind a stall
 * on a bulk. The stall verdict and its Part 5 step come from SQL; this only adds evidence.
 */
import type { StallCard } from "../types";
import type { SleepContext } from "./context";
import type { Readiness } from "./readiness";
import type { WeightTrend } from "./weight";
import type { NoteRow } from "./types";

export interface StallContext { exercise: string; day_name: string; step: string; stopped_at: number; factors: string[] }

export function stallContext(cards: StallCard[], weight: WeightTrend, sleep: SleepContext, ready: Readiness, timeOff: NoteRow[]): StallContext[] {
  return cards.map((c) => {
    const f: string[] = [];
    if (weight.verdict === "below" && weight.ratePerWeek !== null) {
      f.push(`Bodyweight ${weight.ratePerWeek.toFixed(2)} lb/week since day one (95% ${weight.rateLow} to ${weight.rateHigh}), below the ${weight.goalPerWeek} goal: on a bulk, a flat scale often sits behind a stall. Check the diet app's recent adjustments and how closely you hit them.`);
    }
    if (sleep.gate.ready && sleep.target && sleep.avg14 !== null && sleep.avg14 < sleep.target - 0.5) {
      f.push(`Sleep averaged ${sleep.avg14.toFixed(1)} h over 14 nights vs the ${sleep.target} h target.`);
    }
    if (ready.level === "low") f.push(...ready.reasons);
    if (timeOff.length) f.push(`Time-off notes in the window: ${timeOff.map((n) => `${n.day} ${n.category}`).join(", ")}.`);
    return { exercise: c.exercise, day_name: c.day_name, step: c.step, stopped_at: c.stopped_at, factors: f };
  });
}
