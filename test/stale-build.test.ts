import { describe, expect, it } from "vitest";
import { isStaleBuildError, reloadOnceForStaleBuild } from "@/lib/stale-build";

describe("stale build errors (a page left open across a deploy)", () => {
  it("recognizes the errors an old build hits after a deploy", () => {
    expect(isStaleBuildError(new Error('Failed to find Server Action "7f3a". This request might be from an older or newer deployment.'))).toBe(true);
    expect(isStaleBuildError(Object.assign(new Error("Loading chunk 812 failed."), { name: "ChunkLoadError" }))).toBe(true);
    expect(isStaleBuildError(new TypeError("Failed to fetch dynamically imported module: https://x/_next/static/chunks/a.js"))).toBe(true);
  });
  it("leaves real errors alone", () => {
    expect(isStaleBuildError(new Error("permission denied for table workout_sets"))).toBe(false);
    expect(isStaleBuildError(undefined)).toBe(false);
  });
  it("never reloads on the server", () => {
    expect(reloadOnceForStaleBuild(new Error("ChunkLoadError"))).toBe(false);
  });
});
