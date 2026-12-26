"use server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { type CallbackParams, signInError } from "@/lib/auth/callback";
import { userClient } from "@/lib/supabase/server";

/** Turns what the sign-in link brought back into a session cookie. Returns an error message, or null. */
export async function finishSignIn(p: CallbackParams): Promise<string | null> {
  if (p.kind === "error") return signInError(p.message);
  const supabase = await userClient();
  const { error } = p.kind === "tokens"
    ? await supabase.auth.setSession({ access_token: p.accessToken, refresh_token: p.refreshToken })
    : p.kind === "code"
      ? await supabase.auth.exchangeCodeForSession(p.code)
      : await supabase.auth.verifyOtp({ token_hash: p.tokenHash, type: p.type as EmailOtpType });
  return error ? signInError(error.message) : null;
}
