/**
 * `npm run replay` (refine 2, Part 1): rebuild the coach for every day since day one from a snapshot of live
 * rows (scripts/replay/snapshot.sql, saved to .replay/snapshot.json or the file in $REPLAY) and print the report.
 * Read-only and local: it never writes to the database. Runs through vitest only for its path aliases.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { it } from "vitest";
import { replay } from "@/lib/coach/replay";
import type { CoachRaw } from "@/lib/coach/types";

it("replay", () => {
  const file = process.env.REPLAY ?? ".replay/snapshot.json";
  const json = JSON.parse(readFileSync(file, "utf8"));
  const raw = (json.snapshot ?? json) as CoachRaw;
  for (const k of ["actions", "corrections", "questions", "areas", "checkins", "notes"] as const) (raw as unknown as Record<string, unknown>)[k] ??= [];
  const { report, days } = replay(raw);
  mkdirSync(".replay", { recursive: true });
  writeFileSync(".replay/report.json", JSON.stringify({ report, days: days.map((d) => ({ through: d.through, call: d.call, flags: d.flags })) }, null, 2));
  const lines = [
    `Replayed ${report.days} mornings (${days[0]?.through} to ${days.at(-1)?.through}).`,
    `Call flips: ${report.flips.length}`, ...report.flips.map((f) => `  ${f.through}: ${f.from}  →  ${f.to}`),
    `Flags that fired and cleared within 3 days: ${report.blips.length}`, ...report.blips.map((b) => `  ${b.key}: ${b.from} to ${b.to}`),
    `Numbers for a past day that changed between mornings: ${report.redefined.length}`, ...report.redefined.slice(0, 40).map((r) => `  ${r.day} ${r.field}: ${String(r.before)} → ${String(r.after)} (seen ${r.seenOn})`),
    `Errors: ${report.errors.length}`, ...report.errors.map((e) => `  ${e.through}: ${e.message}`),
  ];
  console.log(lines.join("\n"));
});
