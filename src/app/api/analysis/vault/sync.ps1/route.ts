import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * GET /api/analysis/vault/sync.ps1: the Windows vault sync script. Public on purpose (it holds
 * no secret; the read-only key is passed on the command line once and stored encrypted on the PC).
 */
export function GET() {
  const script = readFileSync(join(process.cwd(), "scripts/obsidian/coach-sync.ps1"), "utf8");
  // CRLF and a BOM so Windows PowerShell 5.1 reads it as UTF-8.
  return new Response("﻿" + script.replace(/\r?\n/g, "\r\n"), {
    headers: { "content-type": "text/plain; charset=utf-8", "content-disposition": 'inline; filename="coach-sync.ps1"', "cache-control": "no-store" },
  });
}
