/**
 * Markdown for the run's output (Coach Home in Obsidian) and COACH_ENGINE.md (generated: every
 * detector, threshold and file, plus the live Watching list). Pure.
 */
import type { SessionPlan } from "../plan";
import { T } from "./config";
import { FLAG_KIND, type DetectorResult } from ".";
import type { Detector, Flag } from "./types";

const SEV_LABEL: Record<string, string> = { safety: "SAFETY", high: "High", medium: "Medium", low: "Low" };

export function flagLine(f: Flag): string {
  const nums = f.evidence.numbers.map((x) => `${x.label}: ${x.value}${x.unit ? ` ${x.unit}` : ""}${x.baseline !== undefined && x.baseline !== null ? ` (vs ${x.baseline})` : ""}`).join("; ");
  const span = f.evidence.from && f.evidence.to ? (f.evidence.from === f.evidence.to ? `, ${f.evidence.from}` : `, ${f.evidence.from} to ${f.evidence.to}`) : "";
  return `- **[${SEV_LABEL[f.severity]}] ${f.title}**\n  - Numbers: ${nums} (n = ${f.evidence.n}${span}; confidence ${f.confidence})${f.evidence.note ? `. ${f.evidence.note}` : ""}\n  - Do: ${f.action}\n  - By: ${f.due}`;
}

export function flagsMd(d: DetectorResult): string {
  if (d.noFlags) return "Nothing new.";
  return d.flags.map(flagLine).join("\n");
}

export function nextSessionMd(plan: SessionPlan): string {
  if (!plan.day_name) return "No program yet.";
  const rows = plan.exercises.map((e) => {
    const target = e.targetWeight !== null ? `${e.targetWeight} lb × ${e.targetReps ?? e.range[0]}+` : "baseline: pick a weight for " + `${e.range[0]}-${e.range[1]}`;
    return `| ${e.order}. ${e.exercise} | ${e.sets} | ${target} | ${e.range[0]}-${e.range[1]} | 0-1 | ${e.auto ? `**${e.auto}**` : e.status.replace("_", " ")} |`;
  });
  return `**${plan.day_name}**${plan.dueDate ? ` (${plan.dueDate})` : ""}. ${plan.dueReason}\n\n| Exercise | Sets | Target | Reps | RIR | Note |\n|---|---|---|---|---|---|\n${rows.join("\n")}`;
}

export function proposalsMd(d: DetectorResult): string | null {
  const items = [...d.proposals.map((p) => ({ title: p.title, detail: p.detail })), ...d.openProposals.map((p) => ({ title: p.title, detail: p.detail ?? "" }))];
  if (!items.length) return null;
  return items.map((p) => `- **${p.title}**: ${p.detail} _(accept or reject in the dashboard's Today check-in)_`).join("\n");
}

/** Reminders: one line each (logging hygiene the lifter can see themselves). */
export function remindersMd(d: DetectorResult): string | null {
  return d.reminders.length ? d.reminders.map((f) => `- ${f.title}`).join("\n") : null;
}

/** The daily output in the required order: Flags, Next session, Proposed changes, Reminders. */
export function runMd(d: DetectorResult, plan: SessionPlan): string {
  const props = proposalsMd(d), rem = remindersMd(d);
  return `## Flags\n${flagsMd(d)}\n\n## Next session\n${nextSessionMd(plan)}\n${props ? `\n## Proposed changes\n${props}\n` : ""}${rem ? `\n## Reminders\n${rem}\n` : ""}`;
}

/** COACH_ENGINE.md. With `d`, the live Watching list is appended. */
export function engineDoc(detectors: Detector[], d?: DetectorResult): string {
  const thresholds = JSON.stringify(T, (_k, v) => (v instanceof RegExp ? v.source : v), 2);
  return `# COACH_ENGINE

The coach's detector layer. Every detector is its own module returning flags of one shape:
\`{id, area, severity (safety|high|medium|low), evidence (numbers + n + date range), action, due, confidence, auto_apply, expires}\`.
Generated from \`src/lib/coach/detectors/\` (\`npm run engine:doc\`); edit the code, not this file.
Thresholds live in \`src/lib/coach/detectors/config.ts\`; Training Philosophy v7 Part 8 rules (top of range, stall, grooved) are computed in SQL (\`v7_*\`) and change only with a new doc version.

## Pipeline
1. **Day one** (\`app_config.day_one\`, now ${T.dayOne}): earlier data never counts toward performance, adherence or patterns. Vitals and bodyweight may use it only as a baseline, labelled low confidence. SQL drops pre-day-one sets from every v7 computation (\`flag_excludes_set\`); the TS engine filters the rest (\`fromDayOne\` in \`src/lib/coach/index.ts\`).
2. **Detectors** (below) run on the coach engine's input (\`runDetectors\`, \`src/lib/coach/detectors/index.ts\`).
3. **Rank, dedupe, escalate** (\`rank.ts\`). The coach is for what the lifter doesn't already know (ADR-019): each flag has a kind, set per detector (\`FLAG_KIND\` in \`index.ts\`): **reminder** (${Object.entries(FLAG_KIND).filter(([, k]) => k === "reminder").map(([d]) => d).join(", ")}: logging hygiene the lifter can see themselves) is never a flag, only one line under Reminders (top ${T.rank.maxReminders}); **safety** and **insight** (everything else) are flags. A flag the lifter marked "Knew this" (Today check-in) is held back for ${T.rank.knownDays} days unless it grows ${Math.round(T.rank.knownWorseBy * 100)}%+ (safety: unless it happens again, i.e. newer evidence). Safety flags otherwise always shown, never capped or deduped. Auto-applied (small) changes are listed with the next session, outside the cap. Others: one per key; a key shown in the last ${T.rank.repeatDays} days is held back unless its magnitude grew ${Math.round(T.rank.worseBy * 100)}%+; a key shown on ${T.rank.escalateAfterShown}+ consecutive cycles (gaps <= ${T.rank.cycleGapDays} days) and still firing escalates one severity level and says "Repeating". Top ${T.rank.maxShown} by severity x confidence x impact x (what worked for you before). A key the owner sided with the coach on (Today check-in, "Coach is right") in the last ${T.rank.repeatDays} days is held back, safety included, unless it grew ${Math.round(T.rank.worseBy * 100)}%+ or has newer evidence.
4. **Changes** (table \`coach_changes\`): big changes (add/swap/remove an exercise, sets, deload, probe) are proposed and accepted/rejected in the Today check-in; small ones (load progression, partial-log days) are applied automatically and listed. Rejected proposals aren't re-proposed for 30 days; undecided ones expire 14 days after their detector stops firing.
5. **Closing the loop** (\`evaluate.ts\`): ${T.evaluation.afterDays}-${T.evaluation.byDays} days after a change is accepted or auto-applied, its metric is compared with the baseline (moved >= ${T.evaluation.minChangePct}% the right way = worked). Results go to the coach's input (\`coach.detectors.evaluations\`), which writes them under "What works / what doesn't" in Coach Memory, and into ranking (kinds that worked get x1.25, ones that didn't x0.75).
6. **Storage**: the submit (\`src/lib/coach/detectors/record.ts\`) writes \`coach_flag_log\` (every flag, shown or not), new proposals, auto-applied changes, expiries and evaluations, and adds partial-log days as audited set_day_status actions.
7. **Output**: the daily note and Coach Home start with Flags, then Next session (auto-applied progressions marked), then Proposed changes. Nothing fired: "No flags." and the next session only.
8. **Coach review** (ADR-016): the morning run reviews every shown flag (agree / context / disagree, with evidence) and may add up to 7 flags of its own (ADR-069), each pointing at real rows (checked at submit). A disagreement waits in the Today check-in; undecided, the check stands.

## Detectors
${detectors.map((x) => `### ${x.key} (${x.area})
- **File:** \`${x.file}\`
- **Looks at:** ${x.doc.looks}
- **Rule:** ${x.doc.rule}
- **Action:** ${x.doc.action}
- **Source:** ${x.doc.source}`).join("\n\n")}

## Thresholds (config.ts)
\`\`\`json
${thresholds}
\`\`\`

## Watching
Candidates the general anomaly detector (and "don't act" stall steps) found but that aren't tied to an action. Never shown as flags.
${d ? (d.watching.length ? d.watching.map((w) => `- ${w.text} (${w.evidence.numbers.map((n) => `${n.label}: ${n.value}${n.baseline !== undefined && n.baseline !== null ? ` vs ${n.baseline}` : ""}`).join("; ")}; n = ${w.evidence.n})`).join("\n") : "_Nothing on the list today._") : "_Live list: Obsidian `Coach/COACH_ENGINE.md` and the analysis input (`coach.detectors.watching`)._"}
`;
}
