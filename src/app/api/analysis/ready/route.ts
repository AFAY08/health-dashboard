import { rejectUnlessAnalysisToken } from "@/lib/analysis/auth";
import { loadReadinessFresh } from "@/lib/analysis/ready";
import { runIngest } from "@/lib/ingest/run";
import { adminClient } from "@/lib/supabase/admin";

export const maxDuration = 60;

/**
 * GET /api/analysis/ready: the morning analysis task asks this first and stops unless `ready`.
 * { through_date, ready, reason, health_file, already_coached, ingested_now?, ingest_error? }.
 * When yesterday's file isn't in yet this ingests first, so the answer never waits for the 15-minute
 * ingest tick (ADR-030). See src/lib/analysis/ready.ts.
 */
export async function GET(request: Request) {
  const denied = rejectUnlessAnalysisToken(request);
  if (denied) return denied;
  try {
    const body = await loadReadinessFresh(adminClient(), () => runIngest("ready"));
    return Response.json(body, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
