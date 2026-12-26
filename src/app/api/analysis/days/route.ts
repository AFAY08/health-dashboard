import { rejectUnlessAnalysisToken } from "@/lib/analysis/auth";
import { adminClient } from "@/lib/supabase/admin";
import { addDays, isDay } from "@/lib/time";

/** Most days one request returns (keeps a drill-down small; a month is 31). */
export const MAX_DAYS = 92;

/**
 * GET /api/analysis/days?from=YYYY-MM-DD&to=YYYY-MM-DD (ADR-020): the day-by-day rows behind a
 * `coach.history` week or month, every working set included, so the morning run can drill into a
 * period that looks interesting. Same cleaning as the rollups (coach_days in SQL).
 */
export async function GET(request: Request) {
  const denied = rejectUnlessAnalysisToken(request);
  if (denied) return denied;
  const q = new URL(request.url).searchParams;
  const from = q.get("from"), to = q.get("to");
  if (!isDay(from) || !isDay(to)) return Response.json({ error: "from and to must be YYYY-MM-DD" }, { status: 400 });
  if (to < from) return Response.json({ error: "from must be on or before to" }, { status: 400 });
  if (addDays(from, MAX_DAYS - 1) < to) return Response.json({ error: `at most ${MAX_DAYS} days per request` }, { status: 400 });
  const { data, error } = await adminClient().rpc("coach_days", { p_from: from, p_to: to });
  if (error) return Response.json({ error: error.message }, { status: 500 });
  return Response.json({ from, to, days: data ?? [] }, { headers: { "cache-control": "no-store" } });
}
