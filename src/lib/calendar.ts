/**
 * The calendar feed (refine 2, Part 5, ADR-061): a subscribe-only .ics with the planned sessions (all-day, the
 * day type's name) and the bedtime target each night (15 minutes at the target, the one target Tonight uses).
 * Nothing else: no loads, no numbers from the data, nothing from Finance, Business or Goals. Pure.
 */
import type { Commitment } from "./coach/types";
import { bedtimeTarget } from "./tonight";
import { addDays } from "./time";

export const FEED_DAYS_BACK = 7;
export const FEED_DAYS_AHEAD = 42;
const TZ = "America/New_York";

/** RFC 5545 text escaping. */
export const icsText = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
const ymd = (d: string) => d.replaceAll("-", "");
const hm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}${String(min % 60).padStart(2, "0")}00`;

const bytes = (s: string) => new TextEncoder().encode(s).length;
/** Lines longer than 75 octets fold onto continuation lines (RFC 5545 3.1). */
function fold(line: string): string {
  const out: string[] = [];
  let rest = line;
  while (bytes(rest) > 75) {
    let n = 75;
    while (bytes(rest.slice(0, n)) > 75) n--;
    out.push(rest.slice(0, n));
    rest = " " + rest.slice(n);
  }
  out.push(rest);
  return out.join("\r\n");
}

/** US Eastern time with today's DST rules, so calendars place the bedtime correctly. */
const VTIMEZONE = [
  "BEGIN:VTIMEZONE", `TZID:${TZ}`,
  "BEGIN:DAYLIGHT", "TZOFFSETFROM:-0500", "TZOFFSETTO:-0400", "TZNAME:EDT", "DTSTART:19700308T020000", "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU", "END:DAYLIGHT",
  "BEGIN:STANDARD", "TZOFFSETFROM:-0400", "TZOFFSETTO:-0500", "TZNAME:EST", "DTSTART:19701101T020000", "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU", "END:STANDARD",
  "END:VTIMEZONE",
];

export interface FeedEvent { uid: string; summary: string; day: string; startMin?: number; durationMin?: number }

/** The feed's events: each scheduled day's session, and each evening's bedtime (a running bedtime commitment's time, else the goal). */
export function feedEvents(x: { today: string; schedule: Map<number, string>; goalBedtime: string | null; open: Commitment[] }): FeedEvent[] {
  const out: FeedEvent[] = [];
  for (let d = addDays(x.today, -FEED_DAYS_BACK); d <= addDays(x.today, FEED_DAYS_AHEAD); d = addDays(d, 1)) {
    const session = x.schedule.get(new Date(`${d}T12:00:00Z`).getUTCDay());
    if (session) out.push({ uid: `session-${d}`, summary: `Lift: ${session}`, day: d });
    if (d < x.today) continue;
    const t = bedtimeTarget(x.goalBedtime, x.open, d);
    // A target past midnight (min >= 1440) is that evening's night: it lands on the next calendar day.
    if (t) out.push({ uid: `bed-${d}`, summary: "In bed", day: t.min >= 1440 ? addDays(d, 1) : d, startMin: t.min % 1440, durationMin: 15 });
  }
  return out;
}

export function icsFeed(events: FeedEvent[], stamp: Date = new Date()): string {
  const dtstamp = stamp.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//new-app//Your week//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    "X-WR-CALNAME:Training", `X-WR-TIMEZONE:${TZ}`, "REFRESH-INTERVAL;VALUE=DURATION:PT6H", "X-PUBLISHED-TTL:PT6H", ...VTIMEZONE];
  for (const e of events) {
    lines.push("BEGIN:VEVENT", `UID:${e.uid}@new-app`, `DTSTAMP:${dtstamp}`, `SUMMARY:${icsText(e.summary)}`, "TRANSP:TRANSPARENT");
    if (e.startMin === undefined) lines.push(`DTSTART;VALUE=DATE:${ymd(e.day)}`, `DTEND;VALUE=DATE:${ymd(addDays(e.day, 1))}`);
    else lines.push(`DTSTART;TZID=${TZ}:${ymd(e.day)}T${hm(e.startMin)}`, `DURATION:PT${e.durationMin ?? 15}M`);
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}
