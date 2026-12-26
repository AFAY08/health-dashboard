/**
 * The one opt-in notification (refine 2, Part 2; the owner reopened "No reminders" for this only): a Web Push
 * at wind-down (bedtime target − 45 min), at most one a night, only while a bedtime commitment or a bedtime /
 * sleep habit test is running. Sent by the existing Vercel schedule (a second entry on the same function).
 * `pushDue` is pure; `sendBedtimePush` reads with the admin client and never throws.
 */
import "server-only";
import webpush from "web-push";
import type { Db } from "./db";
import { addDays, localMinutes, localToday } from "./time";
import { bedtimeTarget, commitmentBedtime, WIND_DOWN_MIN } from "./tonight";
import type { Commitment } from "./coach/types";
import { buildCoach } from "./coach";
import { loadCoachRaw } from "./coach/load";

/**
 * What tonight is for (ADR-087): the wind-down push says why this night matters, from the same coach build the
 * Tonight card reads. `counts`: the late-night test's "Tonight counts: Anterior tomorrow. …" line (only on an
 * evening before a lift day while its on-time side still needs sessions, ADR-085); else `tomorrow`, the day type
 * on the split tomorrow; `score`: the running bedtime commitment's nights so far, only while it can still be kept
 * (a lost one is not rubbed in at bedtime). Each piece is left out when it isn't known; none = the plain text.
 */
export interface TonightLines { counts: string | null; tomorrow: string | null; score: string | null }
/** About what an iPhone shows of a notification's body before it cuts it off: the closing line goes first. */
export const PUSH_BODY_MAX = 178;
export function windDownBody(time: string, t?: TonightLines | null): string {
  const why = t?.counts ?? (t?.tomorrow ? `${t.tomorrow} tomorrow.` : null);
  const body = [`In bed by ${time}.`, why, t?.score ?? null].filter(Boolean).join(" ");
  const tail = "Screens off, lights low.";
  return body.length + 1 + tail.length <= PUSH_BODY_MAX ? `${body} ${tail}` : body;
}

/**
 * The lines for the evening's push, from the coach build through yesterday (as the dashboard's). Called only when a
 * push is due (once a night). Never throws: a failed build is logged and the push goes out with the plain text.
 */
export async function tonightLines(db: Db, evening: string, open: Commitment[]): Promise<TonightLines | null> {
  try {
    const c = buildCoach(await loadCoachRaw(db, addDays(evening, -1)));
    const tomorrow = addDays(evening, 1);
    const plan = [c.plan, c.planAfterToday].find((p) => p?.dueDate === tomorrow && p.day_name);
    const bed = open.filter((x) => x.status === "open" && x.check_on > evening && commitmentBedtime(x)).sort((a, b) => (a.check_on < b.check_on ? -1 : 1))[0];
    const e = bed ? c.adherence.evidence[bed.id] : undefined;
    const score = e && e.kind === "bedtime" && e.status === null && e.counted > 0
      ? `${e.hit} of ${e.counted} nights on time so far (needs ${e.need} of ${e.days}).` : null;
    return { counts: c.tonight.lateTest?.evenings[evening] ?? null, tomorrow: plan?.day_name ?? null, score };
  } catch (e) {
    console.error("push: tonight lines", e instanceof Error ? e.message : String(e));
    return null;
  }
}

/** The evening a moment belongs to: before 04:00 counts as the previous evening. */
export function eveningOf(now: Date): string {
  const today = localToday(now);
  return localMinutes(now.toISOString()) < 4 * 60 ? addDays(today, -1) : today;
}

/** Minutes after the evening's noon, so 21:45 = 585 and 00:15 = 735 (comparable across midnight). */
const afterNoon = (m: number) => ((m - 720) % 1440 + 1440) % 1440;

/**
 * Is a push due now? Inside [wind-down, wind-down + window) on the evening's clock, nothing sent this evening,
 * and something bedtime-related running. Returns the message or null. The window is two schedule ticks (30 min):
 * the schedule fires every 15 min but not on the quarter (live: :12, :27, :42), so a 15-min window could fall
 * between two fires and skip the night; `last_sent_on` keeps it to one a night.
 */
export const PUSH_WINDOW_MIN = 30;
export function pushDue(a: { now: Date; goalBedtime: string | null; open: Commitment[]; testRunning: boolean; lastSentOn: string | null; windowMin?: number; lines?: TonightLines | null }): { title: string; body: string } | null {
  const evening = eveningOf(a.now);
  if (a.lastSentOn === evening) return null;
  const running = a.open.some((c) => c.status === "open" && c.check_on > evening && commitmentBedtime(c)) || a.testRunning;
  if (!running) return null;
  const target = bedtimeTarget(a.goalBedtime, a.open, addDays(evening, 1));
  if (!target) return null;
  const wind = afterNoon(target.min - WIND_DOWN_MIN), now = afterNoon(localMinutes(a.now.toISOString()));
  if (now < wind || now >= wind + (a.windowMin ?? PUSH_WINDOW_MIN)) return null;
  return { title: "Wind down", body: windDownBody(target.time, a.lines) };
}

export interface PushRow { id: string; endpoint: string; p256dh: string; auth: string; last_sent_on: string | null }

/** Called by the schedule every 15 minutes in the evening. Logs and returns what it did; never throws. */
export async function sendBedtimePush(db: Db, now: Date = new Date()): Promise<string> {
  try {
    const pub = process.env.VAPID_PUBLIC_KEY ?? process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY, priv = process.env.VAPID_PRIVATE_KEY;
    if (!pub || !priv) return "push: no VAPID keys";
    const [subs, goals, commits, tests] = await Promise.all([
      db.from("push_subscriptions").select("id, endpoint, p256dh, auth, last_sent_on"),
      db.from("coach_goals").select("bedtime_target").maybeSingle(),
      db.from("coach_commitments").select("id, created_on, domain, text, target, check_on, status, status_source, outcome, area_id, lifter_reason").eq("status", "open"),
      db.from("life_areas").select("id").eq("active", true).in("improves", ["bedtime", "sleep"]).is("verdict", null),
    ]);
    const err = [subs, goals, commits, tests].find((r) => r.error)?.error;
    if (err) return `push: read failed: ${err.message}`;
    const rows = (subs.data ?? []) as PushRow[];
    if (!rows.length) return "push: no subscription";
    const evening = eveningOf(now);
    webpush.setVapidDetails(process.env.VAPID_SUBJECT ?? "https://your-app.vercel.app", pub, priv);
    const out: string[] = [];
    const open = (commits.data ?? []) as Commitment[];
    const args = { now, goalBedtime: (goals.data?.bedtime_target as string | null) ?? null, open, testRunning: (tests.data ?? []).length > 0 };
    // What tonight is for (ADR-087): built once, and only when a push is due (the schedule fires every 15 min).
    let lines: TonightLines | null | undefined;
    for (const r of rows) {
      if (!pushDue({ ...args, lastSentOn: r.last_sent_on })) { out.push("not due"); continue; }
      if (lines === undefined) lines = await tonightLines(db, evening, open);
      const msg = pushDue({ ...args, lastSentOn: r.last_sent_on, lines })!;
      // Mark first: a retry or an overlapping run can never send twice in one evening.
      const mark = await db.from("push_subscriptions").update({ last_sent_on: evening }).eq("id", r.id).or(`last_sent_on.is.null,last_sent_on.neq.${evening}`).select("id");
      if (mark.error || !mark.data?.length) { out.push("already sent"); continue; }
      try {
        await webpush.sendNotification({ endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } }, JSON.stringify({ ...msg, url: "/" }), { TTL: 1800 });
        out.push("sent");
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        // Gone: the phone unsubscribed or the app was removed. Drop it so it isn't retried every night.
        if (code === 404 || code === 410) { await db.from("push_subscriptions").delete().eq("id", r.id); out.push("gone, removed"); }
        else out.push(`failed ${code ?? ""}`.trim());
      }
    }
    return `push: ${out.join(", ")}`;
  } catch (e) {
    return `push: ${e instanceof Error ? e.message : String(e)}`;
  }
}

/** What a push service answered, in words the owner can act on. */
export function pushAnswer(status: number | undefined, body?: string): string {
  const text = (body ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
  const what = status === 404 || status === 410 ? "this subscription is gone (turn it off and on again)"
    : status === 401 || status === 403 ? "the server's keys don't match this subscription (turn it off and on again)"
    : status === 413 ? "the message was too large" : status === 429 ? "too many pushes, try again later" : "it refused";
  return `The push service answered ${status ?? "nothing"}: ${what}${text ? ` (${text})` : ""}.`;
}

/** A test push to one subscription, right now (Settings → Profile). Reports what the push service answered. */
export async function sendTestPush(r: { endpoint: string; p256dh: string; auth: string }): Promise<{ ok: boolean; status?: number; error?: string }> {
  const pub = process.env.VAPID_PUBLIC_KEY ?? process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY, priv = process.env.VAPID_PRIVATE_KEY;
  if (!pub || !priv) return { ok: false, error: "Notifications aren't set up on the server yet (no VAPID keys)." };
  try {
    webpush.setVapidDetails(process.env.VAPID_SUBJECT ?? "https://your-app.vercel.app", pub, priv);
    const res = await webpush.sendNotification({ endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } },
      JSON.stringify({ title: "Test", body: "This is how the bedtime reminder looks.", url: "/" }), { TTL: 300 });
    return { ok: true, status: res.statusCode };
  } catch (e) {
    const err = e as { statusCode?: number; body?: string; message?: string };
    console.error("test push", err.statusCode ?? "", err.body ?? err.message ?? String(e));
    return { ok: false, status: err.statusCode, error: err.statusCode ? pushAnswer(err.statusCode, err.body) : `Couldn't reach the push service: ${err.message ?? String(e)}` };
  }
}
