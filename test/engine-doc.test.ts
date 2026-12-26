/**
 * COACH_ENGINE.md (repo root) is generated from the detector registry and config.ts.
 * `npm run engine:doc` rewrites it; this test fails when the checked-in file is stale.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DETECTORS } from "@/lib/coach/detectors";
import { engineDoc } from "@/lib/coach/detectors/markdown";

const FILE = "COACH_ENGINE.md";

describe("COACH_ENGINE.md", () => {
  it("matches the detector registry and thresholds", () => {
    const doc = engineDoc(DETECTORS);
    if (process.env.ENGINE_DOC_WRITE) writeFileSync(FILE, doc);
    expect(readFileSync(FILE, "utf8")).toBe(doc);
  });
});
