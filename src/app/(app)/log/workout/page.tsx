import Link from "next/link";
import { ChevronLeft, ChevronRight, SlidersHorizontal } from "lucide-react";
import { Banner, Card, Empty, Notice, PageHeader } from "@/components/ui";
import { ConfirmSubmit, WorkoutLogger } from "@/components/workout-logger";
import { fmtDay } from "@/lib/format";
import { loadSessionSummary, loadWorkoutHome, loadWorkoutSession } from "@/lib/queries/workout";
import { SessionSummaryCard } from "@/components/session-summary";
import { requireOwner } from "@/lib/supabase/server";
import { localHm, localToday } from "@/lib/time";
import type { WorkoutSession } from "@/lib/types";
import { dayTypes, sessionMinutes } from "@/lib/workout";
import { gymLabel } from "@/lib/gym-units";
import { deleteWorkout, startWorkout, updateWorkout } from "./actions";
import { SubmitButton } from "@/components/submit-button";

const hm = (t: string | null) => (t ? t.slice(0, 5) : "");

/**
 * Log > Workout: start a session from the current program, log each set as it's done, finish.
 * Opens straight into the open session; `?session=<id>` opens any dashboard session to edit it.
 */
export default async function WorkoutPage({ searchParams }: PageProps<"/log/workout">) {
  const sp = await searchParams;
  const { supabase } = await requireOwner();
  const home = await loadWorkoutHome(supabase);
  // Only today's open session opens by itself: one left open on an earlier day (Submit never tapped)
  // must never collect today's sets. Starting today's workout finishes it (ADR-027).
  const openToday = home.open && home.open.day === localToday() ? home.open.session_id : undefined;
  const wanted = typeof sp.session === "string" ? sp.session : sp.list ? undefined : openToday;
  const data = wanted ? await loadWorkoutSession(supabase, wanted) : null;
  // After Submit: what the session gave back (ADR-047). Only on the "finished" redirect.
  const summary = sp.finished && data?.session.finished_at
    ? await loadSessionSummary(supabase, data.session, data.exercises.map((e) => e.name), data.tries) : null;
  const error = typeof sp.error === "string" ? sp.error : null;

  const header = (subtitle: string) => (
    <PageHeader eyebrow="Gym" title="Workout" subtitle={subtitle} />
  );

  if (data && data.session.source === "dashboard") {
    const s = data.session;
    const finished = !!s.finished_at;
    return (
      <main className="mx-auto flex w-full max-w-3xl flex-col gap-4">
        {/* Gym view: a one-line header so the sets start near the top of the phone screen. */}
        <header className="flex flex-wrap items-center gap-3">
          <Link href="/log/workout?list=1" className="icon-btn shrink-0 border border-line" aria-label="All workouts"><ChevronLeft className="h-5 w-5" aria-hidden /></Link>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-[22px] font-bold leading-tight tracking-tight md:text-[28px]">{s.day_name}</h1>
            <p className="truncate text-sm text-ink-2">{fmtDay(s.day)} · {gymLabel(data.sessionGym)}{finished ? " · submitted" : ""}</p>
          </div>
        {error ? <Banner>{error}</Banner> : null}
        {sp.saved ? <Notice>Session saved.</Notice> : null}
        {s.session_id !== home.open?.session_id && home.open
          ? <Banner href={`/log/workout?session=${home.open.session_id}`}>Open session: {home.open.day_name} {fmtDay(home.open.day)}. Tap to go back to it.</Banner>
          : null}

        {/* Session details: an icon in the header; opened, it takes its own full-width row with the form. */}
        <details className="group shrink-0 open:basis-full">
          <summary className="icon-btn shrink-0 cursor-pointer list-none border border-line group-open:bg-[var(--muted-bg)] [&::-webkit-details-marker]:hidden" title="Session: date and gym">
            <SlidersHorizontal className="h-5 w-5" aria-hidden /><span className="sr-only">Session: date and gym</span>
          </summary>
          <div className="card mt-3 !p-4">
          <form action={updateWorkout} className="mt-3 flex flex-wrap items-end gap-3 text-sm">
            <input type="hidden" name="session_id" value={s.session_id} />
            <label className="flex flex-col gap-1">Date
              <input type="date" name="day" defaultValue={s.day} max={localToday()} className="input text-base" required />
            </label>
            {/* Start, duration and note aren't asked any more (ADR-098); what a session has is kept as it is. */}
            <input type="hidden" name="start_time" value={hm(s.start_time)} />
            <input type="hidden" name="duration_min" value={sessionMinutes(s.duration_min) ?? ""} />
            <input type="hidden" name="session_note" value={s.session_note ?? ""} />
            <label className="flex flex-col gap-1">Gym
              <select name="gym" defaultValue={data.sessionGym} className="input text-base">
                <option value="college">College</option>
                <option value="home">Home</option>
              </select>
            </label>
            <SubmitButton className="btn">Save</SubmitButton>
          </form>
          <form action={deleteWorkout} className="mt-4 border-t border-line pt-3">
            <input type="hidden" name="session_id" value={s.session_id} />
            <ConfirmSubmit className="btn text-[var(--bad)]" confirm="Delete this whole session and its sets?">Delete session</ConfirmSubmit>
          </form>
          </div>
        </details>
        </header>
        {/* Submit gives back: PRs, Try met, each lift up / same / down, increases earned. */}
        {sp.finished ? <SessionSummaryCard s={summary} dayHref={`/day/${s.day}`} dayLabel={fmtDay(s.day)} /> : null}

        <WorkoutLogger sessionGym={data.sessionGym} firstHere={data.firstHere} sessionId={s.session_id} exercises={data.exercises} logged={data.logged}
          last={Object.fromEntries(data.last)} tries={Object.fromEntries(data.tries)} noTry={Object.fromEntries(data.noTry)} programOrder={data.programOrder} muscles={data.muscles} finished={finished}
          how={data.how} skipped={data.skipped} swaps={data.swaps} dropped={data.dropped} />
      </main>
    );
  }

  const types = dayTypes(home.program?.payload ?? null);
  return (
    <main className="flex flex-col gap-4">
      {header("Pick the day, then fill in each set; Submit at the end.")}
      {error ? <Banner>{error}</Banner> : null}
      {sp.deleted ? <Notice>Session deleted.</Notice> : null}
      {wanted && !data ? <Banner>That session doesn&apos;t exist anymore.</Banner> : null}
      {data && data.session.source === "sheet" ? <Banner>That session came from the sheet and can&apos;t be edited here.</Banner> : null}
      {home.open ? (
        <Link href={`/log/workout?session=${home.open.session_id}`} className="card flex items-center justify-between !py-3 text-sm font-semibold hover:text-[var(--accent-ink)]">
          <span>{home.open.day === localToday()
            ? <>Continue {home.open.day_name} · {fmtDay(home.open.day)}</>
            : <>{home.open.day_name} · {fmtDay(home.open.day)} wasn&apos;t submitted <span className="block text-xs font-normal text-ink-2">Starting today&apos;s workout saves it as it is. Tap to open it instead.</span></>}</span>
          <ChevronRight className="h-4 w-4" aria-hidden />
        </Link>
      ) : null}

      <div className="grid items-start gap-4 xl:grid-cols-5">
        <Card glow className="xl:col-span-2" title="Start a workout">
          {!types.length ? <Empty>No program yet.</Empty> : (
            <form action={startWorkout} className="flex flex-col gap-4">
              <fieldset className="grid grid-cols-2 gap-2">
                <legend className="sr-only">Day type</legend>
                {types.map((t, i) => (
                  <label key={t} className="btn !justify-center !py-3 text-base has-[:checked]:!border-[var(--accent-2)] has-[:checked]:!bg-[rgba(117,81,255,0.28)] has-[:checked]:font-bold">
                    <input type="radio" name="day_name" value={t} defaultChecked={i === 0} className="sr-only" required />{t}
                  </label>
                ))}
              </fieldset>
              <div className="flex flex-wrap gap-3 text-sm">
                <label className="flex flex-col gap-1">Date
                  <input type="date" name="day" defaultValue={localToday()} max={localToday()} className="input text-base" required />
                </label>
                <input type="hidden" name="start_time" value={localHm()} />
              </div>
              <SubmitButton className="btn btn-primary !py-3 text-base">Start</SubmitButton>
            </form>
          )}
        </Card>

        <Card className="xl:col-span-3" title="Recent sessions">
          {!home.recent.length ? <Empty>No sessions yet.</Empty> : (
            <ul className="flex flex-col divide-y divide-[var(--border)]">
              {home.recent.map((r) => <RecentRow key={r.session_id} r={r} />)}
            </ul>
          )}
        </Card>
      </div>
    </main>
  );
}

function RecentRow({ r }: { r: WorkoutSession }) {
  const dash = r.source === "dashboard";
  return (
    <li>
      <Link href={dash ? `/log/workout?session=${r.session_id}` : `/day/${r.day}`} className="flex items-center gap-3 py-2.5 text-sm hover:text-[var(--accent-ink)]">
        <span className="w-24 shrink-0 text-ink-2">{fmtDay(r.day)}</span>
        <span className="flex-1 font-medium">{r.day_name}</span>
        {dash && !r.finished_at ? <span className="chip chip-incomplete">open</span> : null}
        {!dash ? <span className="text-xs text-ink-3">sheet</span> : null}
        <ChevronRight className="h-4 w-4 text-ink-3" aria-hidden />
      </Link>
    </li>
  );
}
