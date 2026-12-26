"use server";
/**
 * The one opt-in notification (ADR-058): store or remove this phone's Web Push subscription, and send a test.
 * Owner only (ownerDb + RLS). The schedule sends the real one (lib/push.ts).
 */
import { revalidate } from "@/lib/cache";
import { check } from "@/lib/db";
import { sendTestPush } from "@/lib/push";
import { ownerDb } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import { hashCalendarKey, newCalendarKey } from "@/lib/calendar-feed/keys";

export interface PushSub { endpoint: string; keys: { p256dh: string; auth: string } }
const valid = (s: PushSub) =>
  typeof s?.endpoint === "string" && s.endpoint.startsWith("https://") && s.endpoint.length < 2000 &&
  typeof s.keys?.p256dh === "string" && typeof s.keys?.auth === "string" && s.keys.p256dh.length < 200 && s.keys.auth.length < 100;

/**
 * Stores this phone's subscription. Never a PostgREST upsert: an upsert writes every column on conflict, endpoint
 * included, and the owner may only update (p256dh, auth), so it failed with "permission denied" and nothing was
 * ever stored (Mistakes to Avoid row 26). Insert; if the endpoint is already there, refresh its keys.
 * Returns the real error instead of throwing, so the toggle can show it.
 */
export async function savePushSubscription(sub: PushSub): Promise<{ ok: boolean; error?: string }> {
  if (!valid(sub)) return { ok: false, error: "That subscription isn't valid. Try again." };
  try {
    const db = await ownerDb();
    const ins = await db.from("push_subscriptions").insert({ endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth });
    if (ins.error && ins.error.code !== "23505") return { ok: false, error: `Couldn't save it: ${ins.error.message}` };
    if (ins.error) {
      const up = await db.from("push_subscriptions").update({ p256dh: sub.keys.p256dh, auth: sub.keys.auth }).eq("endpoint", sub.endpoint).select("id");
      if (up.error) return { ok: false, error: `Couldn't save it: ${up.error.message}` };
      if (!up.data?.length) return { ok: false, error: "Couldn't save it: the row wasn't updated." };
    }
    const back = await db.from("push_subscriptions").select("id").eq("endpoint", sub.endpoint).maybeSingle();
    if (back.error || !back.data) return { ok: false, error: `Couldn't confirm it was saved${back.error ? `: ${back.error.message}` : ""}.` };
    revalidate("/settings/profile");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: `Couldn't save it: ${e instanceof Error ? e.message : String(e)}` };
  }
}

export async function deletePushSubscription(endpoint: string): Promise<{ ok: boolean; error?: string }> {
  if (typeof endpoint !== "string" || !endpoint) return { ok: false, error: "No subscription on this phone." };
  try {
    const db = await ownerDb();
    const { error } = await db.from("push_subscriptions").delete().eq("endpoint", endpoint);
    if (error) return { ok: false, error: `Couldn't remove it: ${error.message}` };
    revalidate("/settings/profile");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: `Couldn't remove it: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** Sends "Test: this is how the bedtime reminder looks" to this phone now and reports what the push service answered. Never counts as tonight's push. */
export async function testPushSubscription(endpoint: string): Promise<{ ok: boolean; status?: number; error?: string }> {
  try {
    const db = await ownerDb();
    const { data, error } = await db.from("push_subscriptions").select("endpoint, p256dh, auth").eq("endpoint", endpoint).maybeSingle();
    if (error) return { ok: false, error: `Couldn't read the subscription: ${error.message}` };
    if (!data) return { ok: false, error: "This phone isn't saved on the server. Turn it on again." };
    return await sendTestPush(data);
  } catch (e) {
    return { ok: false, error: `Couldn't send: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** The calendar feed (ADR-061): a new private URL, shown once (only its hash is stored). */
export interface CalendarKeyState { key?: string; error?: string }
export async function createCalendarKey(_prev: CalendarKeyState, f: FormData): Promise<CalendarKeyState> {
  const db = await ownerDb();
  const label = (String(f.get("label") ?? "").trim() || "iPhone").slice(0, 60);
  const key = newCalendarKey();
  const { error } = await db.from("calendar_keys").insert({ key_hash: hashCalendarKey(key), label });
  if (error) return { error: error.message };
  revalidate("/settings/profile");
  return { key };
}

/** Revokes a calendar feed URL: the calendar stops updating (its copy stays until the owner removes the subscription). */
export async function revokeCalendarKey(f: FormData) {
  const db = await ownerDb();
  const id = String(f.get("id") ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error("bad key id");
  check((await db.from("calendar_keys").update({ revoked_at: new Date().toISOString() }).eq("id", id)).error);
  revalidate("/settings/profile");
}

/**
 * The gym toggle (ADR-096): every weight, Try number and chart shows this gym's numbers, and a workout started
 * is saved at it (one started today and not submitted follows the switch). It stays until switched back.
 */
export async function setGym(f: FormData) {
  const gym = f.get("gym");
  const db = await ownerDb();
  const { error } = await db.rpc("gym_set", { p_gym: typeof gym === "string" ? gym : "" });
  if (error) console.error("settings: gym", error.message);
  revalidate("/", "layout");
  redirect(error ? `/settings/profile?gymError=${encodeURIComponent(error.message)}#gym` : "/settings/profile?gym=1#gym");
}
