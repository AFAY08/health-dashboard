import crypto from "node:crypto";
// A tiny fake of the Supabase REST + Auth APIs for previewing the dashboard locally with synthetic data.
// Usage: node scripts/preview/mock-supabase.mjs   (listens on :54321)
import http from "node:http";
import { addWorkoutFixtures } from "./fixtures-workout.mjs";
import { rpcs, tables } from "./fixtures.mjs";

addWorkoutFixtures(tables, rpcs);

const USER = { id: "00000000-0000-4000-8000-0000000000aa", aud: "authenticated", role: "authenticated", email: "owner@example.com",
  app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };

function applyFilters(rows, params) {
  let out = [...rows];
  for (const [key, raw] of params) {
    if (["select", "order", "limit", "offset"].includes(key)) continue;
    const m = /^(not\.)?(eq|neq|gt|gte|lt|lte|in|is|like|ilike)\.(.*)$/.exec(raw);
    if (!m) continue;
    const [, not, op, val] = m;
    const test = (v) => {
      switch (op) {
        case "eq": return String(v) === val;
        case "neq": return String(v) !== val;
        case "gt": return v > val || Number(v) > Number(val);
        case "gte": return String(v) >= val;
        case "lt": return String(v) < val;
        case "lte": return String(v) <= val;
        case "in": return val.replace(/^\(|\)$/g, "").split(",").map((s) => s.replace(/^"|"$/g, "")).includes(String(v));
        case "is": return val === "null" ? v === null || v === undefined : String(v) === val;
        default: return true;
      }
    };
    out = out.filter((r) => (not ? !test(r[key]) : test(r[key])));
  }
  const order = params.get("order");
  if (order) {
    const keys = order.split(",").map((o) => o.split("."));
    out.sort((a, b) => {
      for (const [k, dir] of keys) {
        if (a[k] === b[k]) continue;
        const c = a[k] > b[k] ? 1 : -1;
        return dir === "desc" ? -c : c;
      }
      return 0;
    });
  }
  const limit = params.get("limit"), offset = Number(params.get("offset") ?? 0);
  return limit ? out.slice(offset, offset + Number(limit)) : out.slice(offset);
}

// GET /__stats returns request counts since the last GET /__reset (used to measure queries per page).
// MOCK_LATENCY_MS delays every database request (not /__stats), to see query waterfalls the way
// production's Vercel-to-Supabase round trips show them: a page whose time grows with N sequential reads.
let counts = {};
const LATENCY = Number(process.env.MOCK_LATENCY_MS ?? 0);
http.createServer((req, res) => {
  if (LATENCY > 0 && !req.url.startsWith("/__")) setTimeout(() => handle(req, res), LATENCY);
  else handle(req, res);
}).listen(54321, () => console.log(`mock supabase on :54321${LATENCY ? ` (+${LATENCY} ms per request)` : ""}`));

function handle(req, res) {
  const url = new URL(req.url, "http://localhost");
  if (process.env.MOCK_TRACE && !url.pathname.startsWith("/__")) console.log(Date.now() % 100000, req.method, url.pathname, url.search.slice(0, 80));
  if (url.pathname === "/__reset") { counts = {}; res.end("{}"); return; }
  if (url.pathname === "/__stats") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(counts)); return; }
  const key = url.pathname.startsWith("/auth/") ? "auth" : url.pathname.includes("/rpc/") ? "rpc" : "table";
  counts[key] = (counts[key] ?? 0) + 1;
  const send = (status, body, headers = {}) => {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(body === undefined ? "" : JSON.stringify(body));
  };
  if (url.pathname === "/auth/v1/user") return send(200, USER);
  if (url.pathname.startsWith("/auth/v1/")) return send(200, {});
  const rpc = /^\/rest\/v1\/rpc\/(\w+)$/.exec(url.pathname);
  if (rpc) {
    const fn = rpcs[rpc[1]];
    if (typeof fn !== "function") return send(200, rpc[1] in rpcs ? fn : null);
    // Stateful RPCs (fixtures-workout.mjs): called with the JSON body; a thrown Error is a Postgres raise.
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      try { send(200, fn(body ? JSON.parse(body) : {})); } catch (e) { send(400, { code: "P0001", message: e.message, details: null, hint: null }); }
    });
    return;
  }
  const t = /^\/rest\/v1\/(\w+)$/.exec(url.pathname);
  if (!t) return send(404, { message: "not found" });
  // Notes are stateful (insert / update by id), so the Today edit/delete smoke test can see its writes.
  if (t[1] === "journal_entries" && (req.method === "POST" || req.method === "PATCH")) {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const rows = tables.journal_entries ??= [];
      const b = body ? JSON.parse(body) : {};
      if (req.method === "POST") rows.unshift(...[b].flat().map((r) => ({ deleted_at: null, created_at: new Date().toISOString(), read_by_analysis_id: null, read_at: null, edited_after_read: false, ...r })));
      else for (const r of applyFilters(rows, url.searchParams)) Object.assign(r, b);
      send(201, []);
    });
    return;
  }
  // "Knew this" marks are stateful (upsert by flag_key, delete), so the smoke test can see a flag go quiet.
  if (t[1] === "coach_flag_known" && (req.method === "POST" || req.method === "DELETE")) {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const rows = tables.coach_flag_known ??= [];
      if (req.method === "POST") for (const r of [body ? JSON.parse(body) : {}].flat()) {
        const i = rows.findIndex((x) => x.flag_key === r.flag_key);
        if (i >= 0) rows[i] = { ...rows[i], ...r }; else rows.push(r);
      } else for (const r of applyFilters(rows, url.searchParams)) rows.splice(rows.indexOf(r), 1);
      send(201, []);
    });
    return;
  }
  // Finance monthly limits are stateful (upsert by category, delete), so the smoke test can see a limit saved.
  if (t[1] === "finance_budgets" && (req.method === "POST" || req.method === "DELETE")) {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const rows = tables.finance_budgets ??= [];
      if (req.method === "POST") for (const r of [body ? JSON.parse(body) : {}].flat()) {
        const i = rows.findIndex((x) => x.category === r.category);
        if (i >= 0) rows[i] = { ...rows[i], ...r }; else rows.push(r);
      } else for (const r of applyFilters(rows, url.searchParams)) rows.splice(rows.indexOf(r), 1);
      send(201, []);
    });
    return;
  }
  // Business, goals and habit (life_areas, ADR-048: max three running) tables are stateful (insert with a new id, upsert snapshots by post and age, update, delete),
  // so the smoke test can add a business, a post, its numbers, an idea and a goal and see each one.
  const KEYS = { tiktok_snapshots: ["post_id", "age"], finance_settings: ["id"] };
  // Column defaults the real tables apply on insert.
  const DEFAULTS = { life_areas: { description: "", kind: "check", cadence: "daily", active: true, sort: 0, auto: null, improves: null, test_start: null, test_days: 14, verdict: null, verdict_on: null, unit: null, target: null } };
  if (["businesses", "business_entries", "tiktok_posts", "tiktok_snapshots", "business_ideas", "business_idea_steps", "life_goals", "life_areas", "finance_bills", "finance_settings", "coach_goals", "coach_target_reviews", "calendar_keys", "business_timer_runs"].includes(t[1]) && req.method !== "GET" && req.method !== "HEAD") {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const rows = tables[t[1]] ??= [];
      const b = body ? JSON.parse(body) : {};
      let out = [];
      if (req.method === "POST") for (const r of [b].flat()) {
        const key = KEYS[t[1]];
        const i = key ? rows.findIndex((x) => key.every((k) => x[k] === r[k])) : -1;
        if (i >= 0) { rows[i] = { ...rows[i], ...r }; out.push(rows[i]); continue; }
        const row = { ...(key ? {} : { id: crypto.randomUUID() }), created_at: new Date().toISOString(), ...DEFAULTS[t[1]],
          ...(t[1] === "business_timer_runs" ? { started_at: new Date().toISOString(), stopped_at: null } : {}), ...r };
        rows.push(row); out.push(row);
      } else if (req.method === "PATCH") for (const r of applyFilters(rows, url.searchParams)) { Object.assign(r, b); out.push(r); }
      else for (const r of applyFilters(rows, url.searchParams)) { rows.splice(rows.indexOf(r), 1); out.push(r); }
      if ((req.headers.accept ?? "").includes("vnd.pgrst.object")) return send(201, out[0] ?? null);
      send(201, out);
    });
    return;
  }
  if (req.method !== "GET" && req.method !== "HEAD") return send(201, []);
  const rows = applyFilters(tables[t[1]] ?? [], url.searchParams);
  const headers = { "content-range": `0-${Math.max(rows.length - 1, 0)}/${rows.length}` };
  if (req.method === "HEAD") return send(200, undefined, headers);
  if ((req.headers.accept ?? "").includes("vnd.pgrst.object")) {
    return rows.length ? send(200, rows[0], headers) : send(406, { code: "PGRST116", message: "0 rows", details: "The result contains 0 rows" });
  }
  send(200, rows, headers);
}
