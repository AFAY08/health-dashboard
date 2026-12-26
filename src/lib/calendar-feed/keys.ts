import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { adminClient } from "../supabase/admin";

/** Calendar feed keys (ADR-061): "cal_" + 32 random bytes (base64url), in the feed's URL. Only the SHA-256 hash is stored. */
export const CAL_PREFIX = "cal_";
export const newCalendarKey = () => CAL_PREFIX + randomBytes(32).toString("base64url");
export const hashCalendarKey = (key: string) => createHash("sha256").update(key).digest("hex");
export const looksLikeCalendarKey = (s: string) => /^cal_[A-Za-z0-9_-]{43}$/.test(s);

/** True when `key` is a live (unrevoked) calendar key. Records last use. */
export async function isCalendarKey(key: string): Promise<boolean> {
  if (!looksLikeCalendarKey(key)) return false;
  const db = adminClient();
  const { data, error } = await db.from("calendar_keys").select("id").eq("key_hash", hashCalendarKey(key)).is("revoked_at", null).maybeSingle();
  if (error) { console.error("calendar key", error.message); return false; }
  if (!data) return false;
  await db.from("calendar_keys").update({ last_used_at: new Date().toISOString() }).eq("id", data.id);
  return true;
}
