/**
 * What a sign-in link brought back, from the URL the email link lands on (/auth/callback).
 * Three shapes (ADR-025):
 * - `#access_token=…&refresh_token=…`: the implicit link the login page sends now. Works in any
 *   browser or device: no code verifier is needed, so opening the email in another app is fine.
 * - `?code=…`: an older PKCE link. Only works in the browser that asked for it (its verifier cookie).
 * - `?token_hash=…&type=…`: a token-hash link (if the email template is changed to one).
 * Errors come back as `error_description` in either the hash or the query.
 */
export type CallbackParams =
  | { kind: "tokens"; accessToken: string; refreshToken: string }
  | { kind: "code"; code: string }
  | { kind: "token_hash"; tokenHash: string; type: string }
  | { kind: "error"; message: string };

export function parseCallback(search: string, hash: string): CallbackParams {
  const q = new URLSearchParams(search.replace(/^\?/, ""));
  const h = new URLSearchParams(hash.replace(/^#/, ""));
  const err = h.get("error_description") ?? q.get("error_description") ?? h.get("error") ?? q.get("error");
  if (err) return { kind: "error", message: err.replace(/\+/g, " ") };
  const access = h.get("access_token"), refresh = h.get("refresh_token");
  if (access && refresh) return { kind: "tokens", accessToken: access, refreshToken: refresh };
  const code = q.get("code");
  if (code) return { kind: "code", code };
  const tokenHash = q.get("token_hash"), type = q.get("type");
  if (tokenHash && type) return { kind: "token_hash", tokenHash, type };
  return { kind: "error", message: "This sign-in link is incomplete. Send a new one." };
}

/** Friendlier text for the errors people actually hit. */
export function signInError(message: string): string {
  if (/code verifier/i.test(message)) return "That link was opened in a different browser than the one that asked for it. Send a new link (new links work in any browser), or type the code from the email.";
  if (/expired|invalid/i.test(message)) return "That link or code has expired or was already used. Send a new one.";
  if (/rate limit/i.test(message)) return "Too many emails in a short time (Supabase's limit). Wait a few minutes, or use the code from the last email.";
  return message;
}
