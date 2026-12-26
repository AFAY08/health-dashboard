/**
 * `npm run replay:brief` (ADR-090): the brief on real mornings, next to the note the coach actually wrote.
 * Inputs (real health data, gitignored under .replay/; never commit them):
 *   .replay/inputs/<through>.json  each morning's coach input, as code computes it now:
 *        curl -s -o .replay/inputs/D.json "https://<app>/api/analysis/input?through=D"   (the cloud env adds the token)
 *   .replay/vault.json             the Obsidian bundle (GET /api/analysis/vault), for the notes as written (Coach/Daily/<morning>.md)
 * Composes each morning's brief with the record chained from the morning before (as production will), and writes
 * .replay/brief-report.md: per morning, the old note's lines and words vs the brief's, what the brief held back as
 * already said, and each recurring topic's count in the old notes vs the briefs. Read-only and local.
 */
import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { it } from "vitest";
import { composeBrief, noteMd, type BriefCoach, type BriefRecord } from "@/lib/coach/brief";
import { addDays } from "@/lib/time";

const DIR = process.env.REPLAY_DIR ?? ".replay";
const lines = (md: string) => md.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
const words = (md: string) => md.split(/\s+/).filter(Boolean).length;

/** Recurring topics in the old notes (the same patterns as the session's SQL count). */
const TOPICS: [string, (md: string) => boolean][] = [
  ["Squat cap / 0 RIR", (m) => /squat/i.test(m) && /(0 RIR|1 RIR cap|cap.*1 RIR|stop at 1 RIR|rep left)/i.test(m)],
  ["loaded heavier than the Try", (m) => /heavier than (its|the|their) try|above (its|the) try|past the try/i.test(m)],
  ["Cable Crunch skipped", (m) => /cable crunch: skipped/i.test(m)],
  ["calories / surplus", (m) => /kcal|calorie|maintenance|surplus/i.test(m)],
  ["Testing: lines", (m) => /testing:/i.test(m)],
  ["Nothing new today", (m) => /nothing new today/i.test(m)],
];

it("brief replay", () => {
  const inputs = readdirSync(`${DIR}/inputs`).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
  const vault = existsSync(`${DIR}/vault.json`) ? (JSON.parse(readFileSync(`${DIR}/vault.json`, "utf8")) as { files: Record<string, string> }).files : {};
  let prior: BriefRecord | null = null;
  const rows: string[] = [], samples: string[] = [];
  const topicOld = new Map<string, number>(), topicNew = new Map<string, number>();
  let tot = { oldLines: 0, oldWords: 0, newLines: 0, newWords: 0, held: 0, mornings: 0 };
  for (const f of inputs) {
    const through = f.slice(0, 10);
    const input = JSON.parse(readFileSync(`${DIR}/inputs/${f}`, "utf8")) as { coach: BriefCoach | null };
    if (!input.coach) continue;
    const b = composeBrief(input.coach, through, prior);
    const md = noteMd(b);
    prior = b.record;
    const old = (vault[`Coach/Daily/${addDays(through, 1)}.md`] ?? "").replace(/^---[\s\S]*?---\n/, "");
    const oldBody = old.split(/\n## (?:Memory|Coach Memory)\b/)[0];
    const ol = lines(oldBody).length, ow = words(oldBody), nl = lines(md).length, nw = words(md);
    tot = { oldLines: tot.oldLines + ol, oldWords: tot.oldWords + ow, newLines: tot.newLines + nl, newWords: tot.newWords + nw, held: tot.held + b.held.length, mornings: tot.mornings + 1 };
    for (const [t, test] of TOPICS) {
      if (old && test(oldBody)) topicOld.set(t, (topicOld.get(t) ?? 0) + 1);
      if (test(md)) topicNew.set(t, (topicNew.get(t) ?? 0) + 1);
    }
    rows.push(`| ${addDays(through, 1)} | ${old ? `${ol} / ${ow}` : "no note"} | ${nl} / ${nw} | ${b.shown.length} | ${b.held.length} | ${b.held.map((h) => h.key.replace(/^(win|reminder|habit|fix|scan|proposal):/, "")).slice(0, 4).join("; ") || "-"} |`);
    samples.push(`### ${addDays(through, 1)} (through ${through})\n\n${md}`);
  }
  const topicRows = TOPICS.map(([t]) => `| ${t} | ${topicOld.get(t) ?? 0} | ${topicNew.get(t) ?? 0} |`);
  const report = [
    `# The brief on real mornings (${tot.mornings})`,
    "",
    "Old = the note the coach wrote that morning (the coach's own findings included); brief = code's part of the new note (the coach's findings are added on top, 0-7 a run).",
    "",
    `Totals: old ${tot.oldLines} lines / ${tot.oldWords} words; brief ${tot.newLines} lines / ${tot.newWords} words; ${tot.held} items held back as already said.`,
    "",
    "| Morning | Old lines / words | Brief lines / words | Shown | Held back | Held back (first 4) |", "|---|---|---|---|---|---|", ...rows,
    "",
    "| Recurring topic | Old notes | Briefs |", "|---|---|---|", ...topicRows,
    "",
    "## Every brief", "", ...samples,
  ].join("\n");
  writeFileSync(`${DIR}/brief-report.md`, report);
  console.log(report.split("\n## Every brief")[0]);
});
