/**
 * Project/Features.md in the Obsidian vault: everything the dashboard does, generated from the
 * code's own registries each time the vault is built, so it can't go stale:
 * pages (nav.ts, each tab's required `what`), the coach's checks (DETECTORS), data feeds (ingest
 * SOURCES), schedules (vercel.json), decisions (ADR files) and the latest Changelog entries.
 * Pure (inputs passed in); tested in test/features.test.ts.
 */
import vercel from "../../../vercel.json";
import { DETECTORS } from "../coach/detectors";
import { SECTIONS, TRAINING_TABS } from "../nav";

export const FEATURES_PATH = "Project/Features.md";

export interface FeaturesInput {
  /** The other Project/ docs ({ "Project/…md": markdown }): decisions and the Changelog come from here. */
  docs: Record<string, string>;
  /** Drive feeds (ingest SOURCES): kind and the env var naming its folder. */
  feeds: { kind: string; folderEnv: string }[];
  /** When the page was built (ISO). */
  generatedAt: string;
}

const base = (p: string) => p.split("/").at(-1)!.replace(/\.md$/, "");
const firstClause = (s: string) => s.split(/(?<=\.)\s/)[0];

/** The newest `n` dated sections of the Changelog, each entry cut to its bold lead. */
export function recentChanges(changelog: string, n = 2): { day: string; items: string[] }[] {
  const parts = changelog.split(/^## (\d{4}-\d{2}-\d{2})\s*$/m).slice(1);
  const out: { day: string; items: string[] }[] = [];
  for (let i = 0; i + 1 < parts.length && out.length < n; i += 2) {
    const items = parts[i + 1].split("\n").filter((l) => l.startsWith("- ")).map((l) => {
      const bold = /^- \*\*(.+?)\*\*/.exec(l);
      return bold ? bold[1].replace(/:$/, "") : firstClause(l.slice(2)).slice(0, 160);
    });
    out.push({ day: parts[i], items });
  }
  return out;
}

export function featuresPage({ docs, feeds, generatedAt }: FeaturesInput): string {
  const L: string[] = [];
  const schedules = Object.entries((vercel as { schedules?: Record<string, { schedule: string; timezone?: string; function: string }> }).schedules ?? {});
  const clock = (h: number, m: number) => `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
  // "30 2 * * *" -> "2:30 AM"; "*/15 7-12 * * *" -> "every 15 min, 7:00 AM-12:45 PM".
  const at = (cron: string) => {
    const [m, h] = cron.split(" ");
    const every = /^\*\/(\d+)$/.exec(m), span = /^(\d+)-(\d+)$/.exec(h);
    if (every && span) return `every ${every[1]} min, ${clock(Number(span[1]), 0)}-${clock(Number(span[2]), 60 - Number(every[1]))}`;
    return clock(Number(h), Number(m));
  };
  const adrs = Object.keys(docs).filter((p) => /\/ADR-\d+/.test(p)).map(base).sort();
  const changes = recentChanges(docs["Project/30-Changes/Changelog.md"] ?? "");

  L.push("---", "tags: [features, generated]", `generated: ${generatedAt}`, "---", "# Features",
    "",
    "Everything the dashboard does, generated from the code each time the vault syncs. Don't edit it here: it is rewritten on the next sync. New pages, coach checks, data feeds and decisions show up by themselves.",
    "",
    "## How it's set up",
    `- **Data in**: your iPhone (Health Auto Export) writes yesterday's health data to Google Drive when you first unlock it in the morning (iOS keeps Health data locked until then). The app checks Drive ${schedules.map(([, s]) => at(s.schedule)).join(", ") || "on its schedule"} (US Eastern); every file counts exactly once.`,
    "- **Training in**: you log workouts and edit the program in the dashboard (Log → Workout, Settings → Training program).",
    "- **Database**: Supabase (Postgres), owner-only. Training verdicts follow Training Philosophy v7 and are computed in SQL.",
    "- **Dashboard**: Next.js on Vercel, magic-link login, only your email gets in.",
    "- **Coach**: a Claude scheduled task (at 8:50, 9:50, 10:50, 11:50 AM and 12:50 PM; it runs once yesterday's complete health file is in, or at the 12:50 run regardless) reads everything through yesterday, reviews the checks, raises its own flags with sources, asks questions, writes the note and its memory.",
    "- **Obsidian**: a Windows task (Settings → Obsidian) writes the coach's notes (`Coach/`) and these docs (`Project/`) into the vault each morning.",
    "- Details: [[Architecture Overview]] · [[AI Coach]] · [[Training System]] · [[Ingest Pipeline]].",
    "");

  L.push("## Pages", "");
  for (const s of SECTIONS) {
    L.push(`### ${s.label}`, `${s.what}`);
    for (const t of s.tabs) {
      L.push(`- **${t.label}** (\`${t.href}\`): ${t.what}`);
      if (t.href === "/settings/training/program") for (const x of TRAINING_TABS) L.push(`  - **${x.label}** (\`${x.href}\`): ${x.what}`);
    }
    L.push("");
  }

  L.push("## How the coach decides", "",
    `Coded checks run first (${DETECTORS.length} of them, below). Every safety flag shows, plus the top 3 others; repeats are held back for a week unless worse, and ignored ones escalate. Small changes (load steps, partial-log days) apply themselves; big ones wait for your Accept/Reject. Claude then reviews each flag (agree / adds / disagrees), may raise up to 3 of its own with sources, and asks up to 5 questions. You settle any disagreement in Today's check-in. Changes are judged 14-28 days later and what worked for you ranks higher. Full rules: \`COACH_ENGINE.md\` in the repo · [[ADR-016 Coach reviews the checks, the owner settles disagreements]].`,
    "");
  for (const d of DETECTORS) L.push(`- **${d.key}** (${d.area}): ${d.doc.rule} **Then:** ${d.doc.action}`);
  L.push("");

  L.push("## Data feeds and schedules", "");
  for (const f of feeds) L.push(`- Drive feed **${f.kind}** (folder set by \`${f.folderEnv}\`)`);
  for (const [name, s] of schedules) L.push(`- **${name}**: \`${s.function}\` at ${at(s.schedule)} ${s.timezone ?? "UTC"}`);
  L.push("- **Daily health analysis**: Claude scheduled task at 8:50, 9:50, 10:50, 11:50 AM and 12:50 PM America/New_York; each run asks `/api/analysis/ready` first (the coach)", "");

  L.push("## Decisions", "", ...(adrs.length ? adrs.map((a) => `- [[${a}]]`) : ["- none yet"]), "");

  L.push("## Recently added", "");
  for (const c of changes) L.push(`**${c.day}**`, ...c.items.map((i) => `- ${i}`), "");
  L.push("Everything: [[Changelog]].", "");
  return L.join("\n");
}
