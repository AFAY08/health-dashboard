import "server-only";
/**
 * Every coach flag (coach.notices) must point at rows that exist, so the coach can't flag what it
 * imagined (the failure ADR-014 fixed). Checked by POST /api/analysis/submit before anything is
 * stored. The messages are part of the API contract (test/api.test.ts).
 */
import type { Db } from "../db";
import type { NoticeRef } from "./submit";

type Notice = { refs: NoticeRef[] };

export async function refsProblem(db: Db, notices: Notice[], through: string, dayOne: string | null): Promise<string | null> {
  const all = notices.flatMap((n, i) => n.refs.map((r, k) => ({ r, at: `coach.notices[${i}].refs[${k}]` })));
  if (!all.length) return null;
  const ids = (kind: NoticeRef["kind"]) => [...new Set(all.filter((x) => x.r.kind === kind).map((x) => x.r.id))];
  const metricRefs = all.filter((x) => x.r.kind === "metric");
  const [notes, sessions, exercises, metrics] = await Promise.all([
    ids("note").length ? db.from("journal_entries").select("id").in("id", ids("note")).is("deleted_at", null) : null,
    ids("session").length ? db.from("workout_sessions").select("session_id, day").in("session_id", ids("session")) : null,
    ids("exercise").length ? db.from("exercise_catalog").select("name").in("name", ids("exercise")) : null,
    metricRefs.length ? db.from("daily_metrics").select("metric, day").in("metric", [...new Set(metricRefs.map((x) => x.r.id))])
      .in("day", [...new Set(metricRefs.map((x) => String(x.r.day)))]) : null,
  ]);
  // A failed lookup is not "no such row": the coach would drop a real finding. The route answers 503.
  const failed = [notes, sessions, exercises, metrics].find((q) => q?.error);
  if (failed?.error) throw new Error(failed.error.message);
  const noteSet = new Set((notes?.data ?? []).map((n: { id: string }) => n.id));
  const sessionDay = new Map((sessions?.data ?? []).map((s: { session_id: string; day: string }) => [s.session_id, s.day]));
  const exSet = new Set((exercises?.data ?? []).map((e: { name: string }) => e.name));
  const metricSet = new Set((metrics?.data ?? []).map((m: { metric: string; day: string }) => `${m.metric}|${m.day}`));

  for (const { r, at } of all) {
    switch (r.kind) {
      case "note": if (!noteSet.has(r.id)) return `${at}: no note with id ${r.id}`; break;
      case "session": {
        const day = sessionDay.get(r.id);
        if (!day) return `${at}: no session with id ${r.id}`;
        if (dayOne && day < dayOne) return `${at}: session ${r.id} is before day one (${dayOne}); training before day one doesn't count`;
        break;
      }
      case "day": if (r.id > through) return `${at}: ${r.id} is after through_date`; break;
      case "metric": if (!metricSet.has(`${r.id}|${r.day}`)) return `${at}: no ${r.id} value on ${r.day}`; break;
      case "exercise": if (!exSet.has(r.id)) return `${at}: no exercise named ${r.id}`; break;
    }
  }
  return null;
}
