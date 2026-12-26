import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DETECTORS } from "@/lib/coach/detectors";
import { SECTIONS, TRAINING_TABS } from "@/lib/nav";
import { featuresPage, recentChanges } from "@/lib/vault/features";

const changelog = readFileSync("vault/30-Changes/Changelog.md", "utf8");
const docs = {
  "Project/30-Changes/Changelog.md": changelog,
  "Project/01-Decisions/ADR-016 Coach reviews the checks, the owner settles disagreements.md": "x",
  "Project/01-Decisions/Decision Log.md": "x",
};
const page = featuresPage({ docs, feeds: [{ kind: "health", folderEnv: "DRIVE_HEALTH_FOLDER_ID" }], generatedAt: "2026-11-28T00:00:00Z" });

describe("generated Features page", () => {
  it("lists every page with its description, from the nav registry", () => {
    for (const s of SECTIONS) {
      expect(page).toContain(`### ${s.label}`);
      for (const t of [...s.tabs, ...TRAINING_TABS]) {
        expect(t.what.trim().length).toBeGreaterThan(10);
        expect(page).toContain(`**${t.label}** (\`${t.href}\`): ${t.what}`);
      }
    }
  });
  it("lists every coach check, the feeds, the schedules and the decisions", () => {
    for (const d of DETECTORS) expect(page).toContain(`- **${d.key}** (${d.area}):`);
    expect(page).toContain("Drive feed **health**");
    expect(page).toContain("**ingest-morning**: `api/ingest/scheduled` at every 15 min, 7:00 AM-12:45 PM America/New_York");
    expect(page).toContain("- [[ADR-016 Coach reviews the checks, the owner settles disagreements]]");
    expect(page).not.toContain("[[Decision Log]]\n- [[");
  });
  it("shows the newest Changelog entries by their bold lead", () => {
    const r = recentChanges(changelog, 1);
    expect(r[0].day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(r[0].items.length).toBeGreaterThan(0);
    expect(page).toContain(`**${r[0].day}**`);
    expect(page).toContain(`- ${r[0].items[0]}`);
  });
});
