import { PHILOSOPHY } from "@/lib/philosophy";
import { rejectUnlessAnalysisToken } from "@/lib/analysis/auth";

/**
 * GET /api/analysis/v7: Training Philosophy v7 as markdown (analysis/philosophy-v7.md, the text the input route pins
 * with ensure_philosophy). The coach's input carries only its version (ADR-094: 35 KB the coach fetches when it needs
 * the rule, not every morning). `x-philosophy-version` is the version the submit must send.
 */
export async function GET(request: Request) {
  const denied = rejectUnlessAnalysisToken(request);
  if (denied) return denied;
  return new Response(PHILOSOPHY.text, {
    headers: { "content-type": "text/markdown; charset=utf-8", "cache-control": "no-store", "x-philosophy-version": PHILOSOPHY.version },
  });
}
