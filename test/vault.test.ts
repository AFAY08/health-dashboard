import { describe, expect, it } from "vitest";
import { buildCoach } from "@/lib/coach";
import { isoWeek, noteName, renderVault } from "@/lib/coach/vault";
import type { CoachRaw, SetRow } from "@/lib/coach/types";

describe("isoWeek", () => {
  it.each([["2026-11-26", "2026-W48"], ["2026-01-01", "2026-W01"], ["2021-01-03", "2020-W53"], ["2024-12-30", "2025-W01"], ["2026-12-31", "2026-W53"]])("%s -> %s", (d, w) => {
    expect(isoWeek(d)).toBe(w);
  });
});

describe("renderVault", () => {
  const sets: SetRow[] = [6, 5].map((r, i) => ({ session_id: "s1", day: "2026-11-27", day_name: "Anterior", exercise: "Bench", exercise_order: 1, set_no: i + 1, weight: 190, reps: r, rir: 1, is_warmup: false, rest_min: 3, e1rm: 190 * (1 + (r + 1) / 30) }));
  const raw: CoachRaw = { through: "2026-11-27", sets, program: [{ day_name: "Anterior", exercise: "Bench", sets: 2, order: 1, rep_min: 3, rep_max: 8 }],
    movements: [], stallCards: [], weights: [], nights: [], rhr: [], steps: [], caffeine: [], notes: [],
    goals: { goal: "lean_bulk", focus: "", weekly_gain_lb: 0.2, weekly_rate_pct: 0.1, sleep_target_hr: 8, bedtime_target: null, steps_target: null },
    liftGoals: [], commitments: [], areas: [], checkins: [], flags: [], actions: [], corrections: [], sessionNotes: [] };
  const coach = buildCoach(raw);
  const files = renderVault({
    generatedAt: "2026-11-28T10:50:00Z",
    analyses: [
      { through_date: "2026-11-27", created_at: "2026-11-28T10:47:00Z", summary: "s", insights: [], headline: "Bench moved", note_md: "Bench 190 × 6/5 was a solid start." },
      { through_date: "2026-11-26", created_at: "2026-11-27T10:47:00Z", summary: "Old-style summary", insights: [{ category: "sleep", title: "T", body: "B" }], headline: null, note_md: null },
    ],
    memory: { content: "# Coach Memory\n\nLean bulk.", updated_at: "2026-11-28T10:47:00Z" },
    reviews: [{ week_start: "2026-11-23", content: "Week one." }],
    commitments: [{ id: "c1", created_on: "2026-11-28", domain: "sleep", text: "Lights out 11", target: "8h | 4 of 5", check_on: "2026-12-02", status: "open", status_source: null, outcome: null, area_id: null }],
    lifts: coach.lifts, areas: [], unlocks: coach.unlocks,
    detectors: coach.detectors, plan: coach.plan, program: coach.program, dayOne: "2026-11-27",
  });
  it("writes the expected notes under Coach/", () => {
    expect(Object.keys(files).sort()).toEqual([
      "Coach/COACH_ENGINE.md", "Coach/Coach Home.md", "Coach/Coach Memory.md", "Coach/Commitments.md", "Coach/Daily/2026-11-27.md", "Coach/Daily/2026-11-28.md",
      "Coach/Life Areas.md", "Coach/Lifts/Bench.md", "Coach/Weekly/2026-W48.md",
    ]);
  });
  it("names daily notes by the day they're for (day one = Nov 27), and links them to their week and lifts", () => {
    expect(files["Coach/Daily/2026-11-27.md"]).toContain("# 2026-11-27 (day 1)");
    expect(files["Coach/Daily/2026-11-27.md"]).toContain("_Data through 2026-11-26._");
    expect(files["Coach/Daily/2026-11-28.md"]).toContain("# 2026-11-28 (day 2): Bench moved");
    expect(files["Coach/Daily/2026-11-28.md"]).toContain("Week: [[2026-W48]]");
    expect(files["Coach/Daily/2026-11-28.md"]).toContain("Lifts: [[Bench]]");
    expect(files["Coach/Daily/2026-11-28.md"]).toContain("## Commitments set\n- [ ] Lights out 11");
    expect(files["Coach/Lifts/Bench.md"]).toContain("- [[2026-11-28]]");
    expect(files["Coach/Weekly/2026-W48.md"]).toContain("Week one.");
    expect(files["Coach/Weekly/2026-W48.md"]).toContain("- [[2026-11-27]]\n- [[2026-11-28]]");
  });
  it("renders older analyses without a coach note from their summary and insights", () => {
    expect(files["Coach/Daily/2026-11-27.md"]).toContain("Old-style summary");
    expect(files["Coach/Daily/2026-11-27.md"]).toContain("- **T** (sleep): B");
  });
  it("home leads with Flags, Next session and the program file; COACH_ENGINE lists every detector", () => {
    const home = files["Coach/Coach Home.md"];
    expect(home).toContain("**Latest note (for 2026-11-28, data through 2026-11-27):** Bench moved");
    expect(home.indexOf("## Flags")).toBeLessThan(home.indexOf("## Next session"));
    expect(home).toContain("- **Anterior**: 1 exercises, 2 working sets (Bench ×2)");
    expect(files["Coach/COACH_ENGINE.md"]).toContain("### anomaly (other)");
    expect(files["Coach/COACH_ENGINE.md"]).toContain("## Watching");
  });
  it("home shows the map and what is still waiting for data", () => {
    expect(files["Coach/Coach Home.md"]).toMatch(/Strength trends per lift \| waiting: 1 of 6 logged sessions/);
    expect(files["Coach/Commitments.md"]).toContain("8h / 4 of 5");   // table pipes escaped
  });
  it("note names are path-safe", () => {
    expect(noteName("Lat Pulldown / Wide")).toBe("Lat Pulldown - Wide");
  });
});

import { vaultSyncStale } from "@/lib/vault/sync-status";
describe("vaultSyncStale", () => {
  const now = Date.parse("2026-11-30T12:00:00Z");
  const key = (last: string | null, revoked: string | null = null, created = "2026-11-27T19:23:00Z") => ({ created_at: created, last_used_at: last, revoked_at: revoked });
  it("no live key: the vault isn't set up, no banner", () => {
    expect(vaultSyncStale([], now)).toBeNull();
    expect(vaultSyncStale([key("2026-11-01T00:00:00Z", "2026-11-02T00:00:00Z")], now)).toBeNull();
  });
  it("synced within 48 h: fine", () => expect(vaultSyncStale([key("2026-11-29T11:30:00Z")], now)).toBeNull());
  it("last sync over 48 h ago: stale", () => expect(vaultSyncStale([key("2026-11-27T19:23:58Z")], now)).toEqual({ since: "2026-11-27T19:23:58Z", never: false }));
  it("uses the newest sync across keys, ignoring revoked ones", () => {
    expect(vaultSyncStale([key("2026-11-25T00:00:00Z"), key("2026-11-30T06:30:00Z")], now)).toBeNull();
    expect(vaultSyncStale([key("2026-11-25T00:00:00Z"), key("2026-11-30T06:30:00Z", "2026-11-30T07:00:00Z")], now)?.since).toBe("2026-11-25T00:00:00Z");
  });
  it("a key that never synced counts from its creation", () => expect(vaultSyncStale([key(null)], now)).toEqual({ since: "2026-11-27T19:23:00Z", never: true }));
});

describe("one vault: the writers never touch the owner's Brain/ (ADR-032)", () => {
  it("export roots are exactly Coach and Project, and never Brain", async () => {
    const { VAULT_ROOTS } = await import("@/lib/vault/bundle");
    expect([...VAULT_ROOTS]).toEqual(["Coach", "Project"]);
    expect(VAULT_ROOTS).not.toContain("Brain");
  });
  it("the Windows sync script writes the same two folders", async () => {
    const { readFileSync } = await import("node:fs");
    const { VAULT_ROOTS } = await import("@/lib/vault/bundle");
    const ps1 = readFileSync("scripts/obsidian/coach-sync.ps1", "utf8");
    const roots = /\$Roots = @\(([^)]*)\)/.exec(ps1)![1].split(",").map((x) => x.trim().replace(/"/g, ""));
    expect(roots).toEqual([...VAULT_ROOTS]);
  });
  it("no exported file can land outside those roots (the bundle's paths)", async () => {
    const { loadProjectDocs } = await import("@/lib/vault/docs");
    const docs = loadProjectDocs();
    expect(Object.keys(docs).length).toBeGreaterThan(1);
    for (const path of Object.keys(docs)) expect(path.startsWith("Project/"), path).toBe(true);
    expect(docs["Project/Home.md"]).toBeDefined();
    expect(docs["Project/30-Changes/Changelog.md"]).toBeDefined();
  });
});

describe("private vault folders can never be committed from a checkout (ADR-032)", () => {
  it(".gitignore lists Brain, Coach and Project at the repo root", async () => {
    const { readFileSync } = await import("node:fs");
    const lines = readFileSync(".gitignore", "utf8").split("\n").map((l) => l.trim());
    for (const dir of ["/Brain/", "/Coach/", "/Project/"]) expect(lines, dir).toContain(dir);
  });
});
