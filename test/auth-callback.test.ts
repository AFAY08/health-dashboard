/** Sign-in links (ADR-025): every shape the email link can land with, and the error texts. */
import { describe, expect, it } from "vitest";
import { parseCallback, signInError } from "@/lib/auth/callback";

describe("parseCallback", () => {
  it("implicit link: tokens in the fragment (works in any browser)", () => {
    expect(parseCallback("", "#access_token=a.b.c&expires_in=3600&refresh_token=r1&token_type=bearer&type=magiclink"))
      .toEqual({ kind: "tokens", accessToken: "a.b.c", refreshToken: "r1" });
  });
  it("older PKCE link and token-hash link", () => {
    expect(parseCallback("?code=abc", "")).toEqual({ kind: "code", code: "abc" });
    expect(parseCallback("?token_hash=th&type=email", "")).toEqual({ kind: "token_hash", tokenHash: "th", type: "email" });
  });
  it("errors from Supabase, in the fragment or the query", () => {
    expect(parseCallback("", "#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired"))
      .toEqual({ kind: "error", message: "Email link is invalid or has expired" });
    expect(parseCallback("?error_description=boom", "")).toEqual({ kind: "error", message: "boom" });
    expect(parseCallback("", "").kind).toBe("error");
  });
});

describe("signInError", () => {
  it("explains the errors people actually hit", () => {
    expect(signInError("PKCE code verifier not found in storage. This can happen if...")).toMatch(/different browser/);
    expect(signInError("Email link is invalid or has expired")).toMatch(/expired/);
    expect(signInError("email rate limit exceeded")).toMatch(/Too many emails/);
    expect(signInError("something else")).toBe("something else");
  });
});
