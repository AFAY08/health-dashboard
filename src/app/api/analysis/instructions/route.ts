import { loadInstructions } from "@/lib/analysis/instructions";
import { rejectUnlessAnalysisToken } from "@/lib/analysis/auth";

/**
 * GET /api/analysis/instructions: the coach's full run instructions as markdown (analysis/INSTRUCTIONS.md).
 * The scheduled task's stored prompt is a short stub (hard rules + Step 0) so firings that answer
 * "Not yet" stay cheap; once Step 0 says go, the task fetches this. Edits to the file are live on deploy,
 * no scheduled-task update needed. `x-instructions-version` is a short hash of the text.
 */
export async function GET(request: Request) {
  const denied = rejectUnlessAnalysisToken(request);
  if (denied) return denied;
  try {
    const { text, version } = loadInstructions();
    return new Response(text, {
      headers: { "content-type": "text/markdown; charset=utf-8", "cache-control": "no-store", "x-instructions-version": version },
    });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
