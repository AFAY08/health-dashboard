import { rejectUnlessAnalysisToken } from "@/lib/analysis/auth";
import { adminClient } from "@/lib/supabase/admin";
import { hasVaultKey } from "@/lib/vault/keys";
import { VAULT_ROOTS, vaultBundle, zipResponse } from "@/lib/vault/bundle";

export const maxDuration = 60;

/**
 * GET /api/analysis/vault -> { roots, root, generated_at, files: { "Coach/…md" | "Project/…md": markdown } }
 * GET /api/analysis/vault?format=zip -> the same files as a .zip
 * Auth: the analysis token, or a read-only vault key (Settings > Obsidian). Writers
 * (scripts/coach/sync-vault.mjs, coach-sync.ps1) only touch the folders in `roots`.
 */
export async function GET(request: Request) {
  if (!(await hasVaultKey(request))) {
    const denied = rejectUnlessAnalysisToken(request);
    if (denied) return denied;
  }
  try {
    const files = await vaultBundle(adminClient());
    if (new URL(request.url).searchParams.get("format") === "zip") return zipResponse(files);
    return Response.json({ roots: VAULT_ROOTS, root: VAULT_ROOTS[0], generated_at: new Date().toISOString(), files }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
