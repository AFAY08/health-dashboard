// Fake signed-in owner session for the mock Supabase. Synthetic; never a real token.
const b64url = (s) => Buffer.from(s).toString("base64url");
const jwt = `${b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }))}.${b64url(JSON.stringify({ sub: "00000000-0000-4000-8000-0000000000aa", email: "owner@example.com", role: "authenticated", exp: 4102444800 }))}.sig`;
const session = { access_token: jwt, refresh_token: "r", token_type: "bearer", expires_in: 3600, expires_at: 4102444800,
  user: { id: "00000000-0000-4000-8000-0000000000aa", email: "owner@example.com", aud: "authenticated", role: "authenticated" } };
export const authCookie = { name: "sb-localhost-auth-token", value: "base64-" + b64url(JSON.stringify(session)), domain: "localhost", path: "/" };
