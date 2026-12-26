/** Sleep calculations. Pure, so they are unit-tested. */
import { localMinutes } from "./time";

/**
 * Bedtime as minutes after the previous midnight, where after-midnight bedtimes count as late:
 * 11:30 PM -> 1410, 12:30 AM -> 1470 (not 30). Anything before noon is treated as after midnight.
 */
export function bedtimeMinutes(sleepStartIso: string): number {
  const m = localMinutes(sleepStartIso);
  return m < 12 * 60 ? m + 24 * 60 : m;
}

/**
 * A bedtime target ("HH:MM[:SS]") on the same scale as bedtimeMinutes, or null when it can't be a
 * bedtime: 04:00-18:59 is almost always a typo (12:00 typed for midnight is noon). 00:00 -> 1440.
 */
export function bedtimeTargetMin(t: string | null | undefined): number | null {
  if (!t) return null;
  const [h, m] = t.split(":").map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m) || (h >= 4 && h < 19)) return null;
  return (h < 12 ? h + 24 : h) * 60 + m;
}

