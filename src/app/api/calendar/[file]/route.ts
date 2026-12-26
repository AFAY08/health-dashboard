import { feedEvents, icsFeed } from "@/lib/calendar";
import { isCalendarKey } from "@/lib/calendar-feed/keys";
import { parseSchedule } from "@/lib/coach/detectors/util";
import type { Commitment } from "@/lib/coach/types";
import { adminClient } from "@/lib/supabase/admin";
import { localToday } from "@/lib/time";

export const dynamic = "force-dynamic";

/**
 * GET /api/calendar/<key>.ics: the private, subscribe-only calendar feed (ADR-061). The key in the URL is the only
 * credential (calendar apps can't send headers); a revoked or unknown key is a 404. Planned sessions and the
 * bedtime target only: no numbers, nothing from Finance, Business or Goals.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ file: string }> }) {
  const { file } = await ctx.params;
  const key = file.endsWith(".ics") ? file.slice(0, -4) : file;
  if (!(await isCalendarKey(key))) return new Response("Not found", { status: 404 });
  const db = adminClient();
  const [schedule, program, goals, open] = await Promise.all([
    db.from("profile").select("value").eq("key", "schedule").maybeSingle(),
    db.rpc("v7_program_as_of", { p_as_of: null }),
    db.from("coach_goals").select("bedtime_target").maybeSingle(),
    db.from("coach_commitments").select("id, created_on, domain, text, target, check_on, status").eq("status", "open"),
  ]);
  const failed = [schedule, program, goals, open].find((r) => r.error);
  // A calendar keeps its last copy on an error: better than replacing it with an empty week.
  if (failed) { console.error("calendar feed", failed.error?.message); return new Response("Try again later", { status: 503 }); }
  const dayTypes = [...new Set(((program.data ?? []) as { day_name: string }[]).map((p) => p.day_name))];
  const body = icsFeed(feedEvents({
    today: localToday(),
    schedule: parseSchedule((schedule.data?.value as string | undefined) ?? null, dayTypes),
    goalBedtime: (goals.data?.bedtime_target as string | null | undefined) ?? null,
    open: (open.data ?? []) as Commitment[],
  }));
  return new Response(body, { headers: { "content-type": "text/calendar; charset=utf-8", "cache-control": "private, no-store", "content-disposition": 'inline; filename="training.ics"' } });
}
