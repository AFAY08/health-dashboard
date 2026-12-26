// Submits real forms through the browser against the mock Supabase and checks where each lands.
// Writes are accepted and discarded by the mock, so this tests the action wiring, validation and redirects.
// Usage: node scripts/preview/actions-smoke.mjs [baseUrl]
import { createRequire } from "node:module";
import { authCookie } from "./session.mjs";
const { chromium, devices } = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://localhost:3200";
const TZ = "America/New_York";
const today = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const addDays = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

const browser = await chromium.launch();
const ctx = await browser.newContext();
await ctx.addCookies([authCookie]);
const page = await ctx.newPage();
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };
const settle = async () => { await page.waitForLoadState("networkidle"); await page.waitForTimeout(300); };
// After a submit, a server action's redirect lands a moment after the network goes idle: wait for
// the URL to change (up to 4 s; actions that stay on the same URL just use the full wait).
const afterSubmit = async (before) => { await page.waitForURL((u) => u.href !== before, { timeout: 4000 }).catch(() => {}); await settle(); };

// Day override
await page.goto(`${base}/day/${addDays(today, -3)}`); await settle();
{ const posted = page.waitForRequest((r) => r.method() === "POST", { timeout: 8000 }).then(() => true).catch(() => false);
  await page.selectOption("#ovr", "incomplete");
  check("day override saves on pick (no Save button)", await posted && (await page.locator("form:has(#ovr) button").count()) === 0); }
await settle();
check("day override stays on the day", page.url().endsWith(`/day/${addDays(today, -3)}`), page.url());

// Profile
await page.goto(`${base}/settings/profile`); await settle();
{ const before = page.url(); await page.click('main form button:has-text("Save")'); await afterSubmit(before); }
check("profile saves", page.url().endsWith("/settings/profile?saved=1"), page.url());
// Gym toggle (ADR-096): it stays on until switched back; switch back so the rest runs at college.
for (const [g, label] of [["home", "Home gym"], ["college", "College gym"]]) {
  { const before = page.url(); await page.click(`#gym button:has-text("${label}")`); await afterSubmit(before); }
  check(`gym toggle switches to ${g}`, page.url().includes("gym=1") && (await page.getAttribute(`#gym button:has-text("${label}")`, "aria-pressed")) === "true"
    && (await page.innerText("#gym")).includes(`Switched to the ${g} gym.`), page.url());
}

// Goals: save main goal
await page.goto(`${base}/settings`); await settle();
{ const before = page.url(); await page.click('button:has-text("Save goals")'); await afterSubmit(before); }
check("goals save", page.url().endsWith("/settings?saved=1"), page.url());

// Data quality: flag the weigh-in on a day page
await page.goto(`${base}/day/${addDays(today, -2)}`); await settle();
await page.selectOption('select[name=target]', { label: "Weigh-in" });
await page.selectOption('select[name=kind]', "bad_reading");
await page.selectOption('select[name=effect]', "exclude");
{ const before = page.url(); await page.click('button:has-text("Flag it")'); await afterSubmit(before); }
check("flag from a day page", page.url().includes(`/day/${addDays(today, -2)}?flagged=1`), page.url());

// Workout logger (Log > Workout): start, save a set, RIR required, edit a set, draft survives a reload,
// duplicate refused, finish, then the session shows on the day page; delete it.
page.on("dialog", (d) => d.accept());
const setRow = (ex, n) => page.locator(`[aria-label="${ex} set ${n} weight"]`);
const savedMark = (ex, n) => page.locator(`div:has(> div > [aria-label="${ex} set ${n} weight"]) [aria-label=Saved]`);
const autosaved = async (ex, n) => { await savedMark(ex, n).waitFor({ timeout: 5000 }).catch(() => {}); return (await savedMark(ex, n).count()) === 1; };
await page.goto(`${base}/log/workout`); await settle();
if (await page.locator('button:has-text("Delete session")').count()) {  // an open session left by an earlier run
  await page.click("summary:has-text('Session')"); await page.click('button:has-text("Delete session")'); await settle();
}
await page.locator('label:has(input[name=day_name][value=Anterior])').click();
{ const before = page.url(); await page.click('form button:has-text("Start")'); await afterSubmit(before); }
const sid = new URL(page.url()).searchParams.get("session");
check("start a workout opens the session", !!sid && page.url().includes("started=1") && (await page.innerText("main")).includes("Bench"), page.url());
check("the card is the name and the Try line, nothing else (ADR-098)", /Bench\s*Try:/.test(await page.innerText("main")) && !(await page.innerText("main")).includes("Usual rest"));
check("sets start from last time's weight and reps", (await page.inputValue('[aria-label="Bench set 1 weight"]')) !== "" && (await page.inputValue('[aria-label="Bench set 1 RIR"]')) === "");
check("no workout clock, rest timer, warmups or notes", (await page.locator('button:has-text("rest"), [aria-label$="rest minutes"], [aria-label$="note"]').count()) === 0 && !(await page.innerText("main")).includes("Warmups"));
await page.waitForSelector('[aria-label="Bench set 1 weight"]');
await setRow("Bench", 1).fill("190"); await page.fill('[aria-label="Bench set 1 reps"]', "5"); await page.fill('[aria-label="Bench set 1 RIR"]', "1.5");
check("no Save buttons: a complete set saves itself", (await page.locator('section.card button:text-is("Save")').count()) === 0 && await autosaved("Bench", 1));
await setRow("Bench", 2).fill("190"); await page.fill('[aria-label="Bench set 2 reps"]', "4"); await page.fill('[aria-label="Bench set 2 RIR"]', "");
await page.waitForTimeout(1500);
check("a working set without RIR doesn't save and says what's missing", (await savedMark("Bench", 2).count()) === 0 && (await page.innerText("main")).includes("RIR?"));
await page.click('button:has-text("Submit workout")'); await page.waitForTimeout(500);
check("Submit refuses a half-typed set", (await page.innerText("main")).includes("Finish or clear: Bench set 2"));
await page.fill('[aria-label="Bench set 1 reps"]', "6");
check("editing a saved set saves it again", await (async () => { await page.waitForTimeout(1800); return (await savedMark("Bench", 1).count()) === 1; })());
await page.fill('[aria-label="Bench set 2 weight"]', "187.5");
await page.reload(); await settle(); await page.waitForSelector('[aria-label="Bench set 1 weight"]');
check("edited set kept after reload", (await page.inputValue('[aria-label="Bench set 1 reps"]')) === "6");
check("unsaved typing survives a reload (draft)", (await page.inputValue('[aria-label="Bench set 2 weight"]')) === "187.5");
await page.goto(`${base}/log/workout?list=1`); await settle();
await page.locator('label:has(input[name=day_name][value=Posterior])').click();
await page.fill("input[name=day]", addDays(today, -1));
{ const before = page.url(); await page.click('form button:has-text("Start")'); await afterSubmit(before); }
check("a second open session is refused", page.url().includes("error=") && (await page.innerText("main")).includes("Finish or delete the open Anterior session first"), page.url());
await page.goto(`${base}/log/workout`); await settle(); await page.waitForSelector('button:has-text("Submit workout")');
// Skip an exercise with a reason, then undo and skip again.
const squatCard = page.locator("section.card", { has: page.locator("h2", { hasText: /^Barbell Squat/ }) });
await squatCard.locator("summary:has-text('More')").click();
await squatCard.locator('button:text-is("Skip")').click();
await squatCard.getByLabel("Why skip Barbell Squat").fill("knee felt off");
await squatCard.locator('button:has-text("Mark skipped")').click(); await settle();
// The card re-renders when the action's refresh lands, which can be after the network goes idle: wait for it (up to 5 s).
await squatCard.getByText("knee felt off").waitFor({ timeout: 5000 }).catch(() => {});
check("skip an exercise with a reason", (await squatCard.innerText()).includes("Skipped") && (await squatCard.innerText()).includes("knee felt off"));
await page.fill('[aria-label="Bench set 2 RIR"]', "1");
{ const before = page.url(); await page.click('button:has-text("Submit workout")'); await afterSubmit(before); }
check("submit the workout", page.url().includes(`session=${sid}`) && page.url().includes("finished=1"), page.url());
check("submit shows the Finished. summary", (await page.innerText("main")).includes("Finished."));
await page.goto(`${base}/day/${today}`); await settle();
check("finished session is on the day page", /Training session[\s\S]*Bench[\s\S]*190/.test(await page.innerText("main")));
check("skipped exercise shows on the day page", (await page.innerText("main")).includes("Skipped: Barbell Squat (knee felt off)"));
check("the day page names the session's gym", (await page.innerText("main")).includes("College gym"));
// A session's gym can be fixed afterwards, like its date (ADR-096).
await page.goto(`${base}/log/workout?session=${sid}`); await settle();
await page.click("summary:has-text('Session')");
await page.selectOption("select[name=gym]", "home");
{ const before = page.url(); await page.click('form:has(select[name=gym]) button:has-text("Save")'); await afterSubmit(before); }
check("a session's gym can be changed", (await page.innerText("header")).includes("Home gym"), page.url());
await page.goto(`${base}/log/workout?session=${sid}`); await settle();
await page.click("summary:has-text('Session')");
{ const before = page.url(); await page.click('button:has-text("Delete session")'); await afterSubmit(before); }
check("delete a session", page.url().endsWith("/log/workout?deleted=1"), page.url());


// Exercise notes (Settings > Training program > Exercises).
await page.goto(`${base}/settings/training/exercises?exercise=Barbell%20Squat`); await settle();
await page.fill("textarea[name=how_i_do_it]", "High bar, heels down, pause at depth.");
{ const before = page.url(); await page.click('form:has(textarea[name=how_i_do_it]) button:has-text("Save")'); await afterSubmit(before); }
check("exercise notes save", page.url().includes("saved=1") && (await page.inputValue("textarea[name=how_i_do_it]")).includes("High bar"), page.url());
// Different machine at home (ADR-096): untick a ticked lift, save, it stays unticked; tick it back.
{ const box = page.locator("#machines input[type=checkbox]:checked").first(); const name = await box.getAttribute("value");
  for (const [tick, want] of [[false, false], [true, true]]) {
    await page.locator(`#machines input[type=checkbox][value="${name}"]`).setChecked(tick);
    { const before = page.url(); await page.click('#machines button:has-text("Save")'); await afterSubmit(before); }
    check(`home machine checkbox ${tick ? "ticks" : "unticks"} ${name}`, page.url().includes("machines=1")
      && (await page.locator(`#machines input[type=checkbox][value="${name}"]`).isChecked()) === want, page.url());
  } }


// Program editor (Settings > Training program > Program): edit, save as a new version; new
// sessions use it.
await page.goto(`${base}/settings/training/program`); await settle();
const versionsBefore = await page.locator("details:has(summary:has-text('Earlier versions')) li").count();
await page.fill('[aria-label="Anterior Bench sets"]', "3");
await page.fill('[aria-label="Posterior Lat Pulldown sets"]', "4");
await page.click('[aria-label="Move Cable Lateral Raise up"]');
await page.fill('[aria-label="Anterior Barbell Squat setup"]', "Wide, toes out · (6)");
check("edited setup offers a real-change box, ticked", await page.isChecked('[aria-label="Anterior Barbell Squat real setup change"]'));
const summary = await page.innerText("main");
check("program changes are listed before saving", summary.includes("Anterior: Bench 2 → 3 sets") && summary.includes("Anterior: new order Bench, Cable Lateral Raise, Barbell Squat"));
{ const before = page.url(); await page.click('button:has-text("Save as new version")'); await afterSubmit(before); }
check("program saves as a new version", page.url().endsWith("/settings/training/program?saved=1") && (await page.innerText("main")).includes("edited here")
  && (await page.locator("details:has(summary:has-text('Earlier versions')) li").count()) === versionsBefore + 1, page.url());
check("saved program shows the edit", (await page.inputValue('[aria-label="Anterior Bench sets"]')) === "3");
await page.goto(`${base}/log/workout`); await settle();
await page.locator('label:has(input[name=day_name][value=Anterior])').click();
{ const before = page.url(); await page.click('form button:has-text("Start")'); await afterSubmit(before); }
await page.waitForSelector('[aria-label="Bench set 3 weight"]', { timeout: 8000 }).catch(() => {});
const order = await page.locator("main h2").allInnerTexts();
check("a new workout uses the edited program", (await page.locator('[aria-label="Bench set 3 weight"]').count()) === 1
  && order.indexOf("Cable Lateral Raise") < order.indexOf("Barbell Squat"), order.join(", "));
await page.click("summary:has-text('Session')");
{ const before = page.url(); await page.click('button:has-text("Delete session")'); await afterSubmit(before); }
await page.goto(`${base}/settings/training`); await settle();
check("ledger and exercises pages sit beside the program editor", (await page.locator('nav[aria-label="Training program"] a').allInnerTexts()).join("|") === "Program|Exercises|Ledger & changes");


// Phone width: nothing may widen the page (iOS zooms the whole page out when something does).
{ const phone = await browser.newContext({ ...devices["iPhone 13"] }); await phone.addCookies([authCookie]); const p = await phone.newPage();
  for (const path of ["/", "/analysis", "/analysis?lift=Bench", "/analysis/health", "/log/workout", "/settings", "/settings/training", "/settings/system"]) {
    await p.goto(`${base}${path}`, { waitUntil: "networkidle" });
    const w = await p.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
    check(`${path} fits a phone screen`, w[0] <= w[1], `${w[0]}px wide on a ${w[1]}px screen`);
  }
  await phone.close(); }

await browser.close();
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
