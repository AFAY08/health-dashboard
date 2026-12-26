#!/usr/bin/env node
/**
 * The exact text of the scheduled task "Daily health analysis" prompt, generated from analysis/PROMPT.md
 * (never hand-edit the stored prompt: edit PROMPT.md, then paste THIS output).
 *   node scripts/coach/stored-prompt.mjs            -> prints the prompt
 *   node scripts/coach/stored-prompt.mjs --check <stored.txt>   -> exits 1 if a saved copy differs
 * Updating the live task: list_triggers (find "Daily health analysis"), then update_trigger with this
 * text as `prompt`. Afterwards list_triggers again and confirm the stored prompt equals this output.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SOURCE_NOTE = "(Source of these instructions: analysis/PROMPT.md in the health-dashboard repo.)";

export function storedPrompt(promptMd) {
  const parts = promptMd.split("\n---\n\n");
  if (parts.length < 2) throw new Error("analysis/PROMPT.md: the header must end with a line containing only ---");
  const body = parts.slice(1).join("\n---\n\n");
  const opening = "You are the strength coach for one lifter. Goal:";
  if (!body.includes(opening)) throw new Error(`analysis/PROMPT.md: expected the text "${opening}"`);
  return body.replace(opening, `You are the strength coach for one lifter. ${SOURCE_NOTE} Goal:`).replace(/\n+$/, "");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = storedPrompt(readFileSync(new URL("../../analysis/PROMPT.md", import.meta.url), "utf8"));
  const i = process.argv.indexOf("--check");
  if (i > 0) {
    const saved = readFileSync(process.argv[i + 1], "utf8").replace(/\n+$/, "");
    if (saved !== out) { console.error("The saved prompt differs from analysis/PROMPT.md: update the scheduled task."); process.exit(1); }
    console.log("The saved prompt matches analysis/PROMPT.md.");
  } else process.stdout.write(out + "\n");
}
