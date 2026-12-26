// Database requests per page load against the mock Supabase (auth calls, RPCs, table reads).
// Usage: node scripts/preview/query-count.mjs [baseUrl]   (the mock must be running on :54321)
import { authCookie } from "./session.mjs";

const base = process.argv[2] ?? "http://localhost:3200";
const mock = "http://localhost:54321";
const routes = ["/", "/analysis", "/analysis/health", "/log/workout", "/settings", "/settings/profile"];
const cookie = `${authCookie.name}=${authCookie.value}`;
const rows = [];
for (const r of routes) {
  await fetch(base + r, { headers: { cookie } }).then((x) => x.text()); // warm (compile in dev)
  await fetch(`${mock}/__reset`);
  await fetch(base + r, { headers: { cookie } }).then((x) => x.text());
  await new Promise((ok) => setTimeout(ok, 200));
  const c = await (await fetch(`${mock}/__stats`)).json();
  rows.push({ route: r, auth: c.auth ?? 0, rpc: c.rpc ?? 0, table: c.table ?? 0, total: (c.auth ?? 0) + (c.rpc ?? 0) + (c.table ?? 0) });
}
console.table(rows);
console.log(JSON.stringify(rows));
