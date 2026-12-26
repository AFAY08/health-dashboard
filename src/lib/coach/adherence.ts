/** Accountability: commitments the coach set and how they went. */
import { addDays } from "../time";
import { commitmentEvidence, countsTowardRate, effectiveStatus, isLoggingChore, type CommitmentEvidence, type EvidenceData } from "./commitments";
import { gate, type Commitment, type Gate } from "./types";

export const ADHERENCE_RESOLVED = 5;

export interface Adherence {
  gate: Gate;
  open: Commitment[];            // still running
  due: Commitment[];             // open and at/after their check date: the coach resolves these
  resolved28: { done: number; skipped: number; missed: number; dropped: number };
  doneRate: number | null;
  streak: number;                // most recent resolved commitments that were all done
  byDomain: Record<string, { done: number; total: number }>;
  /** Per commitment id: what the data says (ADR-045). Absent = the data can't score this kind. */
  evidence: Record<string, CommitmentEvidence>;
  /** Per commitment id: the status that counts (the lifter's own choice, else the data's, else stored). */
  effective: Record<string, Commitment["status"]>;
  /** Ids of logging chores (never set new ones; left out of the rate). */
  chores: string[];
  /** Every commitment read (open, or made in the last few weeks). */
  all: Commitment[];
}

export function adherence(commitments: Commitment[], through: string, data?: EvidenceData): Adherence {
  const today = addDays(through, 1);
  const evidence: Record<string, CommitmentEvidence> = {};
  const effective: Record<string, Commitment["status"]> = {};
  for (const c of commitments) {
    const ev = data ? commitmentEvidence(c, data) : null;
    if (ev) evidence[c.id] = ev;
    effective[c.id] = effectiveStatus(c, ev);
  }
  const st = (c: Commitment) => effective[c.id];
  const open = commitments.filter((c) => c.status === "open");
  const due = open.filter((c) => c.check_on <= today);
  // The rate: scored commitments only (no chores, nothing from before scoring began), by effective status.
  const rated = commitments.filter((c) => countsTowardRate(c) && c.created_on > addDays(through, -28));
  const resolved = rated.filter((c) => st(c) !== "open" && st(c) !== "dropped");
  const r28 = { done: 0, skipped: 0, missed: 0, dropped: 0 };
  for (const c of rated) if (st(c) !== "open") r28[st(c) as keyof typeof r28]++;
  const g = gate("adherence", "Follow-through rate", resolved.length, ADHERENCE_RESOLVED, "resolved commitments");
  const sorted = [...resolved].sort((a, b) => (a.check_on < b.check_on ? 1 : -1));
  let streak = 0; for (const c of sorted) { if (st(c) === "done") streak++; else break; }
  const byDomain: Adherence["byDomain"] = {};
  for (const c of resolved) { const d = (byDomain[c.domain] ??= { done: 0, total: 0 }); d.total++; if (st(c) === "done") d.done++; }
  return { gate: g, open, due, resolved28: r28, doneRate: resolved.length ? Math.round((r28.done / resolved.length) * 100) / 100 : null, streak, byDomain,
    evidence, effective, chores: commitments.filter(isLoggingChore).map((c) => c.id), all: commitments };
}
