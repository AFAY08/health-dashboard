"use server";
import { bedtimeTargetMin } from "@/lib/sleep";
import { revalidate } from "@/lib/cache";
import { redirect } from "next/navigation";
import { check } from "@/lib/db";
import { optNum, optStr, str } from "@/lib/forms";
import { ownerDb } from "@/lib/supabase/server";
import { isDay } from "@/lib/time";

const UUID = /^[0-9a-f-]{36}$/i;
const GOALS = ["lean_bulk", "cut", "recomp", "maintain", "strength"];
const coachPages = () => { revalidate("/", "layout"); };

export async function updateGoals(f: FormData) {
  const db = await ownerDb();
  const goal = str(f, "goal");
  if (!GOALS.includes(goal)) redirect("/settings?error=Pick%20a%20goal");
  const nums = { weekly_gain_lb: optNum(f, "weekly_gain_lb"), weekly_rate_pct: optNum(f, "weekly_rate_pct"), sleep_target_hr: optNum(f, "sleep_target_hr"), steps_target: optNum(f, "steps_target") };
  if (Object.values(nums).some((v) => v !== null && Number.isNaN(v))) redirect("/settings?error=Numbers%20only%20in%20the%20number%20fields");
  const diet = { kcal_target: optNum(f, "kcal_target"), protein_target_g: optNum(f, "protein_target_g"), carbs_target_g: optNum(f, "carbs_target_g"),
    fat_target_g: optNum(f, "fat_target_g"), water_min_oz: optNum(f, "water_min_oz"), water_max_oz: optNum(f, "water_max_oz") };
  if (Object.values(diet).some((v) => v !== null && (Number.isNaN(v) || v < 0))) redirect("/settings?error=Diet%20plan%3A%20positive%20numbers%20only");
  if (diet.water_min_oz !== null && diet.water_max_oz !== null && diet.water_min_oz > diet.water_max_oz) redirect("/settings?error=Water%3A%20the%20low%20end%20must%20be%20at%20most%20the%20high%20end");
  const bedtime = str(f, "bedtime_target");
  if (bedtime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(bedtime)) redirect("/settings?error=Bedtime%20must%20look%20like%2023:00");
  // 12:00 typed for midnight is noon: a bedtime has to be between 7 PM and 3:59 AM.
  if (bedtime && bedtimeTargetMin(bedtime) === null) redirect(`/settings?error=${encodeURIComponent("Bedtime must be between 7 PM and 4 AM (midnight is 00:00, not 12:00)")}`);
  const { error } = await db.from("coach_goals").update({
    goal, focus: str(f, "focus").slice(0, 200), ...nums,
    ...Object.fromEntries(Object.entries(diet).map(([k, v]) => [k, v === null ? null : Math.round(v)])),
    steps_target: nums.steps_target === null ? null : Math.round(nums.steps_target),
    bedtime_target: bedtime || null, updated_at: new Date().toISOString(),
  }).eq("id", 1);
  if (error) redirect(`/settings?error=${encodeURIComponent(error.message)}`);
  coachPages();
  redirect("/settings?saved=1");
}

export async function saveLiftGoal(f: FormData) {
  const db = await ownerDb();
  const exercise = str(f, "exercise"), weight = optNum(f, "target_weight"), reps = optNum(f, "target_reps") ?? 1;
  const by = str(f, "by_date");
  if (!exercise || weight === null || !(weight > 0) || !(reps >= 1 && reps <= 30) || (by && !isDay(by))) {
    redirect("/settings?error=Lift%20goal%20needs%20an%20exercise%2C%20a%20weight%20and%201-30%20reps");
  }
  const { error } = await db.from("lift_goals").upsert({ exercise, target_weight: weight, target_reps: Math.round(reps), by_date: by || null, note: optStr(f, "note"), updated_at: new Date().toISOString() });
  check(error);
  coachPages();
  redirect("/settings?saved=1");
}

export async function deleteLiftGoal(f: FormData) {
  const db = await ownerDb();
  const { error } = await db.from("lift_goals").delete().eq("exercise", str(f, "exercise"));
  check(error);
  coachPages();
}

// ---------------------------------------------------------------- data quality
const FLAG_KINDS = ["different_gym", "different_equipment", "estimated_load", "form_change", "partial_log", "device_error", "bad_reading", "typo", "other"];

/**
 * Lifter flags data. `target` encodes what: "session:<id>", "exercise:<id>:<name>", "metric:<day>:<metric>",
 * "sleep:<day>" or "day:<day>". `back` is the page to return to.
 */
export async function flagData(f: FormData) {
  const db = await ownerDb();
  const target = str(f, "target"), kind = str(f, "kind"), effect = str(f, "effect") === "exclude" ? "exclude" : "not_comparable";
  const back = str(f, "back").startsWith("/") ? str(f, "back") : "/";
  if (!FLAG_KINDS.includes(kind)) redirect(`${back}?error=Pick%20a%20reason`);
  const [scope, a, ...rest] = target.split(":");
  const b = rest.join(":");
  const row: Record<string, unknown> = { scope, kind, effect, note: str(f, "note").slice(0, 500), source: "lifter" };
  if (scope === "session" && UUID.test(a)) row.session_id = a;
  else if (scope === "exercise" && UUID.test(a) && b) Object.assign(row, { session_id: a, exercise: b });
  else if (scope === "metric" && isDay(a) && b) Object.assign(row, { day: a, metric: b });
  else if ((scope === "sleep" || scope === "day") && isDay(a)) row.day = a;
  else redirect(`${back}?error=Pick%20what%20to%20flag`);
  const { error } = await db.from("data_flags").insert(row);
  if (error) redirect(`${back}?error=${encodeURIComponent(error.message)}`);
  coachPages();
  redirect(`${back}?flagged=1`);
}

export async function clearFlag(f: FormData) {
  const db = await ownerDb();
  const id = str(f, "id");
  if (!UUID.test(id)) throw new Error("bad flag");
  const { error } = await db.from("data_flags").update({ cleared_at: new Date().toISOString(), cleared_by: "lifter", clear_note: "cleared by lifter" }).eq("id", id);
  check(error);
  coachPages();
}
