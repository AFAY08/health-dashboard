/**
 * A number input's valid values start at its `min` and go up by `step`: min="1" step="2.5" accepts
 * 1, 3.5, 6... and rejects 225, so the form can't be submitted (the Settings lift-goal weight box
 * did exactly that). Any input with both must have a min that is a multiple of its step, or step="any".
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? files(p) : p.endsWith(".tsx") ? [p] : [];
});

describe("number inputs", () => {
  it("never combine a min and a step that reject ordinary values", () => {
    const bad: string[] = [];
    for (const f of files("src")) {
      for (const m of readFileSync(f, "utf8").matchAll(/<input\b[^>]*type="number"[^>]*>/g)) {
        const tag = m[0];
        const min = /\bmin="(-?[\d.]+)"/.exec(tag), step = /\bstep="([\d.]+)"/.exec(tag);
        if (!min || !step) continue;                                  // no min (base 0 / value) or step="any"
        const ratio = Number(min[1]) / Number(step[1]);
        if (Math.abs(ratio - Math.round(ratio)) > 1e-9) bad.push(`${f}: ${tag.slice(0, 120)}`);
      }
    }
    expect(bad).toEqual([]);
  });
});

/**
 * Every dropdown and text box has a name a screen reader can say: an aria-label, or a wrapping <label> (or a page's Row, which is one).
 * The improvement pass of 2026-12-09 found nine on Settings → Training and the note box with none.
 */
describe("form fields", () => {
  it("every select and textarea is labelled", () => {
    const bad: string[] = [];
    for (const f of files("src")) {
      const src = readFileSync(f, "utf8");
      for (const m of src.matchAll(/<(select|textarea|AutoSelect)\b[^>]*>/g)) {
        const tag = m[0];
        if (!/\s\w+=/.test(tag)) continue;                             // "<select>" in a comment
        if (/\baria-label(ledby)?=/.test(tag) || /\{\.\.\.props\}/.test(tag)) continue;
        const before = src.slice(0, m.index);
        if (before.lastIndexOf("<label") > before.lastIndexOf("</label>")) continue;
        if (before.lastIndexOf("<Row label=") > before.lastIndexOf("</Row>")) continue; // Row renders a <label>
        bad.push(`${f}: ${tag.slice(0, 100)}`);
      }
    }
    expect(bad).toEqual([]);
  });
});

/** Touch screens get 44 px controls (Apple's minimum); the computer keeps its compact look. */
describe("touch targets", () => {
  it("buttons, tappable chips, range buttons and fold headers are 44 px on a touch screen", () => {
    const css = readFileSync("src/app/globals.css", "utf8");
    const block = /@media \(pointer: coarse\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
    for (const sel of [".btn", "button.chip", "a.chip", ".seg button", ".seg a", "details.disclosure > summary", "details.fold > summary", ".tap", ".input"]) {
      expect(block, sel).toMatch(new RegExp(`(^|\\n)\\s*${sel.replace(/[.>]/g, (c) => `\\${c}`)} \\{[^}]*min-height: 44px`));
    }
  });
});
