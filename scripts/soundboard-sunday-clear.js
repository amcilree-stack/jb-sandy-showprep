#!/usr/bin/env node
"use strict";
/* Sunday clear: move Johnny pads on the Mon–Fri pages to Trash (kept 7 days, Restore works),
   except: Evergreen-tagged pads, pads moved off a weekday board, Jingle and holiday pages
   (never cleared), and pads whose air_date is after the most recent Friday — i.e. already
   placed for the coming week (e.g. Friday-afternoon cuts sitting on next Monday's page).
   Pads store air_date (YYYY-MM-DD); if missing it is inferred from filed/added + air_day.
   Also prunes Johnny clips that have been gone (trashed > 7 days) from data/soundboard.json + sb-audio/
   and deploys that cleanup via scripts/publish.sh.
   Usage: SITE_BASIC_AUTH_PASSWORD=... SHOWPREP_GITHUB_TOKEN=... node scripts/soundboard-sunday-clear.js [--dry-run] [--no-publish] */
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const ROOT = path.join(__dirname, "..");
const SITE = process.env.SOUNDBOARD_SITE || "https://howaboutodetosausage.com";
const DRY = process.argv.includes("--dry-run");
const PW = process.env.SITE_BASIC_AUTH_PASSWORD;
if (!PW) { console.error("SITE_BASIC_AUTH_PASSWORD is not set"); process.exit(2); }
const AUTH = "Basic " + Buffer.from("SausageLover:" + PW).toString("base64");
const WEEK = ["mon", "tue", "wed", "thu", "fri"];
const DAY = 864e5;
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

function ctTodayISO() {
  const p = {};
  new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date()).forEach((x) => { p[x.type] = x.value; });
  return p.year + "-" + p.month + "-" + p.day;
}
/* Most recently completed (or current, if today is Friday) Friday in CT. Sunday clear
   keeps weekday pads whose air_date is after this Friday (coming week). */
function mostRecentFriday(todayISO) {
  const [y, m, d] = todayISO.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dow = dt.getUTCDay(); // 0=Sun … 5=Fri
  const back = (dow + 2) % 7; // Sun=2, Mon=3, … Fri=0, Sat=1
  dt.setUTCDate(dt.getUTCDate() - back);
  return dt.toISOString().slice(0, 10);
}
function inferAirDate(c) {
  if (c.air_date) return c.air_date;
  const filed = c.filed || c.added;
  const day = c.air_day || (String(c.tag || "").startsWith("day-") ? c.tag.slice(4) : null);
  if (!filed || !WEEK.includes(day)) return filed || null;
  const [y, m, d] = String(filed).slice(0, 10).split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const want = WEEK.indexOf(day) + 1; // mon=1 … fri=5
  const delta = (want - dt.getUTCDay() + 7) % 7;
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}

(async () => {
  const st = await (await fetch(SITE + "/api/sb/state", { headers: { authorization: AUTH } })).json();
  const dataPath = path.join(ROOT, "data/soundboard.json");
  const data = JSON.parse(fs.readFileSync(dataPath, "utf8"));
  const friday = mostRecentFriday(ctTodayISO());
  console.log("sunday clear: keep weekday pads with air_date after", friday);
  let cleared = 0, kept = 0, pruned = 0;
  for (const c of data.clips.filter((x) => x.source_name === "Johnny")) {
    const o = st.overrides[c.id] || {};
    if (o.trashedAt || o.gone) continue;
    const tag = String(o.board || c.tag || "");
    if (tag === "jingle" || tag.startsWith("holiday-") || tag === "evergreen" || tag === "beds") { kept++; continue; }
    const board = o.board || (tag.startsWith("day-") ? tag.slice(4) : (WEEK.includes(tag) ? tag : null));
    if (!WEEK.includes(board)) { kept++; continue; } // Evergreen (button) or moved elsewhere
    const air = inferAirDate(c);
    if (air && air > friday) { kept++; console.log("  keep (coming week " + air + "):", c.title); continue; }
    cleared++;
    console.log("  → Trash:", c.title, air ? "(" + air + ")" : "");
    if (!DRY) {
      const r = await fetch(SITE + "/api/sb/clip/" + encodeURIComponent(c.id), { method: "POST", headers: { authorization: AUTH, "content-type": "application/json" }, body: JSON.stringify({ trash: true }) });
      if (!r.ok) { console.error("  ! failed:", c.id, r.status); process.exitCode = 1; }
    }
  }
  // prune Johnny clips whose 7 days in Trash are over
  data.clips = data.clips.filter((c) => {
    const o = st.overrides[c.id] || {};
    const over = c.source_name === "Johnny" && (o.gone || (o.trashedAt && Date.now() - o.trashedAt > 7 * DAY));
    if (over) { pruned++; if (!DRY && c.file && fs.existsSync(path.join(ROOT, c.file))) fs.rmSync(path.join(ROOT, c.file)); }
    return !over;
  });
  console.log(`sunday clear: ${cleared} Johnny pad(s) to Trash, ${kept} kept (Evergreen/moved), ${pruned} expired pruned${DRY ? " (dry run)" : ""}`);
  if (pruned && !DRY) {
    fs.writeFileSync(dataPath, JSON.stringify(data, null, 1) + "\n");
    if (!process.argv.includes("--no-publish")) spawnSync(path.join(__dirname, "publish.sh"), [], { stdio: "inherit", env: Object.assign({}, process.env, { SHOWPREP_COMMIT_MSG: `Soundboard Sunday clear: pruned ${pruned} expired Johnny clip(s)` }) });
  }
})();
