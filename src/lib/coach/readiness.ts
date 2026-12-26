/**
 * Recovery context for the next session from the latest recorded night and resting HR.
 * Nights may run one day past `through`: the night woken into today is complete once today's morning file is in.
 */
import { mean, stdev } from "../stats";
import { addDays } from "../time";
import { gate, type DayValue, type Gate, type Night } from "./types";

export const READINESS_NIGHTS = 14;
export const READINESS_RHR_DAYS = 14;

export interface Readiness {
  gate: Gate;
  level: "normal" | "low" | null;
  reasons: string[];
  latestNight: { day: string; hours: number } | null;
  sleepZ: number | null; rhrZ: number | null; rhrLatest: number | null;
  /** The baselines include data from before day one: say "low confidence". */
  lowConfidence: boolean;
}

const z = (x: number, xs: number[]) => { const m = mean(xs), s = stdev(xs); return m === null || !s ? null : Math.round(((x - m) / s) * 100) / 100; };

export function readiness(nights: Night[], rhr: DayValue[], through: string, sleepTarget: number | null, dayOne?: string): Readiness {
  const ns = nights.filter((n) => n.day <= addDays(through, 1)).sort((a, b) => (a.day < b.day ? -1 : 1));
  const rs = rhr.filter((r) => r.day <= through).sort((a, b) => (a.day < b.day ? -1 : 1));
  const have = Math.min(ns.length, rs.length);
  const g = gate("readiness", "Recovery check (sleep + resting HR)", have, Math.max(READINESS_NIGHTS, READINESS_RHR_DAYS), "nights with sleep and resting HR");
  const latest = ns.at(-1);
  const latestNight = latest ? { day: latest.day, hours: Number(latest.total_sleep_hr) } : null;
  if (!g.ready || !latest) return { gate: g, level: null, reasons: [], latestNight, sleepZ: null, rhrZ: null, rhrLatest: rs.at(-1)?.value ?? null, lowConfidence: false };

  const reasons: string[] = [];
  // Stale data isn't "latest": a night from last week, or two readings that aren't on consecutive recent
  // days, say nothing about this morning.
  const freshNight = latest.day >= addDays(through, -1);
  const sleepZ = freshNight ? z(Number(latest.total_sleep_hr), ns.slice(-29, -1).map((n) => Number(n.total_sleep_hr))) : null;
  if (sleepZ !== null && sleepZ <= -1) reasons.push(`Latest night (${latest.day}) ${Number(latest.total_sleep_hr).toFixed(1)} h is well under your usual (z ${sleepZ}).`);
  if (freshNight && sleepTarget && Number(latest.total_sleep_hr) < sleepTarget - 1) reasons.push(`Latest night is more than 1 h under your ${sleepTarget} h target.`);
  const base = rs.slice(-30, -2).map((r) => Number(r.value));
  const last2 = rs.slice(-2).map((r) => Number(r.value));
  const zs = last2.map((v) => z(v, base));
  const rhrZ = zs.at(-1) ?? null;
  const recentPair = rs.length >= 2 && rs.at(-1)!.day >= addDays(through, -1) && rs.at(-2)!.day === addDays(rs.at(-1)!.day, -1);
  if (recentPair && zs.length === 2 && zs.every((v) => v !== null && v >= 1)) reasons.push(`Resting HR above your usual two days running (latest ${last2[1]} bpm, z ${rhrZ}).`);
  // Baselines may reach back before day one (vitals, ADR-014): then the verdict is low confidence.
  const lowConfidence = !!dayOne && (ns.slice(-29).some((n) => n.day < dayOne) || rs.slice(-30).some((r) => r.day < dayOne));
  return { gate: g, level: reasons.length ? "low" : "normal", reasons, latestNight, sleepZ, rhrZ, rhrLatest: last2.at(-1) ?? null, lowConfidence };
}
