#!/usr/bin/env node
// Scaffolds a new dashboard page the way every page here is built:
//   node scripts/new-page.mjs /log/finance "Finance" "Spending by month against the budget."
// Writes src/app/(app)<path>/page.tsx (SectionPage frame, owner client, a lenient loader) and
// src/lib/queries/<name>.ts, then prints what's left to wire up. It never overwrites a file.
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const [route, title, what] = args;
if (!route?.startsWith("/") || !title || !what) {
  console.error('Usage: node scripts/new-page.mjs <path> "<Title>" "<what it is for, one line>"');
  process.exit(1);
}
const slug = route.split("/").filter(Boolean).pop();
const Name = slug.replace(/(^|[-_])(\w)/g, (_, __, c) => c.toUpperCase());
// The computer-only variant (--computer-only, ADR-040) was retired with the Finance, Business and Goals
// pages (ADR-098).
const pageFile = path.join("src/app/(app)", route, "page.tsx");
const queryFile = path.join("src/lib/queries", `${slug}.ts`);
for (const f of [pageFile, queryFile]) if (fs.existsSync(f)) { console.error(`${f} exists; not overwriting.`); process.exit(1); }

const page = `import { Card, Empty } from "@/components/ui";
import { SectionPage } from "@/components/section-page";
import { requireOwner } from "@/lib/supabase/server";
import { load${Name} } from "@/lib/queries/${slug}";

/** ${title}: ${what} */
export default async function ${Name}Page() {
  const { supabase } = await requireOwner();
  const rows = await load${Name}(supabase);
  return (
    <SectionPage path="${route}" title="${title}" subtitle="${what}">
      <Card title="${title}">
        {rows.length ? (
          <ul className="flex flex-col divide-y divide-[var(--border)] text-sm">
            {rows.map((r) => <li key={r.id} className="py-2.5">{r.id}</li>)}
          </ul>
        ) : <Empty>Nothing yet.</Empty>}
      </Card>
    </SectionPage>
  );
}
`;
const query = `import "server-only";
import { cache } from "react";
import type { Db } from "../db";

export interface ${Name}Row { id: string }

/**
 * ${title}'s data, read as the signed-in owner (RLS). Cached per request. A failed read is logged
 * and the page shows what it has (the dashboard degrades; only code that writes fails closed).
 * Add every new table or RPC to scripts/db/owner-access.test.sql.
 */
export const load${Name} = cache(async (db: Db): Promise<${Name}Row[]> => {
  void db; // replace with: const { data, error } = await db.from("<table>").select("id").order("id");
  const data: ${Name}Row[] = [], error = null as { message: string } | null;
  if (error) console.error("${slug}:", error.message);
  return data;
});
`;
fs.mkdirSync(path.dirname(pageFile), { recursive: true });
fs.writeFileSync(pageFile, page);
fs.writeFileSync(queryFile, query);
console.log(`Wrote ${pageFile}\nWrote ${queryFile}\n
Still to do (Adding a Feature, Finish checklist):
 1. src/lib/nav.ts: add { href: "${route}", label: "${title}", what: "${what}" } to its section's tabs
    (a new section: add one to SECTIONS, with an icon, match prefix and tabs).
 2. vault/10-Architecture/App Behavior.md: list the page (test/docs.test.ts fails until you do).
 3. The loader: real table reads; new tables need a migration, RLS, and scripts/db/owner-access.test.sql.
 4. Changelog + Session Log; npm run verify; npm run preview:snapshot.`);
