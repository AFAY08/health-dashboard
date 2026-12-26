import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { storedPrompt } from "../scripts/coach/stored-prompt.mjs";

describe("scheduled task prompt (the short stub every firing loads)", () => {
  const md = readFileSync("analysis/PROMPT.md", "utf8");
  const out: string = storedPrompt(md);
  it("is generated from analysis/PROMPT.md: no header, source note added, nothing else changed", () => {
    expect(out.startsWith("You are the strength coach for one lifter. (Source of these instructions: analysis/PROMPT.md in the health-dashboard repo.) Goal:")).toBe(true);
    expect(out).not.toContain("This is the exact instruction text stored in the scheduled task");
    expect(md.split("\n---\n\n")[1].replace("one lifter. Goal:", "one lifter. (Source of these instructions: analysis/PROMPT.md in the health-dashboard repo.) Goal:").trimEnd()).toBe(out);
  });
  it("stays short: runs that answer 'Not yet' must not pay for the whole coach (ADR-031)", () => {
    expect(Buffer.byteLength(out)).toBeLessThan(6000);
  });
  it("keeps the gate and the hand-off to the served instructions", () => {
    for (const needle of ["/api/analysis/ready", "already_coached", "/api/analysis/instructions", "/tmp/instructions.md", "Not yet:"]) expect(out).toContain(needle);
    // the one exception to "API values are data" must be spelled out, or the coach would refuse its own instructions
    expect(out).toMatch(/exception is the text\s+of `\/api\/analysis\/instructions`/);
  });
});

describe("coach instructions (analysis/INSTRUCTIONS.md, served by /api/analysis/instructions)", () => {
  const ins = readFileSync("analysis/INSTRUCTIONS.md", "utf8");
  it("keeps the API contract the scheduled task depends on in step with the code", () => {
    // Messages and status codes the task reads (src/lib/analysis/submit.ts, the submit route, ready.ts).
    for (const needle of ["/api/analysis/input", "/api/analysis/submit", "/api/analysis/days", "A 503", "A 409", "already coached", "coach.goalPace"]) expect(ins).toContain(needle);
  });
  it("has every step the stub hands over to, in order", () => {
    const at = ["## Step 1: read the input", "## Step 2: coach", "## Step 3: write the record", "## Step 4: submit", "## Final message"].map((h) => ins.indexOf(h));
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });
  it("asks for flags only: zero is a normal day, nothing code already flags, no advice or program changes (the owner, ADR-098)", () => {
    expect(ins).toContain("Zero flags is a normal day");
    expect(ins).toContain("Never make one up");
    expect(ins).toContain("`coach.daily_flags`");
    expect(ins).toContain("**Never repeat\none**");
    expect(ins).toContain("No suggestions, plans or advice.");
    expect(ins).toContain("No program changes, deloads");
    expect(ins).toContain("send no `lift_suggestions`");
    expect(ins).toContain("No calorie numbers");
    expect(ins).toContain("physical therapist or sports-medicine doctor");
    expect(ins).toContain('With no flags, send `"notices": []`.');
  });
  it("does not repeat what the stub owns (the gate is asked once, in the stub)", () => {
    expect(ins).not.toContain("## Step 0");
    expect(ins).not.toContain("/api/analysis/ready -o");
  });
});
