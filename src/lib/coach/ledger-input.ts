/**
 * The ledger's and the monthly review's inputs from the coach's raw data and the built coach (ADR-064):
 * shared by Data → Progress and the Obsidian export, so both say the same thing. No extra reads but the
 * waist count, passed in. Health only.
 */
import { buildLedger, monthlyReview } from "../ledger";
import { parseSchedule } from "./detectors/util";
import type { buildCoach } from "./index";
import type { CoachRaw } from "./types";
import { tryTrack } from "./try-track";

export function ledgerViews(raw: CoachRaw, coach: ReturnType<typeof buildCoach>, waistReadings: number) {
  const dayTypes = [...new Set(raw.program.map((p) => p.day_name))];
  const schedule = parseSchedule(raw.schedule, dayTypes);
  const sessionDays = [...new Set(raw.sessionNotes.map((s) => s.day))];
  const tries = tryTrack(raw.tryOutputs ?? [], raw.sets, raw.gym ?? null).lifts.flatMap((l) => l.attempts.map((a) => ({ day: a.day, met: a.met, of: a.of })));
  const ledger = buildLedger({
    through: raw.through, calls: raw.calls ?? [], changes: coach.detectors.evaluations,
    commitments: coach.adherence.all, effective: coach.adherence.effective, tests: coach.habitTests ?? [], picks: coach.picks,
    nights: raw.nights, tries, sessionDays, plannedPerWeek: schedule.size || null, waistReadings,
  });
  const monthly = monthlyReview({
    through: raw.through, dayOne: coach.dayOne, nights: raw.nights, rhr: raw.rhr, steps: raw.steps,
    protein: raw.metrics?.protein ?? [], proteinTarget: raw.goals.diet?.protein_g ?? null,
    sessionDays, lifts: coach.lifts, calls: raw.calls ?? [], tests: coach.habitTests ?? [],
  });
  return { ledger, monthly };
}
