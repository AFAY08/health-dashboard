import { requireOwner } from "@/lib/supabase/server";
import { vaultBundle, zipResponse } from "@/lib/vault/bundle";

export const maxDuration = 60;

/** GET /download/vault: the whole Obsidian vault as a .zip, for the signed-in owner. */
export async function GET() {
  const { owner, supabase } = await requireOwner();
  if (!owner) return new Response("not allowed", { status: 403 });
  return zipResponse(await vaultBundle(supabase));
}
