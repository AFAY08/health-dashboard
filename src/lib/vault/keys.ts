import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { adminClient } from "../supabase/admin";

/** Vault sync keys: "cvk_" + 32 random bytes (base64url). Only the SHA-256 hash is stored. */
export const KEY_PREFIX = "cvk_";
export const newVaultKey = () => KEY_PREFIX + randomBytes(32).toString("base64url");
export const hashVaultKey = (key: string) => createHash("sha256").update(key).digest("hex");
export const looksLikeVaultKey = (s: string) => /^cvk_[A-Za-z0-9_-]{43}$/.test(s);

/** True when the request carries a live (unrevoked) vault key. Records last use. */
export async function hasVaultKey(request: Request): Promise<boolean> {
  const header = request.headers.get("authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!looksLikeVaultKey(given)) return false;
  const db = adminClient();
  const { data } = await db.from("vault_keys").select("id").eq("key_hash", hashVaultKey(given)).is("revoked_at", null).maybeSingle();
  if (!data) return false;
  await db.from("vault_keys").update({ last_used_at: new Date().toISOString() }).eq("id", data.id);
  return true;
}
