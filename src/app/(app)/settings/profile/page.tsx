import { Banner, Card, Empty } from "@/components/ui";
import { failedReads } from "@/lib/queries/read";
import { SectionPage } from "@/components/section-page";
import { requireOwner } from "@/lib/supabase/server";
import { signOut, updateProfile } from "@/app/(app)/actions";
import { SubmitButton } from "@/components/submit-button";
import { PushToggle } from "@/components/push-toggle";
import { CalendarKeyForm } from "@/components/calendar-key-form";
import { fmtDateTime } from "@/lib/format";
import { headers } from "next/headers";
import { revokeCalendarKey, setGym } from "./actions";
import { gymLabel, parseGymState } from "@/lib/gym-units";

export default async function ProfilePage({ searchParams }: PageProps<"/settings/profile">) {
  const sp = await searchParams;
  const { supabase, email } = await requireOwner();
  const [read, calRead, pushRead, gymRead] = await Promise.all([supabase.from("profile").select("key, label, value").order("sort"),
    supabase.from("calendar_keys").select("id, label, created_at, last_used_at, revoked_at").order("created_at", { ascending: false }),
    supabase.from("push_subscriptions").select("endpoint"),
    supabase.rpc("gym_state")]);
  // The gym toggle (ADR-096). A failed read hides the switch rather than guess which gym is on.
  const gymFailed = failedReads("settings gym", { gym: gymRead }).length > 0;
  const gym = parseGymState(gymRead.data);
  const converted = gym ? Object.entries(gym.lifts).filter(([, l]) => l.differs && l.ratio !== null) : [];
  const pushFailed = failedReads("settings push subscriptions", { push: pushRead }).length > 0;
  const savedPush = (pushRead.data ?? []).map((r) => r.endpoint as string);
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "your-app.vercel.app";
  const calKeys = calRead.data ?? [];
  const calFailed = failedReads("settings calendar keys", { calendar: calRead }).length > 0;
  const profile = read.data;
  const unreadable = failedReads("settings profile", { profile: read }).length > 0;
  return (
    <SectionPage path="/settings/profile" subtitle="Context the morning analysis reads every day. Keep it current.">
      {unreadable ? <Banner>Couldn&apos;t load your profile. Reload the page to try again.</Banner> : null}
      <Card id="gym" title="Gym" subtitle="Where you train now. Weights, Try numbers and charts show this gym's numbers; it stays until you switch back.">
        {gymFailed || !gym ? <p className="text-sm text-[var(--bad)]">Couldn&apos;t read which gym is on. Reload to try again.</p> : (
          <form action={setGym} className="flex flex-wrap items-center gap-3 text-sm">
            <div className="inline-flex rounded-xl border border-line p-1" role="group" aria-label="Gym">
              {(["college", "home"] as const).map((g) => (
                <SubmitButton key={g} name="gym" value={g} aria-pressed={gym.gym === g}
                  className={`btn !border-0 !px-4 ${gym.gym === g ? "btn-primary" : "btn-ghost"}`}>{gymLabel(g)}</SubmitButton>
              ))}
            </div>
            {sp.gym ? <span className="text-[var(--good)]">Switched to the {gym.gym} gym.</span> : null}
            {typeof sp.gymError === "string" ? <span className="text-[var(--bad)]" role="alert">{sp.gymError}</span> : null}
          </form>
        )}
        {converted.length ? (
          <p className="mt-3 text-xs text-ink-2">Home numbers as a share of college&apos;s (by e1RM): {converted.map(([ex, l]) => `${ex} ${Math.round((l.ratio as number) * 100)}%${l.provisional ? " (until a 2nd home session)" : ""}`).join(" · ")}</p>
        ) : null}
      </Card>
      <Card title="About you" subtitle={email ? `Signed in as ${email}` : undefined}>
        <form action={updateProfile} className="grid gap-4 text-sm md:grid-cols-2">
          {(profile ?? []).map((p) => (
            <label key={p.key} className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-ink-2">{p.label}</span>
              <input name={`profile:${p.key}`} defaultValue={p.value} className="input" />
            </label>
          ))}
          <div className="flex items-center gap-3 md:col-span-2">
            <SubmitButton className="btn btn-primary">Save</SubmitButton>
            {sp.saved ? <span className="text-[var(--good)]">Saved.</span> : null}
          </div>
        </form>
      </Card>
      <Card title="Bedtime notification" subtitle="Off by default. At most one a night, at wind-down (45 min before bedtime), only while a bedtime commitment or test runs.">
        {pushFailed ? <p className="mb-2 text-sm text-[var(--bad)]">Couldn&apos;t read the saved subscriptions, so this may show Off when it is on. Reload to try again.</p> : null}
        <PushToggle publicKey={process.env.VAPID_PUBLIC_KEY ?? process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? null} saved={savedPush} />
      </Card>
      <Card title="Calendar feed" subtitle="Planned sessions and your bedtime in your phone's calendar. Nothing else: no numbers, no money.">
        <CalendarKeyForm host={host} />
        {calFailed ? <p className="mt-3 text-sm text-[var(--bad)]">Couldn&apos;t load your feed URLs. Reload to try again.</p>
          : calKeys.length ? (
          <ul className="mt-4 flex flex-col divide-y divide-[var(--border)] text-sm">
            {calKeys.map((k) => (
              <li key={k.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <div>
                  <p className="font-medium">{k.label} {k.revoked_at ? <span className="chip chip-nodata ml-1">Revoked</span> : <span className="chip chip-complete ml-1">Active</span>}</p>
                  <p className="text-xs text-ink-2">Made {fmtDateTime(k.created_at)} · {k.last_used_at ? `last read ${fmtDateTime(k.last_used_at)}` : "not read by a calendar yet"}</p>
                </div>
                {!k.revoked_at ? <form action={revokeCalendarKey}><input type="hidden" name="id" value={k.id} /><SubmitButton className="btn btn-ghost">Revoke</SubmitButton></form> : null}
              </li>
            ))}
          </ul>
        ) : <div className="mt-4"><Empty>No feed yet. Make one above.</Empty></div>}
      </Card>
      <Card title="Account" subtitle="Signing out ends this browser's session; the coach and the nightly sync keep running.">
        <form action={signOut}><SubmitButton className="btn">Sign out</SubmitButton></form>
      </Card>
    </SectionPage>
  );
}
