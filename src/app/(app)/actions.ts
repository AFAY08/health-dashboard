"use server";
/**
 * Server actions for the core dashboard. Pattern for every mutation:
 *   const db = await ownerDb();   // throws unless the signed-in user is the owner
 *   validate input -> write -> check(error) -> revalidate(...) [-> redirect(...)]
 * User-fixable input errors redirect back with ?error=...; anything else throws.
 */
import { revalidate } from "@/lib/cache";
import { redirect } from "next/navigation";
import { check } from "@/lib/db";
import { describeResult, runIngest } from "@/lib/ingest/run";
import { ownerDb, requireOwner } from "@/lib/supabase/server";
import { isDay } from "@/lib/time";
const PROFILE_PREFIX = "profile:";
const now = () => new Date().toISOString();

export async function syncNow() {
  await ownerDb();
  const r = await runIngest("manual");
  revalidate("/", "layout");
  redirect(`/settings/system?synced=${encodeURIComponent(describeResult(r))}`);
}

/** status: "auto" removes the override; "complete" | "incomplete" sets it. */
export async function setOverride(formData: FormData) {
  const db = await ownerDb();
  const day = String(formData.get("day"));
  const status = String(formData.get("status"));
  if (!isDay(day)) throw new Error("bad day");
  if (status === "auto") {
    await db.from("day_overrides").delete().eq("day", day);
  } else if (status === "complete" || status === "incomplete") {
    const { error } = await db.from("day_overrides").upsert({ day, status, updated_at: now() });
    check(error);
  }
  revalidate("/", "layout");
}

export async function signOut() {
  const o = await requireOwner();
  await o.supabase.auth.signOut();
  redirect("/login");
}

/** Fields are named "profile:<key>"; only existing keys are updated. */
export async function updateProfile(formData: FormData) {
  const db = await ownerDb();
  const updates = [...formData.entries()]
    .filter(([k]) => k.startsWith(PROFILE_PREFIX))
    .map(([k, v]) => ({ key: k.slice(PROFILE_PREFIX.length), value: String(v).trim().slice(0, 500) }));
  for (const u of updates) {
    const { error } = await db.from("profile").update({ value: u.value, updated_at: now() }).eq("key", u.key);
    check(error);
  }
  revalidate("/settings/profile");
  redirect("/settings/profile?saved=1");
}
