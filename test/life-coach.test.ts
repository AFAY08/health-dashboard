/**
 * The life coach (ADR-044): the morning note covers health plus habits; money, business and goals never reach
 * it or the phone. All data synthetic.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { compactCoachInput } from "@/lib/analysis/compact";
import { composeBrief, noteMd } from "@/lib/coach/brief";
import { buildCoach } from "@/lib/coach";
import { renderVault } from "@/lib/coach/vault";
import { habitCoach } from "@/lib/coach/areas";
import type { Area, Checkin, CoachRaw, Night, SessionNote } from "@/lib/coach/types";
import { addDays, eachDay } from "@/lib/time";

const THROUGH = "2026-12-20";
const goals = { goal: "lean_bulk", focus: "", weekly_gain_lb: 0.2, weekly_rate_pct: 0.1, sleep_target_hr: 8, bedtime_target: "23:00:00", steps_target: null };
const base = (over: Partial<CoachRaw> = {}): CoachRaw => ({
  through: THROUGH, dayOne: "2000-01-01", sets: [], program: [], movements: [], stallCards: [], weights: [], nights: [], rhr: [], steps: [], caffeine: [],
  notes: [], goals, liftGoals: [], commitments: [], areas: [], checkins: [], flags: [], actions: [], corrections: [], sessionNotes: [], ...over,
});
const area = (id: string, over: Partial<Area> = {}): Area => ({ id, name: id, description: "", kind: "check", unit: null, target: null, cadence: "daily", active: true, created_at: "2026-11-01T12:00:00Z", ...over });
const days = eachDay(addDays(THROUGH, -27), THROUGH);
const tick = (id: string, ds: string[], value = 1): Checkin[] => ds.map((day) => ({ area_id: id, day, value, note: null }));

describe("habits in the morning note (coach.habits)", () => {
  it("no habits yet (the live list starts empty): nothing to say, no throw", () => {
    const c = habitCoach(base({}), []);
    expect(c.habits).toEqual([]);
    expect(c.rate28).toBeNull();
    expect(c.links.every((l) => !l.reportable)).toBe(true);
  });
  it("streak, best, misses in the last 7 and yesterday", () => {
    // Done every day except 10 days ago and 3 days ago; yesterday (through) done.
    const done = days.filter((d) => d !== addDays(THROUGH, -10) && d !== addDays(THROUGH, -3));
    const h = habitCoach(base({ areas: [area("read")] }), tick("read", done)).habits[0];
    expect(h).toMatchObject({ days: 28, done: 26, streak: 3, best: 17, missed7: 1, yesterday: "done" });
  });
  it("an unticked manual day is 'not ticked'; days before a habit started don't count", () => {
    const h = habitCoach(base({ areas: [area("walk", { created_at: `${addDays(THROUGH, -4)}T12:00:00Z` })] }), tick("walk", [addDays(THROUGH, -4), addDays(THROUGH, -3)])).habits[0];
    expect(h).toMatchObject({ days: 5, done: 2, streak: 0, best: 2, yesterday: "not_ticked" });
  });
  it("an automatic habit with no data yet is left out, not counted as missed", () => {
    const h = habitCoach(base({ areas: [area("sleep8", { auto: "sleep" })] }), tick("sleep8", days.slice(0, -1))).habits[0];
    expect(h.yesterday).toBe("not_in_yet");
    expect(h.days).toBe(27);
    expect(h.streak).toBe(27);
  });
  it("reports a habits-vs-sleep link only when it is real", () => {
    // Long nights on even days: all habits done; short nights: none. 28 days, a clear difference.
    // Two habits: after long nights both are usually done, after short nights usually neither.
    const nights: Night[] = days.map((d, i) => ({ day: d, total_sleep_hr: i % 2 ? 6 : 8.5, sleep_start: null }));
    const longD = days.filter((_, i) => i % 2 === 0), shortD = days.filter((_, i) => i % 2 === 1);
    const marks = [...tick("a", longD), ...tick("b", longD.filter((_, i) => i % 4 !== 0)), ...tick("a", shortD.filter((_, i) => i % 4 === 0))];
    const c = habitCoach(base({ areas: [area("a"), area("b")], nights }), marks);
    const sleep = c.links.find((l) => l.key === "habits_sleep")!;
    expect(sleep.reportable).toBe(true);
    expect(sleep.summary).toMatch(/on longer nights \(8\.5 h\+\) vs .* on shorter nights/);
    // Same nights, habits done at random-ish (every third day): nothing to report.
    const noise = habitCoach(base({ areas: [area("a")], nights }), tick("a", days.filter((_, i) => i % 3 === 0))).links.find((l) => l.key === "habits_sleep")!;
    expect(noise.reportable).toBe(false);
    expect(noise.summary).toBeNull();
  });
  it("too few days: no link at all", () => {
    const c = habitCoach(base({ areas: [area("a", { created_at: `${addDays(THROUGH, -5)}T12:00:00Z` })] }), tick("a", days.slice(-6)));
    for (const l of c.links) expect(l).toMatchObject({ reportable: false, d: null });
  });
  it("the automatic sleep habit is left out of the sleep link, the trained habit out of the training link", () => {
    const sessionNotes = days.filter((_, i) => i % 2 === 0).map((d) => ({ session_id: d, day: d, day_name: "A", session_note: null })) as SessionNote[];
    const trainedDays = new Set(sessionNotes.map((s) => s.day));
    const marks = tick("t", days.map((d) => d).filter((d) => trainedDays.has(d)));
    const c = habitCoach(base({ areas: [area("t", { auto: "trained" })], sessionNotes }), marks);
    // The only habit is the driver itself: nothing left to compare.
    expect(c.links.find((l) => l.key === "habits_training")).toMatchObject({ reportable: false, n: 0 });
  });
  it("a number habit with no target needs more than 0 (a logged 0 is not done)", () => {
    const h = habitCoach(base({ areas: [area("pages", { kind: "number" })] }), [...tick("pages", days.slice(0, -1), 5), ...tick("pages", [THROUGH], 0)]).habits[0];
    expect(h.yesterday).toBe("not_done");
    expect(h.streak).toBe(0);
  });
  it("three days of data: misses are out of 3, not 7", () => {
    const start = addDays(THROUGH, -2);
    const h = habitCoach(base({ areas: [area("walk", { created_at: `${start}T12:00:00Z` })] }), tick("walk", [start, THROUGH])).habits[0];
    expect(h).toMatchObject({ days: 3, days7: 3, missed7: 1, yesterday: "done", news: true });
  });
  it("news: only a habit with something to say earns a line", () => {
    const all = habitCoach(base({ areas: [area("read", { created_at: `${addDays(THROUGH, -9)}T12:00:00Z` })] }), tick("read", eachDay(addDays(THROUGH, -9), THROUGH))).habits[0];
    expect(all).toMatchObject({ streak: 10, missed7: 0, news: false }); // a clean day 10: nothing to say
    const week = habitCoach(base({ areas: [area("read", { created_at: `${addDays(THROUGH, -13)}T12:00:00Z` })] }), tick("read", eachDay(addDays(THROUGH, -13), THROUGH))).habits[0];
    expect(week).toMatchObject({ streak: 14, news: true }); // two whole weeks
    const broken = habitCoach(base({ areas: [area("read")] }), tick("read", days.filter((d) => d !== addDays(THROUGH, -1)))).habits[0];
    expect(broken).toMatchObject({ streak: 1, missed7: 1, news: true }); // a broken streak
    const overridden = habitCoach(base({ areas: [area("sleep8", { auto: "sleep" })] }), [...tick("sleep8", days.slice(0, -1)), ...tick("sleep8", [THROUGH], 0)]).habits[0];
    expect(overridden).toMatchObject({ yesterday: "not_done", news: true }); // an override to not done counts
  });
  it("no habits: no links carried", () => {
    expect(habitCoach(base({}), []).links).toEqual([]);
  });
  it("is in the coach input", () => {
    const c = buildCoach(base({ areas: [area("read")], checkins: tick("read", days) }));
    expect(c.habits.habits[0]).toMatchObject({ name: "read", streak: 28 });
    expect(c.habits.rate7).toBe(1);
  });
});

// ---- Money, business and goals never reach the morning note or the phone ----
const walk = (dir: string): string[] => fs.existsSync(dir)
  ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]))
  : [];
const read = (f: string) => fs.readFileSync(f, "utf8");
const DESK_TABLES = /["'`](finance_\w+|businesses|business_\w+|tiktok_\w+|life_goals)["'`]/;
const COMPUTER_ONLY = ["src/app/(app)/analysis/(desk)/", "src/lib/desk/", "src/components/desk"];

describe("the morning note and the phone never see money, business or goals (ADR-044)", () => {
  it("no code outside the computer-only folders reads a finance, business or goals table", () => {
    const offenders = walk("src").filter((f) => /\.(ts|tsx)$/.test(f) && !COMPUTER_ONLY.some((d) => f.startsWith(d)) && DESK_TABLES.test(read(f)));
    expect(offenders).toEqual([]);
  });
  it("the coach's input, its API and its prompt files import nothing computer-only", () => {
    const coachSide = [...walk("src/lib/coach"), ...walk("src/lib/analysis"), ...walk("src/app/api"), ...walk("src/lib/vault")].filter((f) => /\.(ts|tsx)$/.test(f));
    expect(coachSide.length).toBeGreaterThan(10);
    for (const f of coachSide) expect(read(f), f).not.toMatch(/@\/(lib|components)\/desk|desk-charts|desk-colors/);
  });
  it("the coach input has no money, business or quarterly-goal fields", () => {
    const c = buildCoach(base({ areas: [area("read")], checkins: tick("read", days) }));
    const keys = new Set<string>();
    const visit = (v: unknown) => { if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { keys.add(k); visit(x); } };
    visit(c);
    const bad = [...keys].filter((k) => /finance|budget|spend|income|balance|savings|net_?worth|business|revenue|profit|commission|tiktok|quarter/i.test(k));
    expect(bad).toEqual([]);
  });
  it("at runtime: the input the coach reads (trimmed) and the vault export carry no money, business or goals", () => {
    const c = buildCoach(base({ areas: [area("read")], checkins: tick("read", days) }));
    const input = compactCoachInput(c as unknown as Record<string, unknown>);
    expect(input).not.toHaveProperty("areas"); // the habits are in coach.habits once (ADR-038 cost)
    expect(JSON.stringify(input.unlocks)).not.toContain('"area:');
    const MONEY = /\b(finance|budget|spending|savings|net worth|business(es)?|revenue|profit|commission|tiktok|quarterly goal)\b/i;
    expect(JSON.stringify(input)).not.toMatch(MONEY);
    const files = renderVault({ generatedAt: `${THROUGH}T12:00:00Z`, analyses: [], memory: null, reviews: [], commitments: [], lifts: c.lifts, areas: c.areas, unlocks: c.unlocks });
    expect(Object.keys(files).length).toBeGreaterThan(0);
    for (const [name, body] of Object.entries(files)) expect(`${name}\n${body}`, name).not.toMatch(MONEY);
  });
  it("the note's Habits section lists only habits with news, and never a rate for a new habit (code writes it, ADR-090)", () => {
    const habit = (name: string, o: Partial<{ days: number; streak: number; best: number; missed7: number; days7: number; yesterday: string; news: boolean }>) =>
      ({ name, days: 20, streak: 3, best: 9, missed7: 1, days7: 7, yesterday: "done", news: false, ...o });
    const md = noteMd(composeBrief({ habits: { habits: [habit("Quiet", {}), habit("Protein 154 g", { days: 3, missed7: 2, days7: 3, yesterday: "not_done", news: true }),
      habit("Lights out", { missed7: 2, yesterday: "not_ticked", news: true })] } }, THROUGH, null));
    const sec = md.split("## Habits\n")[1].split("\n## ")[0];
    expect(sec).toBe("- Protein 154 g (day 3): missed 2 of 3 so far, yesterday not done.\n- Lights out: missed 2 of 7 this week, yesterday not ticked.\n");
    expect(sec).not.toMatch(/%|best|rate/i);
    const ins = read("analysis/INSTRUCTIONS.md");
    // Since ADR-098 the coach writes flags only; the note (and its Habits section) is code's.
    expect(ins).toContain("no note, no headline");
    expect(ins).not.toContain("`coach.areas`");
  });
  it("the coach's instructions forbid it, and the business review reaches only the computer", () => {
    const ins = read("analysis/INSTRUCTIONS.md");
    expect(ins).toMatch(/Never mention money, spending, savings, finance, a\s+business, its numbers or the\s+quarterly goals/);
    expect(read("analysis/PROMPT.md")).not.toMatch(/finance|business/i);
  });
});
