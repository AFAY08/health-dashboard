import "server-only";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The coach's long run instructions (Step 1 onward). The scheduled task prompt is only the short stub. */
export const INSTRUCTIONS_FILE = "analysis/INSTRUCTIONS.md";

/** The instructions text and a short fingerprint of it (so a run can say which version it followed). */
export function loadInstructions(root = process.cwd()): { text: string; version: string } {
  const text = readFileSync(join(root, INSTRUCTIONS_FILE), "utf8");
  if (!text.trim()) throw new Error(`${INSTRUCTIONS_FILE} is empty`);
  return { text, version: createHash("sha256").update(text).digest("hex").slice(0, 12) };
}
