import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { crc32, zipFiles } from "../src/lib/vault/zip";

describe("zip", () => {
  it("crc32 matches the standard check value", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });
  it("produces an archive a standard unzip reads back exactly", () => {
    const files = { "Coach/Coach Home.md": "# Home\n→ [[2026-11-27]] · ⚑\n", "Project/10-Architecture/AI Coach.md": "x".repeat(5000) };
    const dir = mkdtempSync(join(tmpdir(), "vz-"));
    const zip = join(dir, "v.zip");
    writeFileSync(zip, zipFiles(files));
    const out = execFileSync("python3", ["-I", "-c",
      "import json,sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(json.dumps({n: z.read(n).decode('utf-8') for n in z.namelist()}))", zip]).toString();
    expect(JSON.parse(out)).toEqual(files);
  });
});
