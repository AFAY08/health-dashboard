/**
 * Strength vs bodyweight (coach.bulk): whether strength is keeping up with the bodyweight being added.
 * Facts only. The diet app owns calories (invariant 8). The maintenance estimate and the kcal gap that
 * lived here were removed (the owner, 2026-12-10, ADR-045): a surplus number is not honest before the
 * weight trend has a real verdict.
 */
import type { LiftSummary } from "./lifts";
import { gate, type Gate } from "./types";
import type { WeightTrend } from "./weight";

export const BULK_MIN_LIFTS = 3;

export interface BulkQuality {
  gate: Gate;
  /** The trend's change over the same span as the lifts' changes (rate x median span, at most 4 weeks), in lb and in % of the current trend weight. */
  weightChangeLb: number | null; weightChangePct: number | null;
  /** Each lift's e1RM change over ~4 weeks, in %, and the days it spans (fewer than 28 while history is short). */
  lifts: { exercise: string; e1rmChangePct: number; days: number }[];
  medianLiftPct: number | null;
  liftsUp: number; liftsFlat: number; liftsDown: number;
  /** Only while gaining (trend >= +0.1 lb/week): strength_keeping_up | weight_ahead_of_strength | strength_falling. */
  read: "strength_keeping_up" | "weight_ahead_of_strength" | "strength_falling" | null;
}

const median = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const r1 = (x: number) => Math.round(x * 10) / 10;

export function bulkQuality(lifts: LiftSummary[], weight: WeightTrend): BulkQuality {
  const rows = lifts.flatMap((l) => {
    const now = l.lastComparable?.e1rm;
    if (l.change4w === null || !now) return [];
    const before = now - l.change4w;
    const days = l.change4wFrom && l.lastComparable ? Math.round((Date.parse(l.lastComparable.day) - Date.parse(l.change4wFrom)) / 864e5) : 28;
    return before > 0 ? [{ exercise: l.exercise, e1rmChangePct: r1((l.change4w / before) * 100), days }] : [];
  });
  const g = gate("bulk_quality", "Strength vs bodyweight", rows.length, BULK_MIN_LIFTS, "lifts with a 4-week change");
  const med = median(rows.map((r) => r.e1rmChangePct));
  const out: BulkQuality = { gate: g, weightChangeLb: null, weightChangePct: null, lifts: rows, medianLiftPct: med === null ? null : r1(med),
    liftsUp: rows.filter((r) => r.e1rmChangePct > 1).length, liftsFlat: rows.filter((r) => Math.abs(r.e1rmChangePct) <= 1).length, liftsDown: rows.filter((r) => r.e1rmChangePct < -1).length, read: null };
  if (!g.ready || !weight.gate.ready || weight.ratePerWeek === null || !weight.latest) return out;   // before the weight gate: no read
  // Same span as the lifts' changes: with 12 days of lift history, 4 weeks of weight gain would make
  // strength look behind when it isn't.
  const weeks = Math.min(4, (median(rows.map((r) => r.days)) ?? 28) / 7);
  out.weightChangeLb = r1(weight.ratePerWeek * weeks);
  out.weightChangePct = r1((weight.ratePerWeek * weeks / weight.latest.trend) * 100);
  if (weight.ratePerWeek >= 0.1 && med !== null) {
    out.read = med >= Math.max(1, out.weightChangePct) ? "strength_keeping_up" : med > -1 ? "weight_ahead_of_strength" : "strength_falling";
  }
  return out;
}
