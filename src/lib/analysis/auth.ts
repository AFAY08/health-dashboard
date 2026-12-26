import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";

/**
 * The analysis scheduled task authenticates with `Authorization: Bearer <ANALYSIS_API_TOKEN>`.
 * Returns an error Response when the request is not allowed, otherwise null.
 */
export function rejectUnlessAnalysisToken(request: Request): Response | null {
  const expected = process.env.ANALYSIS_API_TOKEN;
  if (!expected || expected.length < 24) {
    return Response.json({ error: "ANALYSIS_API_TOKEN is not configured" }, { status: 503 });
  }
  const header = request.headers.get("authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  // Compare fixed-length digests so neither length nor content leaks through timing.
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  if (!given || !timingSafeEqual(a, b)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  return null;
}
