/**
 * Calendar days and clock times in the owner's timezone.
 * Days are "YYYY-MM-DD" strings everywhere in the app; never Date objects.
 */
export const TZ = "America/New_York";

const dayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });

/** Today's date in the owner's timezone. */
export function localToday(now: Date = new Date()): string {
  return dayFmt.format(now);
}

/** Hour (0-23) right now in the owner's timezone. */
export function localHour(now: Date = new Date()): number {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", hour12: false }).format(now)) % 24;
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Every day from `from` to `to`, inclusive. */
export function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

/** The owner's calendar day (YYYY-MM-DD) of a timestamp: never `iso.slice(0, 10)`, which is the UTC day. */
export function localDayOf(iso: string): string {
  return dayFmt.format(new Date(iso));
}

export const isDay = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

/** Minutes after local midnight for a timestamp. */
export function localMinutes(iso: string): number {
  const [h, m] = new Date(iso)
    .toLocaleTimeString("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit" })
    .split(":").map(Number);
  return (h % 24) * 60 + m;
}

/** A clock time as minutes after noon in New York (23:30 → 690, 00:30 → 750): bedtimes compare across midnight. */
export const minutesAfterNoon = (iso: string) => ((localMinutes(iso) - 720) % 1440 + 1440) % 1440;

/** "HH:MM" (24 h) right now in the owner's timezone. */
export function localHm(now: Date = new Date()): string {
  const [h, m] = now.toLocaleTimeString("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit" }).split(":").map(Number);
  return `${String(h % 24).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** Weekday of a YYYY-MM-DD day ("Fri"). */
export const weekdayOf = (day: string) => WEEKDAYS[new Date(`${day}T12:00:00Z`).getUTCDay()];
/** "Fri Dec 11" for a YYYY-MM-DD day. */
export const dayLabel = (day: string) => `${weekdayOf(day)} ${MONTHS[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(8, 10))}`;
/**
 * 14 days around `today` with their weekdays (the owner, 2026-12-10: the coach wrote "Thu Dec 11" for a Friday).
 * The coach copies dates from here, never works a weekday out itself.
 */
export function calendar14(today: string): { day: string; label: string; rel: string }[] {
  return eachDay(addDays(today, -7), addDays(today, 6)).map((d) => {
    const n = Math.round((Date.parse(d) - Date.parse(today)) / 864e5);
    return { day: d, label: dayLabel(d), rel: n === 0 ? "today" : n === -1 ? "yesterday" : n === 1 ? "tomorrow" : n < 0 ? `${-n} days ago` : `in ${n} days` };
  });
}
