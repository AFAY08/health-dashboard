import "server-only";
import type { Db } from "../db";
import { addDays, localToday } from "../time";
import { buildCoach } from "./index";
import { loadCoachJournal } from "./journal";
import { loadCoachRaw } from "./load";
import type { Commitment } from "./types";
import { renderVault, VAULT_ROOT, type VaultAnalysis } from "./vault";
import { ledgerViews } from "./ledger-input";
import { monthlyMarkdown } from "../ledger";

/** Everything for the Obsidian export, rendered: { "Coach/…md": markdown }. */
export async function buildVault(db: Db) {
  const through = addDays(localToday(), -1);
  const [raw, journal, analyses, commitments] = await Promise.all([
    loadCoachRaw(db, through),
    loadCoachJournal(db, { notes: 1, reviews: 520 }),
    db.from("analyses").select("through_date, created_at, output").eq("status", "complete")
      .order("through_date", { ascending: false }).order("created_at", { ascending: false }).limit(2000),
    db.from("coach_commitments").select("id, created_on, domain, text, target, check_on, status, status_source, outcome, area_id, lifter_reason").order("created_on"),
  ]);
  const coach = buildCoach(raw);
  const list: VaultAnalysis[] = (analyses.data ?? []).map((a) => {
    const o = (a.output ?? {}) as { summary?: string; insights?: VaultAnalysis["insights"]; coach?: { headline?: string; note_md?: string } };
    return { through_date: a.through_date, created_at: a.created_at, summary: o.summary ?? null, insights: o.insights ?? [], headline: o.coach?.headline ?? null, note_md: o.coach?.note_md ?? null };
  });
  // The monthly review (ADR-064), health only, as Coach/Monthly/<YYYY-MM>.md. Never Brain/.
  const { monthly } = ledgerViews(raw, coach, 0);
  const files = renderVault({
    generatedAt: new Date().toISOString(), analyses: list, memory: journal.memory, reviews: journal.reviews,
    commitments: (commitments.data ?? []) as Commitment[], lifts: coach.lifts, areas: coach.areas, unlocks: coach.unlocks,
    detectors: coach.detectors, plan: coach.plan, program: coach.program, dayOne: coach.dayOne,
  });
  if (monthly.areas.length) files[`${VAULT_ROOT}/Monthly/${monthly.month}.md`] = monthlyMarkdown(monthly);
  return files;
}
