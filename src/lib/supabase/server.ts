import "server-only";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { cache } from "react";

/** Per-request client acting as the signed-in user (RLS applies). */
export async function userClient() {
  const cookieStore = await cookies();
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll: () => cookieStore.getAll(),
        setAll: (toSet) => {
          try {
            toSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
          } catch {
            // called from a Server Component; proxy.ts refreshes the session instead
          }
        },
      },
    },
  );
}

/**
 * Who is signing in, and are they the owner (public.is_owner()).
 * Cached per request: the layout and the page share one auth check instead of two.
 * Pages render only inside the (app) layout, which shows a "not the owner" card unless owner is true;
 * RLS denies every read to anyone else anyway.
 */
export const requireOwner = cache(async () => {
  const supabase = await userClient();
  // Verified token claims (no Auth-server round trip with asymmetric signing keys); is_owner()
  // in the database stays the real check, and RLS still applies to every read.
  const { data: auth } = await supabase.auth.getClaims();
  const claims = auth?.claims;
  if (!claims?.sub) return { supabase, owner: false as const, email: null };
  const { data } = await supabase.rpc("is_owner");
  return { supabase, owner: data === true, email: typeof claims.email === "string" ? claims.email : null };
});

/** For server actions: the owner's client, or throw. Every mutation starts with this. */
export async function ownerDb() {
  const o = await requireOwner();
  if (!o.owner) throw new Error("Not authorized");
  return o.supabase;
}
