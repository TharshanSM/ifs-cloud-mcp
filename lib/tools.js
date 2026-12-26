"use strict";
// The tools: read an IFS Cloud environment's configuration (events, custom
// fields, Quick Reports, lobbies, IFS's data dictionary, any projection read,
// SQL) and make a few writes (events with an Execute Online SQL action, a
// changed action, custom fields, Quick Reports, lobby pages). Every write is
// a dry run unless apply is true. PROD is refused before anything is sent
// (hosts.js), unless config.json allows it - and then it is only read: every
// write refuses it in preflight, before it plans anything (Run refuses it too,
// and client.js sends it nothing but reads and the scratch report's saves). The call sequences are the ones IFS's own pages make, checked
// against the 25.1.3 projections; where one is not proven live, the tool says
// so in its answer.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { call, errText, q, key, filter, SHOWN } = require("./client");
const compat = require("./compat");
const { HIDDEN, kindOf, holds, valuesOf, hide, isHidden, hideIn, nameIsSecret } = require("./secrets");
const { clientStruct, redirectUri, DEFAULT_CLIENT, DEFAULT_PORT } = require("./auth");

const MAX_TEXT = 14000;

// ------------------------------------------------------------------ helpers
const rowsOf = (r) => (r && r.body && Array.isArray(r.body.value) ? r.body.value : []);
const clean = (row) => {
  const o = {};
  for (const k of Object.keys(row || {})) {
    if (k[0] === "@" || row[k] == null || row[k] === "") continue;
    o[k] = row[k];
  }
  return o;
};
const val = (v) => (typeof v === "boolean" ? (v ? "yes" : "no") : typeof v === "object" ? JSON.stringify(v) : String(v));
const one = (s, max) => { s = String(s == null ? "" : s).replace(/\s+/g, " ").trim(); return max && s.length > max ? s.slice(0, max) + " …" : s; };

function table(rows, cols) {
  if (!rows.length) return [];
  const w = cols.map((c) => Math.min(48, Math.max(c.length, ...rows.map((r) => one(val(r[c] == null ? "" : r[c])).length))));
  const line = (cells) => "  " + cells.map((c, i) => (i === cells.length - 1 ? c : c.padEnd(w[i]))).join("  ").replace(/\s+$/, "");
  return [line(cols)].concat(rows.map((r) => line(cols.map((c, i) => one(r[c] == null ? "" : val(r[c]), w[i])))));
}

function fields(row, skip) {
  const out = [];
  const c = clean(row);
  for (const k of Object.keys(c)) {
    if (skip && skip.indexOf(k) >= 0) continue;
    if (c[k] === false) continue; // flags that are off are noise in a detail view
    const v = val(c[k]);
    if (v.length > 160 || /\n/.test(v)) out.push("  " + k + ":\n" + v.split(/\r?\n/).map((l) => "    " + l).join("\n").slice(0, 6000));
    else out.push("  " + k + ": " + v);
  }
  return out;
}

function cap(text) {
  if (text.length <= MAX_TEXT) return text;
  return text.slice(0, MAX_TEXT) + "\n… cut at " + MAX_TEXT + " of " + text.length + " characters - narrow the question.";
}

async function get(s, path) {
  const r = await call(s, { method: "GET", path });
  if (!r.ok) throw new Error(errText(r));
  return r;
}

function head(s) {
  const t = s.tok;
  return "[" + s.env.name + " · " + s.env.host + (t ? " · " + t.user : "") + (s.env.prod ? " · production, read only" : "") + "]";
}

const hhmm = (ms) => { const d = new Date(ms); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };

// The staging key a "stage" step answered with; a dry run shows where it comes from.
function objkeyOf(run, st) {
  if (!run.apply) return "<Objkey from step " + run.n + ">";
  const k = st && st.body && st.body.Objkey;
  if (!k) { run.note("IFS staged it but returned no Objkey - stopping."); throw Object.assign(new Error("stopped"), { stopped: true }); }
  return k;
}

// The lines of SQL a change replaces: the common head and tail are left out.
function noteDiff(run, oldText, newText) {
  const o = String(oldText || "").split(/\r?\n/), w = String(newText || "").split(/\r?\n/);
  let i = 0; while (i < o.length && i < w.length && o[i] === w[i]) i++;
  let j = 0; while (j < o.length - i && j < w.length - i && o[o.length - 1 - j] === w[w.length - 1 - j]) j++;
  run.note(o.join("\n") === w.join("\n") ? "SQL unchanged" : "SQL: lines " + (i + 1) + "-" + (o.length - j) + " of " + o.length + " become " + (w.length - j - i) + " line(s):");
  for (const l of o.slice(i, o.length - j).slice(0, 30)) run.note("  - " + l);
  for (const l of w.slice(i, w.length - j).slice(0, 30)) run.note("  + " + l);
}

// A write's plan and, once applied, its log. Each step is one call.
// On a read-only environment (read_only in config.json, or IFS_READ_ONLY) it
// stays a dry run whatever apply says. PROD gets no plan at all (preflight
// refuses it first).
class Run {
  constructor(s, apply) {
    if (s.env.prod) throw new Error(prodRefusal(s, "a write"));
    this.s = s;
    this.blocked = !!apply && !!s.env.readOnly;
    this.apply = !!apply && !s.env.readOnly;
    this.lines = []; this.n = 0;
  }
  note(t) { this.lines.push("  " + t); }
  // soft: a step whose failure changes nothing that matters (a cleanup) is
  // logged and the run goes on.
  async step(label, req, okStatuses, soft) {
    this.n++;
    const show = req.method + " " + (SHOWN[req.base || "projection"] || "") + req.path + (req.body != null ? "  " + one(JSON.stringify(req.body), 600) : "");
    if (!this.apply) { this.lines.push(this.n + ". " + label + "\n   " + show); return null; }
    const r = await call(this.s, req);
    const good = r.ok || (okStatuses && okStatuses.indexOf(r.status) >= 0);
    this.lines.push(this.n + ". " + label + " - " + (good ? "done" : soft ? "not done (harmless)" : "FAILED") + " (" + r.status + ", " + r.ms + " ms)" + (good ? "" : "\n   " + show + "\n   " + errText(r)));
    if (!good && !soft) throw Object.assign(new Error("stopped"), { stopped: true });
    return r;
  }
  text(title, after) {
    const top = this.apply ? title + " on " + this.s.env.name + ":"
      : this.blocked ? "Nothing was written: " + this.s.env.name + " is read-only (read_only in config.json, or IFS_READ_ONLY), so apply does not apply there. The calls it would make:"
      : "Dry run - nothing was written to " + this.s.env.name + ". Pass apply: true to run these calls:";
    return [top].concat(this.lines, after || []).join("\n");
  }
}

// ------------------------------------------------------------------ status, login, setup
function status(hub) {
  const names = hub.names();
  if (!names.length) return "No IFS environments are configured. Add them to config.json or IFS_ENVIRONMENTS - ifs_env_setup says how.";
  const out = ["IFS environments; PROD only where config.json allows it, and there only read; elsewhere every write is a dry run unless apply is true:"];
  for (const n of names) {
    let line = "  " + n + "  ";
    try {
      const s = hub.session(n);
      line += s.env.host + "  (" + s.env.label + ", client " + s.env.clientId + (s.env.prod ? ", production: read only, nothing that changes IFS runs here" : s.env.readOnly ? ", read-only" : "") + ")  ";
      line += s.tok ? "signed in as " + s.tok.user + ", token until " + hhmm(s.tok.exp) + (s.tok.refresh ? " (renews itself)" : "") : s.pending ? "sign-in open in the browser" : "not signed in - the first call opens the sign-in";
    } catch (e) { line += e.message; }
    out.push(line);
  }
  return out.join("\n");
}

async function login(hub, a) {
  const s = hub.session(a.env);
  if (a.again) s.signOut();
  if (a.link_only && !s.signedIn) {
    const text = await s.link();
    if (text) return text;
  }
  await s.token();
  return "Signed in to " + s.env.name + " (" + s.env.host + ") as " + s.tok.user + " through IAM client " + s.env.clientId + "; token until " + hhmm(s.tok.exp) + ", renewed automatically.";
}

function setup(hub, a) {
  let clientId = DEFAULT_CLIENT, port = DEFAULT_PORT, host = "<customer>-cfg.ifs.cloud", name = "CFG";
  try {
    const s = hub.session(a && a.env);
    clientId = s.env.clientId; port = s.env.port; host = s.env.host; name = s.env.name;
  } catch (e) { /* not configured yet: show the defaults */ }
  const cs = clientStruct(clientId, port);
  return [
    "One-time setup per environment, so ifs-cloud-mcp can sign in as you:",
    "",
    "1. Name the environment - in config.json, in the .ifs-cloud-mcp folder of your home folder (it survives updates) or next to server.js:",
    "   \"environments\": { \"" + name + "\": { \"host\": \"" + host + "\" } }   (add \"read_only\": true to keep every write there a dry run)",
    "   or, without a file, in the MCP client's settings: IFS_ENVIRONMENTS=" + host + " (several: comma-separated; each is named by its suffix, -cfg is CFG)",
    "   In Claude Desktop's extension, the same goes in its settings.",
    "   PROD (a bare <customer>.ifs.cloud) is refused, unless you add \"allow_prod\": true to its entry (or name it in IFS_ALLOW_PROD): then it is only read -",
    "   queries, lookups and reads run as you, with your own IFS permissions; every tool that changes IFS refuses it, not even a dry run.",
    "   Queries run through a Quick Report of your own (\"" + SCRATCH + " - <you>\"), saved there once and its SQL replaced on each query.",
    "   The sign-in realm is read from the environment itself.",
    "",
    "2. Once per environment, someone with IAM administration rights creates a public IAM client whose redirect is this PC's local address:",
    "   In IFS: Solution Manager > Access Control > Identity and Access Manager > IAM Clients > New, then:",
    "     Client ID " + cs.ClientId + "; Enabled yes; Public Client yes; Service Accounts Enabled no; Direct Access Grants Enabled no;",
    "     Redirect URIs: " + cs.RedirectUris + "; no service account user. Description: " + cs.Description,
    "   Or as one REST call, POST IdentityAndAccessHandling.svc/CreateClient with:",
    "   " + JSON.stringify({ ClientStruct: cs }),
    "   One client serves everyone using ifs-cloud-mcp on that environment. It has no secret; the tokens it issues carry each user's own permissions.",
    "",
    "3. Ask for anything live (ifs_env_login, or any ifs_env_* tool): your browser opens IFS's sign-in, and the tab says when it is done.",
    "",
    "Redirect URI: " + redirectUri(port) + " - if port " + port + " is taken on this PC, set \"port\" for the environment and use that number in the client's redirect too.",
  ].join("\n");
}

// ------------------------------------------------------------------ generic read
async function getTool(hub, a) {
  const s = hub.session(a.env);
  const r = await call(s, { method: "GET", path: a.path });
  if (!r.ok) return head(s) + "\n" + errText(r);
  let b = r.body;
  let more = "";
  if (b && typeof b === "object") {
    if (b["@odata.nextLink"]) more = "\n(more rows exist - IFS gave a next link; narrow with $filter or page with $skip)";
    const strip = (o) => {
      if (Array.isArray(o)) return o.map(strip);
      if (o && typeof o === "object") { const c = {}; for (const k of Object.keys(o)) if (!/^@odata\.(context|etag|nextLink)$/.test(k)) c[k] = strip(o[k]); return c; }
      return o;
    };
    b = strip(b);
  }
  const n = b && Array.isArray(b.value) ? b.value.length + " rows" : "";
  const safe = hideLogins(a.path, b);
  const text = typeof safe.body === "string" ? safe.body : JSON.stringify(safe.body, null, 1);
  return cap(head(s) + " GET " + a.path + " - " + r.status + ", " + r.ms + " ms" + (n ? ", " + n : "") + more + (safe.note ? "\n" + safe.note : "") + "\n" + text);
}

// ------------------------------------------------------------------ SQL through a scratch Quick Report
// One Quick Report of the signed-in user's, found by its title, its SQL
// overwritten and run.
const SCRATCH = "IFS MCP Scratch";

function stripSqlComments(sql) {
  let out = "", i = 0;
  while (i < sql.length) {
    const c = sql[i], d = sql[i + 1];
    if (c === "'") { const j = sql.indexOf("'", i + 1); const e = j < 0 ? sql.length : j + 1; out += sql.slice(i, e); i = e; while (sql[i] === "'") { const k = sql.indexOf("'", i + 1); const e2 = k < 0 ? sql.length : k + 1; out += sql.slice(i, e2); i = e2; } continue; }
    if (c === "-" && d === "-") { const j = sql.indexOf("\n", i); i = j < 0 ? sql.length : j; continue; }
    if (c === "/" && d === "*") { const j = sql.indexOf("*/", i + 2); i = j < 0 ? sql.length : j + 2; out += " "; continue; }
    out += c; i++;
  }
  return out.trim().replace(/;\s*$/, "").trim();
}

async function scratchId(s, fresh) {
  if (s.scratch && !fresh) return s.scratch;
  const user = String(s.tok && s.tok.user || "").split("@")[0].replace(/[^A-Za-z0-9._-]/g, "").toUpperCase().slice(0, 30);
  const title = SCRATCH + (user ? " - " + user : "");
  const found = await get(s, "QuickReportHandling.svc/QuickReportSet?$select=QuickReportId,Description,QrType&" +
    filter("startswith(tolower(Description)," + q(title.toLowerCase()) + ")") + "&$top=25");
  let id = null;
  s.scratchTag = null;
  for (const it of rowsOf(found)) {
    if (it.QuickReportId == null || (it.QrType && it.QrType !== "SQLStatement")) continue;
    if (String(it.Description || "").trim().toLowerCase() !== title.toLowerCase()) continue;
    if (id == null || Number(it.QuickReportId) > Number(id)) { id = String(it.QuickReportId); s.scratchTag = it["@odata.etag"] || null; }
  }
  s.lastSqlSave = Date.now();   // another program may have saved it just now (see saveSql)
  if (!id) {
    const draft = await call(s, { method: "POST", path: "QuickReportHandling.svc/QuickReportVirtualSet", scratch: true,
      body: { Description: title, QrType: "SQLStatement", Comments: "Used by an MCP server (ifs-cloud-mcp) to run read-only SQL for its user. Its SQL is replaced on every run.", SqlExpression: "SELECT 1 FROM dual" } });
    if (!draft.ok || !draft.body || !draft.body.Objkey) throw new Error("Cannot create the scratch Quick Report: " + errText(draft));
    const saved = await call(s, { method: "POST", path: "QuickReportHandling.svc/SaveNewAction", scratch: true, body: { Objkey: draft.body.Objkey } });
    if (!saved.ok || !saved.body || saved.body.value == null) throw new Error("Cannot save the scratch Quick Report: " + errText(saved));
    id = String(saved.body.value);
    s.lastSqlSave = Date.now();   // creating it was a save too (see saveSql)
    await call(s, { method: "POST", path: "QuickReportHandling.svc/QuickReportVirtualSet(Objkey='" + key(draft.body.Objkey) + "')/IfsApp.QuickReportHandling.QuickReportVirtual_CleanupVirtualEntity", scratch: true, body: {} }).catch(() => null);
  }
  s.scratch = id;
  return id;
}

// One query through the scratch report: { r } (every page of it, up to top rows)
// or { error }. A scratch report someone deleted is made again, once.
// Every query uses the same report, so an answer is only this query's if nothing
// else saved the report meanwhile:
// - This server's own queries take turns, pages included (scratchQuery).
// - Another program (a second AI app of the same user) is noticed by the
//   report's version tag, its etag: IFS refuses a save with an old one (412), or
//   at the same moment as another (ORA-20113, FND_LOCKED), so no save overwrites
//   one it doesn't know of. After the rows are read the report's SQL is read
//   back, and if it is no longer this query's, the query runs again.
// - IFS answers QuickReport_<id> from its cache of the projection it generates
//   for the report, keyed by the projection's version - and that version, like
//   the tag, is read to the second (Model_Design_SYS.Get_Data_Version_ selects it
//   into a DATE). Two saves within one second share a version, so the second
//   query is answered with the first one's projection: its SQL and its rows,
//   until a later save (seen on a 25R1 DEV). So a save waits until a second has
//   passed since the last one, this session's or one it has just learned of. As
//   a safety net the answer is checked against the record's DataTypesAttr - the
//   columns IFS worked out from the new SQL as it saved it. IFS names a column
//   by its alias, or its expression with every other character than a letter,
//   digit or _ made _ (COUNT(*) is COUNT___).
// An answer that fails a check is never shown as this query's.
const SAVE_GAP_MS = 1100;
const SAVES = 3;          // of one query's SQL, at most
const CLASHES = 20;       // saves refused because another program saved first, at most
// After a save IFS can answer 503 MI_MODIFIED_ERROR ("Cached Service metadata is
// outdated") for a moment (a second try 250 ms later worked on a 25R1 CFG), and
// 400 "Cannot find EntitySet ..." for a report it has only just made.
const CATCH_UP_MS = [300, 600, 1200, 2400, 2400];
const qrName = (n) => String(n).toUpperCase().replace(/[^A-Z0-9_]/g, "_");
// IFS leaves these columns out of a Quick Report's rows, whatever they hold (25R1).
const LEFT_OUT = ["OBJID", "OBJVERSION", "OBJKEY"];
const leftOutNote = (names) => "IFS leaves out a column named " + names.join(" or ") + ". To see it, give it another name, e.g. " + names[0].toLowerCase() + " AS my_" + names[0].toLowerCase() + ".";
function expectedColumns(dta) {
  const names = String(dta || "").split("\n").map((l) => /^\$(.+)=[A-Z_]+$/.exec(l.trim())).filter(Boolean).map((m) => qrName(m[1]));
  return names.length ? { shown: names.filter((n) => LEFT_OUT.indexOf(n) < 0).join(","), out: LEFT_OUT.filter((n) => names.indexOf(n) >= 0) } : null;
}
function answerColumns(r) {
  const rows = rowsOf(r);
  return rows.length ? Object.keys(rows[0]).filter((k) => k.indexOf("@") < 0).map((k) => qrName(k.replace(/^C\d+_/, ""))).join(",") : null;
}
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
const reportPath = (id) => "QuickReportHandling.svc/QuickReportSet(QuickReportId=" + id + ")";
const tagOf = (r) => (r.ok && r.body && typeof r.body === "object" && r.body["@odata.etag"]) || null;
const gone = (r) => r.status === 404 || r.status === 410;
// refused because another program saved first (its tag is newer), or is saving right now
const clashed = (r) => r.status === 412 || !!(!r.ok && r.body && r.body.error && Array.isArray(r.body.error.details) && r.body.error.details.some((d) => String(d.code) === "20113"));
const sqlText = (v) => String(v == null ? "" : v).replace(/\r\n?/g, "\n").trim();

// A GET that waits while IFS catches up with a save.
async function getCaughtUp(s, path) {
  const waits = (s.io && s.io.catchUpMs) || CATCH_UP_MS;
  for (let i = 0; ; i++) {
    const r = await call(s, { method: "GET", path });
    const code = !r.ok && r.body && r.body.error && r.body.error.code;
    const behind = code === "MI_MODIFIED_ERROR" || (r.status === 400 && /Cannot find EntitySet.*'QuickReport_\d+'/i.test(errText(r)));
    if (!behind || i >= waits.length) return r;
    await pause(waits[i]);
  }
}

// Save the scratch report's SQL, at least SAVE_GAP_MS after the last save known of.
async function saveSql(s, id, text) {
  const gap = s.io && s.io.saveGapMs != null ? s.io.saveGapMs : SAVE_GAP_MS;
  for (let clash = 0; ; clash++) {
    const since = Date.now() - (s.lastSqlSave || 0);
    if (since < gap) await pause(gap - since);
    const p = await call(s, { method: "PATCH", path: reportPath(id), scratch: true, headers: s.scratchTag ? { "If-Match": s.scratchTag } : {}, body: { SqlExpression: text } });
    s.lastSqlSave = Date.now();
    if (p.ok) s.scratchTag = tagOf(p);
    if (!clashed(p) || clash >= CLASHES) return p;
    // another program saved it since: learn its new tag, and wait the gap from now
    s.scratchTag = tagOf(await getCaughtUp(s, reportPath(id) + "?$select=SqlExpression"));
    s.lastSqlSave = Date.now();
  }
}

// The query's rows, every page up to top rows, as one answer.
async function readRows(s, id, args, top) {
  const r = await getCaughtUp(s, "QuickReports.svc/QuickReport_" + id + "(" + (args || "") + ")?$top=" + top);
  if (!r.ok) return { r, error: "The query failed: " + errText(r) };
  let rows = rowsOf(r), ms = r.ms, next = r.body && r.body["@odata.nextLink"];
  if (!next) return { r };
  while (next && rows.length < top) {
    const rel = String(next).replace(/^https?:\/\/[^/]+/, "").replace(/^\/main\/ifsapplications\/projection\/v1\//, "");
    if (/^[a-z]+:/i.test(rel) || rel.indexOf("QuickReports.svc/") !== 0) break;
    const more = await getCaughtUp(s, rel);
    if (!more.ok) return { r: more, error: "The query's next page failed: " + errText(more) };
    rows = rows.concat(rowsOf(more));
    ms += more.ms;
    next = more.body && more.body["@odata.nextLink"];
  }
  return { r: Object.assign({}, r, { ms, body: Object.assign({}, r.body, { value: rows }) }) };
}

async function runScratch(s, text, args, top) {
  let remade = false, saves = 0, why = "";
  while (saves < SAVES) {
    const id = await scratchId(s, false);
    const p = await saveSql(s, id, text);
    if (gone(p) && !remade) { remade = true; s.scratch = null; continue; }
    if (clashed(p)) return { error: "Another program keeps saving the scratch Quick Report the queries run through (a second AI app signed in as you?), so this query did not run. Ask again." };
    if (!p.ok) return { error: "The query was refused: " + errText(p) };
    saves++;
    const tag = s.scratchTag;
    const kept = p.body && typeof p.body === "object" ? p.body : {};   // the record as saved, or nothing (204)
    const got = await readRows(s, id, args, top);
    const now = await getCaughtUp(s, reportPath(id) + "?$select=SqlExpression,DataTypesAttr");
    if ((gone(got.r) || gone(now)) && !remade) { remade = true; s.scratch = null; saves = 0; continue; }
    if (!now.ok) return { error: got.error || "The query ran, but whether the rows are its own could not be checked, so they are not shown: " + errText(now) };
    if (!tag || tagOf(now) !== tag) s.lastSqlSave = Date.now();   // saved by another program, a moment ago for all we know
    s.scratchTag = tagOf(now);
    const sql = sqlText(now.body && now.body.SqlExpression);
    if (sql !== sqlText(text) && !(kept.SqlExpression && sql === sqlText(kept.SqlExpression))) {
      why = "Another program saved the scratch Quick Report while this query ran (a second AI app signed in as you?), " + saves + " times in a row, so its rows are not shown. Ask again.";
      continue;
    }
    const want = expectedColumns(kept.DataTypesAttr !== undefined ? kept.DataTypesAttr : now.body.DataTypesAttr), cols = answerColumns(got.r);
    const note = want && want.out.length ? leftOutNote(want.out) : "";
    if (got.error) return { error: got.error + (note ? "\n" + note : "") };
    // null without DataTypesAttr (another release?), or without rows: nothing to check against
    if (!want || cols == null || cols === want.shown) return { r: got.r, note };
    why = "IFS answered with an earlier query's result (columns " + cols + ", not " + want.shown + ") even after " + saves + " saves of the SQL - its cache of the scratch Quick Report had not caught up. Ask again.";
  }
  return { error: why };
}

async function scratchQuery(s, text, args, top) {
  await s.token();   // first: a sign-in still to be finished must not hold the others' turns
  const turn = (s.scratchTurn || Promise.resolve()).then(() => runScratch(s, text, args, top));
  s.scratchTurn = turn.catch(() => null);
  return turn;
}

// A query's rows to a CSV file on this PC instead of into the conversation:
// UTF-8 with a BOM (Excel reads the characters right), comma-separated, CRLF.
// A text cell that Excel would read as a formula (= + @, or - before a letter)
// gets a leading ', so opening the file runs nothing.
const CSV_MAX = 100000;
function csvCell(v) {
  if (v == null) return "";
  let t = typeof v === "object" ? JSON.stringify(v) : String(v);
  if (typeof v === "string" && /^([=+@\t\r]|-[^\d\s.])/.test(t)) t = "'" + t;
  return /[",\r\n]|^\s|\s$/.test(t) ? "\"" + t.replace(/"/g, "\"\"") + "\"" : t;
}
function csvTarget(file, overwrite) {
  const p = String(file || "").trim();
  if (!path.isAbsolute(p) || !/\.csv$/i.test(p)) return { error: "csv_file is the full path of a .csv file on this PC, e.g. C:\\Users\\you\\Documents\\orders.csv." };
  let dir;
  try { dir = fs.statSync(path.dirname(p)); } catch (e) { dir = null; }
  if (!dir || !dir.isDirectory()) return { error: "The folder " + path.dirname(p) + " does not exist." };
  if (fs.existsSync(p) && !overwrite) return { error: p + " exists already - pass overwrite: true to replace it, or name another file." };
  return { path: p };
}

async function sql(hub, a) {
  const s = hub.session(a.env);
  const text = stripSqlComments(String(a.sql || ""));
  if (!/^(select|with)\b/i.test(text)) return "Only a SELECT or WITH query runs here (read-only). IFS runs it through a Quick Report, with your own privileges.";
  const toFile = a.toFile === true;   // only through exportCsv (ifs_env_export_csv)
  const target = toFile ? csvTarget(a.csv_file, a.overwrite === true) : null;
  if (target && target.error) return target.error;
  const max = Math.min(Math.max(parseInt(a.max_rows, 10) || (toFile ? 10000 : 50), 1), toFile ? CSV_MAX : 1000);
  const args = Object.keys(a.params || {}).filter((n) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n)).map((n) => n + "='" + key(a.params[n]) + "'").join(",");
  const got = await scratchQuery(s, text, args, max + 1);
  if (got.error) return head(s) + "\n" + got.error;
  const { rows, notes } = hideInRows(rowsOf(got.r), text, a.params, toFile);
  const ms = got.r.ms, note = [got.note, ...notes].filter(Boolean).map((l) => "\n" + l).join("");
  if (toFile) {
    const kept = rows.slice(0, max);
    if (!kept.length) return head(s) + " 0 rows (" + ms + " ms) - no file was written." + note;
    const cols = Object.keys(kept[0]).filter((k) => k.indexOf("@") < 0);
    const names = cols.map((c) => c.replace(/^C\d+_/, ""));
    const lines = [names.map(csvCell).join(",")].concat(kept.map((row) => cols.map((c) => csvCell(row[c])).join(",")));
    try { fs.writeFileSync(target.path, "\uFEFF" + lines.join("\r\n") + "\r\n", { flag: a.overwrite === true ? "w" : "wx" }); }
    catch (e) { return head(s) + "\nCould not write " + target.path + ": " + e.message; }
    return head(s) + " saved " + kept.length + " rows of " + names.length + " columns to " + target.path + " (" + ms + " ms)." +
      (rows.length > max ? " More rows exist: raise max_rows (up to " + CSV_MAX + ") or narrow the query." : "") +
      "\nColumns: " + names.join(", ") + note + "\nThe rows were written to the file only, not shown here.";
  }
  const more = rows.length > max;
  const shown = rows.slice(0, max);
  if (!shown.length) return head(s) + " 0 rows (" + ms + " ms)." + note;
  const cols = Object.keys(shown[0]).filter((k) => k.indexOf("@") < 0);
  const names = cols.map((c) => c.replace(/^C\d+_/, ""));
  const cell = (v) => (v == null ? "" : one(val(v), 300).replace(/\t/g, " "));
  const out = [head(s) + " " + shown.length + (more ? " rows shown; more exist - raise max_rows (up to 1000) or narrow the query" : " rows") + " (" + ms + " ms):" + note, names.join("\t")];
  for (const row of shown) out.push(cols.map((c) => cell(row[c])).join("\t"));
  return cap(out.join("\n"));
}

// ifs_env_export_csv: sql, with its rows written to a file instead of shown.
function exportCsv(hub, a) { return sql(hub, Object.assign({}, a, { toFile: true })); }

// ------------------------------------------------------------------ will it work here?
const ISSUES = "https://github.com/TharshanSM/ifs-cloud-mcp/issues";
// The tools that only change IFS (on PROD the check leaves them out). Quick
// Reports, lobbies and permissions also read, so they stay, read only.
const WRITE_TOOLS = ["ifs_env_create_event", "ifs_env_set_action", "ifs_env_remove_event", "ifs_env_create_custom_field", "ifs_env_publish_custom_fields", "ifs_env_remove_custom_field"];
const BUILT_ON = "25.1";   // the release every call sequence was read from and proven on

async function sqlProbe(s, text) {
  const got = await scratchQuery(s, text, "", 1);
  if (!got.error) return null;
  // IFS refuses the SQL when it saves it: "Sql Expression is wrong" (a view or column that is not there).
  if (/Sql Expression is wrong|ORA-00904|ORA-00942/.test(got.error)) return "IFS refuses the query - the view, or one of these columns, is not there";
  return got.error.replace(/^The query (was refused|failed): /, "").slice(0, 300);
}
const checkIo = { call: (s, req) => call(s, req), sqlProbe };

// The release, from IFS's own module register (FNDBAS 25.1.0).
async function release(s) {
  const got = await scratchQuery(s, "SELECT version FROM module WHERE module = 'FNDBAS'", "", 1);
  const row = !got.error && rowsOf(got.r)[0];
  if (!row) return null;
  const k = Object.keys(row).find((x) => /^C\d+_VERSION$/i.test(x));
  return k && row[k] ? String(row[k]) : null;
}

// PROD is only read: a write says so, and where to make the change instead.
function prodRefusal(s, tool) {
  return s.env.name + " is production (PROD), which ifs-cloud-mcp only reads, so " + tool + " does not run there - not even as a dry run, nothing was sent. " +
    "Make the change on DEV or CFG; it reaches PROD through your normal delivery.";
}

// Before a write: everything the tool calls must be on this environment, or
// nothing starts. null when it is all there. PROD: never.
async function preflight(s, tool) {
  if (s.env.prod) return head(s) + " Not started - " + prodRefusal(s, tool);
  const problems = await compat.checkNeeds(s, compat.NEEDS[tool] || [], checkIo);
  if (!problems.length) return null;
  const out = [head(s) + " Not started - " + tool + " needs what this environment does not have:"];
  for (const p of problems) out.push("  - " + p.what);
  out.push(compat.notGranted(problems)
    ? "Ask your IFS administrator for a permission set that grants it. Nothing was sent."
    : "Nothing was sent. ifs_env_check lists what works on this environment; to have it adapted, report it at " + ISSUES + " with the lines above and the release (no host names).");
  return out.join("\n");
}

// ifs_env_check: every tool's calls against this environment's own descriptions.
async function check(hub, a) {
  const s = hub.session(a.env);
  await s.token();
  if (a.fresh) s.compat = null;
  const ver = await release(s).catch(() => null);
  const tested = !!ver && ver.indexOf(BUILT_ON + ".") === 0;
  const out = [head(s) + " IFS Cloud " + (ver || "(release not readable)") + " - this server is built and tested on " + BUILT_ON + ".x" +
    (ver && !tested ? "; this release is not, so the check below is what is known about it" : "") + "."];
  const ready = [], notReady = [], lines = [], report = [];
  const offered = (tool) => !hub.enabled || hub.enabled.has(tool);   // the tools this server offers (config.json "tools")
  const refused = s.env.prod ? WRITE_TOOLS.filter(offered) : [];
  for (const tool of Object.keys(compat.NEEDS).filter((x) => offered(x) && refused.indexOf(x) < 0)) {
    const problems = await compat.checkNeeds(s, compat.NEEDS[tool], checkIo);
    if (!problems.length) { ready.push(tool); continue; }
    const granted = !compat.notGranted(problems);
    notReady.push(tool);
    lines.push("  " + tool + (granted ? ":" : " (not granted to you - a permission set, not the release):"));
    for (const p of problems) lines.push("    - " + p.what);
    if (granted) for (const p of problems) report.push("  " + tool + ": " + p.need + " - " + p.what);
  }
  out.push("Ready here (" + ready.length + "): " + (ready.join(", ") || "none") + ".");
  if (notReady.length) out.push("NOT ready here (" + notReady.length + "):", ...lines);
  out.push("Always ready: ifs_env_status, ifs_env_setup, ifs_env_login, ifs_env_get (any read you name).");
  for (const [tool, why] of Object.entries(compat.UNCHECKED)) if (offered(tool)) out.push("Not checkable: " + tool + " - " + why);
  if (s.env.prod) out.push("Production, read only: " + (refused.join(", ") || "no tool that only writes is offered") + " refuse it; ifs_env_quick_report, ifs_env_lobby and ifs_env_permissions only read here.");
  else out.push("Writes run this check again before they start: a tool that is not ready refuses before it changes anything.");
  if (report.length) out.push("", "To have it adapted to this release, open an issue at " + ISSUES + " with this (no host names in it):", "  IFS Cloud " + (ver || "?"), ...report);
  return cap(out.join("\n"));
}

// ------------------------------------------------------------------ the navigator
// Where a screen is, from the environment's own navigator - its menus include
// the customer's own entries (ClientNavigator.svc/NavigatorEntries, fndbas
// 25.1.3: Id, ParentId, Label, PageType, Projection, Client, Page,
// EntryGranted, HomeForEntity, Hidden, ScopeId). A folder has no PageType; the
// menu path is read up the ParentIds, 0 being the top. Routes are the ones IFS's
// own clients navigate to: page/, tree/, assistant/ <Client>/<Page>; an
// /Internal entry holds its own route in Page.
const NAV = "ClientNavigator.svc/NavigatorEntries";
const NAV_KIND = { "/Page": "page", "/Tree": "tree", "/Internal": "page", "/Assistant": "assistant", "/Lobby": "lobby" };
const NAV_TOP = 25;

function navLink(s, e) {
  const web = s.env.origin + "/main/ifsapplications/web/";
  if (e.PageType === "/Lobby") return web + "lobby/" + encodeURIComponent(e.Page || "");
  if (e.PageType === "/Internal") return /^(page|tree|assistant)\//.test(e.Page || "") ? web + e.Page : "";
  if (!e.Client || !e.Page) return "";
  return web + NAV_KIND[e.PageType] + "/" + encodeURIComponent(e.Client) + "/" + encodeURIComponent(e.Page);
}

async function navigator(hub, a) {
  const s = hub.session(a.env);
  const t = String(a.search || "").trim().replace(/\s+/g, " ");
  if (!/^[A-Za-z0-9 &().,\/'_-]{2,80}$/.test(t)) return "search is 2-80 characters of a menu label, e.g. customer order.";
  const types = "(" + Object.keys(NAV_KIND).map((k) => "PageType eq " + q(k)).join(" or ") + ")";
  const sel = "&$select=Id,ParentId,Label,PageType,Projection,Client,Page,EntryGranted,HomeForEntity,Hidden,ScopeId&$orderby=Label&$top=200&$count=true";
  const find = (words) => get(s, NAV + "?" + filter(words.map((w) => "contains(tolower(Label)," + q(w.toLowerCase()) + ")").join(" and ") + " and " + types) + sel);
  let r = await find([t]);
  let how = "";
  const words = t.split(" ").filter((w) => w.length > 1);
  if (!rowsOf(r).length && words.length > 1) { r = await find(words); how = " (every word, anywhere in the label)"; }
  const hits = rowsOf(r).filter((e) => e.PageType && NAV_KIND[e.PageType]);
  const count = r.body && r.body["@odata.count"] != null ? r.body["@odata.count"] : hits.length;
  if (!hits.length) return head(s) + "\nNo screen in " + s.env.name + "'s navigator has \"" + t + "\" in its label. Try one distinctive word, or the name IFS shows in the page title.";

  // The menu folders above each entry, a level at a time (20 ids a call).
  const folders = {};
  const keyOf = (id, scope) => id + "|" + (scope || "");
  let want = hits.map((e) => [e.ParentId, e.ScopeId]);
  for (let level = 0; level < 8 && want.length; level++) {
    const ids = [...new Set(want.filter(([id, sc]) => id && !folders[keyOf(id, sc)]).map(([id]) => Number(id)).filter((n) => Number.isFinite(n)))];
    if (!ids.length) break;
    const next = [];
    for (let i = 0; i < ids.length; i += 20) {
      const part = ids.slice(i, i + 20);
      const f = await get(s, NAV + "?" + filter(part.map((id) => "Id eq " + id).join(" or ")) + "&$select=Id,ParentId,Label,ScopeId&$top=200");
      for (const p of rowsOf(f)) { folders[keyOf(p.Id, p.ScopeId)] = p; next.push([p.ParentId, p.ScopeId]); }
    }
    want = next;
  }
  const pathOf = (e) => {
    const labels = [];
    let id = e.ParentId, seen = 0;
    while (id && seen++ < 10) { const p = folders[keyOf(id, e.ScopeId)]; if (!p) break; labels.unshift(p.Label); id = p.ParentId; }
    return labels.concat(e.Label).join(" > ");
  };

  // One line per screen; the same screen is often in several menus.
  const screens = new Map();
  for (const e of hits) {
    const k = e.PageType + "|" + e.Client + "|" + e.Page;
    if (!screens.has(k)) screens.set(k, { e, paths: [], granted: false, hidden: true });
    const sc = screens.get(k);
    sc.paths.push(pathOf(e));
    sc.granted = sc.granted || e.EntryGranted === true;
    sc.hidden = sc.hidden && e.Hidden === true;
  }
  const low = t.toLowerCase();
  const list = [...screens.values()].sort((x, y) => (y.e.Label.toLowerCase() === low) - (x.e.Label.toLowerCase() === low) || x.e.Label.localeCompare(y.e.Label));
  const out = [head(s) + " " + list.length + " screen(s) in the navigator with \"" + t + "\" in the label" + how +
    (count > hits.length ? " (" + count + " entries; the first " + hits.length + " read)" : "") + (list.length > NAV_TOP ? "; the first " + NAV_TOP + " - narrow it" : "") + ":"];
  for (const sc of list.slice(0, NAV_TOP)) {
    const e = sc.e;
    const what = e.PageType === "/Lobby" ? "lobby " + e.Page
      : e.PageType === "/Internal" ? "page " + e.Page
      : NAV_KIND[e.PageType] + " " + e.Client + "/" + e.Page + ", projection " + e.Projection;
    out.push("", e.Label + " - " + what + (sc.granted ? "" : "  (NOT granted to you)") + (sc.hidden ? "  (hidden in the menu)" : ""));
    for (const p of [...new Set(sc.paths)].slice(0, 4)) out.push("   menu: " + p);
    if (e.HomeForEntity) out.push("   the home page of entity " + e.HomeForEntity);
    if (e.PageType === "/Assistant") out.push("   an assistant: its steps can call other projections than " + e.Projection);
    const link = navLink(s, e);
    if (link) out.push("   open: " + link);
  }
  return cap(out.join("\n"));
}

// ------------------------------------------------------------------ the data dictionary
// IFS's own dictionary views (fndbas Dictionary.views, 25.1.3), read through the
// scratch Quick Report: Dictionary_Sys_Lu_Active (an LU's module, base view,
// table and package), Dictionary_Sys_View (its views), Dictionary_Sys_View_Column
// (each view column's prompt, flags, table column, reference, enumeration) and
// Dictionary_Sys_Tab_Columns (a table's columns, for one no LU owns, such as a
// custom-field _CFT table). Names go into the SQL only after a strict check.
// Never filter Dictionary_Sys_Lu_Active on base_view or base_table: both are
// computed per LU by a Dictionary_SYS function, so a WHERE on them runs it for
// every LU (79 s and more on a real environment). Filter on lu_name, on
// direct_base_table (the stored table name) or through Dictionary_Sys_View.
const IDENT_RE = /^[A-Za-z][A-Za-z0-9_$#]{0,127}$/;
const plain = (row) => { const o = {}; for (const k of Object.keys(row || {})) if (k[0] !== "@") o[k.replace(/^C\d+_/, "").toUpperCase()] = row[k]; return o; };
const snakeName = (n) => (/[a-z]/.test(n) && n.indexOf("_") < 0 ? n.replace(/([a-z0-9])([A-Z])/g, "$1_$2") : n).toUpperCase();

async function dictQuery(s, text, top) {
  const got = await scratchQuery(s, text, "", top || 1000);
  if (got.error) throw new Error(got.error);
  return rowsOf(got.r).map(plain);
}

async function describe(hub, a) {
  const s = hub.session(a.env);
  if (a.search) {
    const t = String(a.search).trim();
    if (!/^[A-Za-z0-9 _-]{2,60}$/.test(t)) return "search is 2-60 letters, digits, spaces, _ or -.";
    const up = t.toUpperCase(), squeezed = up.replace(/[\s_-]+/g, "");
    const rows = await dictQuery(s, "SELECT lu_name, module, base_view, base_table, lu_prompt FROM dictionary_sys_lu_active WHERE UPPER(lu_name) LIKE " + q("%" + squeezed + "%") +
      " OR UPPER(lu_prompt) LIKE " + q("%" + up + "%") + " ORDER BY lu_name", 80);
    if (!rows.length) return head(s) + "\nNo LU's name or prompt contains \"" + t + "\".";
    return cap([head(s) + " " + rows.length + " LUs matching \"" + t + "\"" + (rows.length >= 80 ? " (the first 80 - narrow it)" : "") + " (pass one as name for its columns):"]
      .concat(table(rows, ["LU_NAME", "MODULE", "BASE_VIEW", "BASE_TABLE", "LU_PROMPT"])).join("\n"));
  }
  const name = String(a.name || "").trim();
  if (!IDENT_RE.test(name)) return "name is an LU (CustomerOrder), a view (CUSTOMER_ORDER) or a table (CUSTOMER_ORDER_TAB); search finds LUs by name or prompt.";
  const up = name.toUpperCase(), sn = snakeName(name);
  const names = [...new Set([up, sn])].map(q).join(", ");
  const found = await dictQuery(s,
    "SELECT 'LU' kind, lu_name, module, base_view view_name, base_table table_name, base_package package_name, lu_prompt prompt FROM dictionary_sys_lu_active" +
    " WHERE UPPER(lu_name) = " + q(up.replace(/_/g, "")) + " OR direct_base_table IN (" + names + ")" +
    " OR lu_name IN (SELECT lu_name FROM dictionary_sys_view WHERE view_name IN (" + names + "))" +
    " UNION ALL SELECT 'VIEW' kind, lu_name, NULL module, view_name, NULL table_name, NULL package_name, view_prompt prompt FROM dictionary_sys_view WHERE view_name IN (" + names + ")", 20);
  // The LU itself, or the LU whose base view or table this is; a view that is not
  // an LU's base view is described as a view (of its LU).
  const lu = found.find((r) => r.KIND === "LU" && (String(r.LU_NAME).toUpperCase() === up.replace(/_/g, "") || r.VIEW_NAME === up || r.TABLE_NAME === up));
  const vw = found.find((r) => r.KIND === "VIEW" && r.VIEW_NAME === up) || found.find((r) => r.KIND === "VIEW");
  const out = [];
  const f = a.filter ? String(a.filter).toLowerCase() : "";
  const keep = (vals) => !f || vals.some((v) => String(v == null ? "" : v).toLowerCase().indexOf(f) >= 0);
  let view = null;
  if (lu) {
    view = lu.TABLE_NAME === up ? lu.VIEW_NAME : vw && !(lu.VIEW_NAME === up) && vw.VIEW_NAME === up ? vw.VIEW_NAME : lu.VIEW_NAME;
    out.push(head(s) + " LU " + lu.LU_NAME + (lu.MODULE ? " (" + lu.MODULE + ")" : "") + (lu.PROMPT ? " \"" + lu.PROMPT + "\"" : "") + " - base view " + (lu.VIEW_NAME || "-") + ", table " + (lu.TABLE_NAME || "-") + ", package " + (lu.PACKAGE_NAME || "-"));
    if (lu.TABLE_NAME === up) out.push("  " + up + " is its table: an event on it fires on that table, and its NEW/OLD parameters are table columns (the TABLE COLUMN below).");
    const views = await dictQuery(s, "SELECT view_name, type_of_view, view_prompt FROM dictionary_sys_view WHERE lu_name = " + q(lu.LU_NAME) + " ORDER BY view_index", 60);
    const others = views.filter((v) => v.VIEW_NAME !== view);
    if (others.length) out.push("  other views (" + others.length + (others.length >= 59 ? "+" : "") + "): " + others.map((v) => v.VIEW_NAME).join(", "));
  } else if (vw) {
    view = vw.VIEW_NAME;
    out.push(head(s) + " view " + vw.VIEW_NAME + (vw.PROMPT ? " \"" + vw.PROMPT + "\"" : "") + (vw.LU_NAME ? " of LU " + vw.LU_NAME : ""));
  }
  if (view) {
    const cols = await dictQuery(s, "SELECT column_name, column_datatype, column_prompt, type_flag, required_flag, insert_flag, update_flag, lov_flag, table_column_name, column_reference, enumeration" +
      " FROM dictionary_sys_view_column WHERE view_name = " + q(view) + " ORDER BY column_index", 1000);
    if (cols.length) {
      const flag = (v, x) => (v && !/^(-|N|FALSE)$/i.test(v) ? (v.length === 1 ? v : x) : "-");
      const rows = cols.filter((c) => keep([c.COLUMN_NAME, c.COLUMN_PROMPT, c.TABLE_COLUMN_NAME])).map((c) => ({
        COLUMN: c.COLUMN_NAME, TYPE: c.COLUMN_DATATYPE, PROMPT: c.COLUMN_PROMPT,
        FLAGS: flag(c.TYPE_FLAG, "A") + flag(c.REQUIRED_FLAG, "M") + flag(c.INSERT_FLAG, "I") + flag(c.UPDATE_FLAG, "U") + flag(c.LOV_FLAG, "L"),
        "TABLE COLUMN": c.TABLE_COLUMN_NAME && c.TABLE_COLUMN_NAME !== c.COLUMN_NAME ? c.TABLE_COLUMN_NAME : c.TABLE_COLUMN_NAME ? "=" : "",
        "REFERENCE / ENUMERATION": [c.COLUMN_REFERENCE, c.ENUMERATION ? "enum " + c.ENUMERATION : ""].filter(Boolean).join(" "),
      }));
      out.push("columns of " + view + " (" + (f ? rows.length + " of " + cols.length + " matching " + a.filter : cols.length) + "; FLAGS: K key, P parent key, A attribute; M mandatory, I insertable, U updatable, L list of values; TABLE COLUMN = means the same name):");
      out.push(...table(rows, ["COLUMN", "TYPE", "PROMPT", "FLAGS", "TABLE COLUMN", "REFERENCE / ENUMERATION"]));
      return cap(out.join("\n"));
    }
    out.push("  " + view + " has no columns in IFS's dictionary.");
  }
  // A table no LU owns (a _CFT custom-field table, a _CLT), or nothing found above.
  const tab = lu && lu.TABLE_NAME === up ? null : up;
  if (tab) {
    const cols = await dictQuery(s, "SELECT column_name, data_type, data_length, data_precision, data_scale, nullable FROM dictionary_sys_tab_columns WHERE table_name = " + q(tab) + " ORDER BY column_id", 1000);
    if (cols.length) {
      if (!out.length) out.push(head(s) + " table " + tab + " (owned by no LU in IFS's dictionary; its columns from the database):");
      else out.push("table " + tab + ":");
      const rows = cols.filter((c) => keep([c.COLUMN_NAME])).map((c) => ({
        COLUMN: c.COLUMN_NAME, TYPE: c.DATA_TYPE + (/CHAR/.test(c.DATA_TYPE) && c.DATA_LENGTH ? "(" + c.DATA_LENGTH + ")" : c.DATA_PRECISION ? "(" + c.DATA_PRECISION + (c.DATA_SCALE ? "," + c.DATA_SCALE : "") + ")" : ""),
        NULLABLE: c.NULLABLE === "N" ? "not null" : "",
      }));
      out.push(...table(rows, ["COLUMN", "TYPE", "NULLABLE"]));
      return cap(out.join("\n"));
    }
  }
  if (out.length) return cap(out.join("\n"));
  return head(s) + "\nNo LU, view or table " + name + (sn !== up ? " (or " + sn + ")" : "") + " in IFS's dictionary. search finds LUs by part of their name or prompt.";
}

// ------------------------------------------------------------------ events
const EVENT_SEL = "EventLuName,EventId,EventDescription,EventEnable,EventTableName,NewRow,ModifyRow,RemoveRow";
const ACTION_SEL = "EventLuName,EventId,ActionNumber,FndEventActionType,ActionEnable,Description";
const eventPath = (lu, id) => "CustomEventHandling.svc/FndEvents(EventLuName='" + key(lu) + "',EventId='" + key(id) + "')";
// ActionNumber is QUOTED: EventActionHandling re-declares it as Text.
const actionPath = (lu, id, n) => "EventActionHandling.svc/FndEventActions(EventLuName='" + key(lu) + "',EventId='" + key(id) + "',ActionNumber='" + key(n) + "')";
const fires = (e) => ["NewRow", "ModifyRow", "RemoveRow"].filter((k) => e[k] === true || e[k] === "TRUE" || e[k] === "True").map((k) => k.replace("Row", "").toLowerCase()).join("/") || "-";

async function eventParams(s, lu, id) {
  const r = await call(s, { method: "GET", path: eventPath(lu, id) + "/DictionarySysColumnsArray?$select=ColumnName,OldValue,NewValue,DataType&$top=2000" });
  return r.ok ? rowsOf(r) : null;
}

// IFS returns a REST action's login, password and keys in the open, and once
// more inside ActionParameters. None of them is shown: what an answer holds
// stays in the chat.
const LOGINS = ["BaseLogin", "BasePassword", "AuthApiKey", "AuthAzureApiKey", "ClientId", "ClientSecret", "TokenEndPoint", "TokenEndPointParams", "RestResource", "UserId", "RopcPassword", "RopcTokenEndPoint", "RopcTokenEndPointParams"];
const isLogin = (x, k) => LOGINS.includes(k) || (k === "ActionParameters" && /^rest/i.test(x.FndEventActionType || "")) || (k !== "Authentication" && (nameIsSecret(k) || /login/i.test(k)));
function withoutLogins(x) {
  const row = {};
  let hidden = false;
  for (const [k, v] of Object.entries(x)) {
    if (isLogin(x, k)) { if (v != null && v !== "") hidden = true; continue; }
    row[k] = k === "SqlStatement" ? v : hide(k, v);   // its address, headers and parameters; the SQL is shown as it is
    if (row[k] !== v) hidden = true;
  }
  return { row, hidden };
}

// The same inside a text, however it was read (a query, a Quick Report). IFS keeps
// an action's parameters as lines "$NAME=value"; a long value goes on in lines
// "-...". A query can also return the login on its own, or all on one line.
const LOGIN_END = "(?=\\r?\\n\\$|\\s\\$[A-Z_]+=|(?![\\s\\S]))";
const LOGIN_LINE = new RegExp("(\\$AUTH_OPTIONS=|AUTH_OPTIONS=(?=Authorization=))\\S[\\s\\S]*?" + LOGIN_END, "g");
const LOGIN_ALONE = new RegExp("^([ \\t]*Authorization=(?:Basic|Bearer|Azure ?Shared ?Key|ClientCredentials|ROPC)[ \\t]+)(?!\\(hidden\\))\\S[\\s\\S]*?" + LOGIN_END, "gim");
const KEY_LINE = new RegExp("(\\$(END_POINT|URL|ADDITIONAL_HEADER_PARAM|QUERY_PARAMS)=)([\\s\\S]*?)" + LOGIN_END, "g");
const IN_LINE = { END_POINT: (v) => hideIn("url", v), URL: (v) => hideIn("url", v), ADDITIONAL_HEADER_PARAM: (v) => hideIn("headers", v), QUERY_PARAMS: (v) => hideIn("query", v) };
function hideInText(v) {
  if (typeof v !== "string" || !/AUTH_OPTIONS=|Authorization=|\$(END_POINT|URL|ADDITIONAL_HEADER_PARAM|QUERY_PARAMS)=/i.test(v)) return v;
  return v.replace(LOGIN_LINE, "$1(hidden)").replace(LOGIN_ALONE, "$1(hidden)")
    .replace(KEY_LINE, (all, name, k, value) => { const t = IN_LINE[k](value); return t.trim() === value.trim() ? all : name + t; });
}

// What was read, shown value by value: a password or key by its field's name, or by what its row says the
// value is of (whose, from valuesIn), and what looks like a login wherever it stands. notes() then says
// what was left out. asked: the query or the address, for the names in quotes in it.
function hider(asked, toFile) {
  const names = [...asked.matchAll(/'([\w$.%\\-]+)'/g)].map((m) => m[1].replace(/[%\\]/g, ""));
  let login = false, key = false;
  return {
    valuesIn: (row) => valuesOf(row, names),
    show(name, v, whose) {
      if (typeof v !== "string") return v;   // a number or a yes/no is no password
      const t = hide(name, v, whose), out = hideInText(t);
      if (t !== v) key = true;
      if (out !== t) login = true;
      return out;
    },
    login() { login = true; return HIDDEN; },
    notes: () => (login ? ["(the login and keys of an event's REST action are " + (toFile ? "hidden in the file" : "not shown") + "; they are on the action's page in IFS)"] : [])
      .concat(key ? ["(hidden) stands for a password or key, which is not " + (toFile ? "written to the file." : "shown here.")] : []),
  };
}
// The columns a query gives another name, of those that matter here: SELECT api_key AS k -> K: api_key;
// one with values, or a message's text, also through a function: SUBSTR(old_value, 1, 200) AS was -> WAS: old_value
const ALIAS = "\\s+(?:AS\\s+)?(?:\"([^\"]+)\"|([A-Za-z][\\w$#]*))\\s*(?=,|\\bFROM\\b)";
const COLUMN_AS = new RegExp("(?<![\\w$#])([\\w$#]+)" + ALIAS, "gi"), CALL_AS = new RegExp("\\(((?:[^()]|\\([^()]*\\))*)\\)" + ALIAS, "gi");
function renamed(sql) {
  const out = new Map(), add = (m, col) => { if (col) out.set((m[2] || m[3]).toUpperCase().replace(/\W/g, "_"), col); };
  for (const m of sql.matchAll(CALL_AS)) add(m, m[1].split(/[^\w$#]+/).find((w) => ["value", "document", "options"].includes(kindOf(w))));
  for (const m of sql.matchAll(COLUMN_AS)) add(m, kindOf(m[1]) && m[1]);
  return out;
}
// The rows of a query, given with the parameters it was run with: { rows, notes }
function hideInRows(rows, query, params, toFile) {
  const sql = String(query || ""), h = hider(sql + Object.values(params || {}).map((v) => " '" + v + "'").join(""), toFile), before = renamed(sql), names = new Map();   // C1_K -> the name to go by
  const nameOf = (k) => {
    if (!names.has(k)) { const n = k.replace(/^C\d+_/, ""), was = before.get(n.toUpperCase()); names.set(k, was && (holds(kindOf(was)) || !holds(kindOf(n))) ? was : n); }
    return names.get(k);
  };
  const out = rows.map((row) => {
    const keys = Object.keys(row), whose = h.valuesIn(keys.map((k) => [nameOf(k), row[k]])), shown = {};
    for (const k of keys) shown[k] = h.show(nameOf(k), row[k], whose);
    return shown;
  });
  return { rows: out, notes: h.notes() };
}

// And for a plain read, on what IFS returned for path. Three projections return
// event actions (25.1.3); two of them have the login in ActionParameters only, so
// that one is shown only when the row says it is another kind of action.
const ACTION_ONLY = /^(FndEventActionType|ActionParameters|Base(Login|Password)|Auth(Azure)?ApiKey|Ropc(Password|TokenEndPoint(Params)?)|TokenEndPointParams)$/;
function hideLogins(path, body) {
  const where = String(path || "").split("?")[0].replace(/^.*?\.svc\//i, ""), ofActions = /EventAction/i.test(where), h = hider(String(path || "").replace(/%27/g, "'"));
  let unknown = false;
  const field = (row, k, v) => {   // of an event action
    if (v == null || v === "" || typeof v === "object") return v;
    if (k === "ActionParameters") {
      const kind = row.FndEventActionType;
      if (kind && !/^rest/i.test(kind)) return h.show(k, v);
      unknown = unknown || !kind;
      return h.login();
    }
    if (isLogin(row, k)) return h.login();
    const t = hide(k, v);   // its address, headers and parameters
    if (t === v) return h.show(k, v);
    h.login();
    return t;
  };
  const walk = (o, action, name, of) => {
    if (Array.isArray(o)) return o.map((x) => walk(x, action, name, of));
    if (!o || typeof o !== "object") return h.show(name, o, of);
    const own = action || Object.keys(o).some((k) => ACTION_ONLY.test(k)), whose = h.valuesIn(Object.entries(o)), out = {};
    for (const [k, v] of Object.entries(o)) out[k] = v && typeof v === "object" ? walk(v, action || /EventAction/i.test(k), k, whose) : own ? field(o, k, v) : h.show(k, v, whose);
    return out;
  };
  // one field on its own, …Set(…)/ApiKey or with /$value, or what a function gives: GetFndSetting(Parameter='API_KEY')
  const last = where.split("/").filter((x) => x && x !== "$value").pop() || "", leaf = last.replace(/\(.*$/, "");
  const name = last !== leaf && !kindOf(leaf) ? "Value" : leaf;
  const alone = (v) => (ofActions ? field({}, leaf, v) : h.show(name, v, h.valuesIn([[name, v]])));
  const single = body && typeof body === "object" && !Array.isArray(body) && body.value != null && typeof body.value !== "object";
  const out = typeof body === "string" ? alone(body) : single ? Object.assign(walk(Object.assign({}, body, { value: null }), ofActions), { value: alone(body.value) }) : walk(body, ofActions);
  const notes = h.notes().concat(unknown ? ["(ActionParameters is shown for the other kinds of action when FndEventActionType is read with it)"] : []);
  return { body: out, note: notes.join("\n") };
}

// SQL that was read with a key left out, given back; "" when it is not
const hiddenIn = (sql) => (sql != null && isHidden("sql", sql) ? "The SQL has \"(hidden)\" in it, which these tools show in place of a password or key: put the real one there." : "");

async function events(hub, a) {
  const s = hub.session(a.env);
  if (a.event) {
    let f = "EventId eq " + q(String(a.event).toUpperCase());
    if (a.lu) f += " and EventLuName eq " + q(a.lu);
    const ev = rowsOf(await get(s, "CustomEventHandling.svc/FndEvents?" + filter(f) + "&$top=10"));
    if (!ev.length) return head(s) + "\nNo event " + a.event + (a.lu ? " on " + a.lu : "") + ".";
    if (ev.length > 1) return head(s) + "\nEvent " + a.event + " exists on several LUs - pass lu: " + ev.map((e) => e.EventLuName).join(", ");
    const e = ev[0];
    const out = [head(s) + " Event " + e.EventLuName + "." + e.EventId + " - " + (e.EventEnable ? "enabled" : "DISABLED") + ", fires on " + fires(e) + (e.EventTableName ? " of " + e.EventTableName : "")];
    out.push(...fields(e, ["EventLuName", "EventId", "EventEnable", "NewRow", "ModifyRow", "RemoveRow", "EventTableName", "Objid", "Objversion", "Objkey"]));
    const ps = await eventParams(s, e.EventLuName, e.EventId);
    if (ps) {
      const nw = ps.filter((p) => p.NewValue === true).map((p) => p.ColumnName);
      const od = ps.filter((p) => p.OldValue === true).map((p) => p.ColumnName);
      out.push("parameters: NEW " + (nw.join(", ") || "none") + "; OLD " + (od.join(", ") || "none") + "  (&NEW:<COLUMN> / &OLD:<COLUMN> in an action)");
    }
    const acts = rowsOf(await get(s, "EventActionHandling.svc/FndEventActions?" + filter("EventLuName eq " + q(e.EventLuName) + " and EventId eq " + q(e.EventId))));
    out.push("actions (" + acts.length + "):");
    for (const x of acts.sort((p, r) => Number(p.ActionNumber) - Number(r.ActionNumber))) {
      out.push("- " + x.ActionNumber + " " + x.FndEventActionType + " - " + (x.ActionEnable ? "enabled" : "DISABLED") + (x.Description ? " - " + x.Description : ""));
      const { row, hidden } = withoutLogins(x);
      out.push(...fields(row, ["EventLuName", "EventId", "ActionNumber", "FndEventActionType", "ActionEnable", "Description", "Objid", "Objversion", "Objkey", "SqlStatement"]).map((l) => "  " + l));
      if (hidden) out.push("    (its login and keys are not shown here; they are on the action's page in IFS)");
      if (x.SqlStatement) out.push("  SqlStatement:\n" + String(x.SqlStatement).split(/\r?\n/).map((l) => "    " + l).join("\n"));
    }
    return cap(out.join("\n"));
  }
  let f;
  if (a.lu) f = "EventLuName eq " + q(a.lu);
  else if (a.search) { const t = q(String(a.search).toLowerCase()); f = "contains(tolower(EventId)," + t + ") or contains(tolower(EventLuName)," + t + ") or contains(tolower(EventDescription)," + t + ")"; }
  else return "Give lu (all events on it), event (one event in full), or search.";
  const ev = rowsOf(await get(s, "CustomEventHandling.svc/FndEvents?$select=" + EVENT_SEL + "&" + filter(f) + "&$top=300"));
  if (!ev.length) return head(s) + "\nNo events " + (a.lu ? "on " + a.lu : "matching " + a.search) + ".";
  const lus = [...new Set(ev.map((e) => e.EventLuName))];
  const acts = lus.length <= 10 ? rowsOf(await get(s, "EventActionHandling.svc/FndEventActions?$select=" + ACTION_SEL + "&" +
    filter(lus.map((l) => "EventLuName eq " + q(l)).join(" or ")) + "&$top=2000")) : [];
  const out = [head(s) + " " + ev.length + " events" + (a.lu ? " on " + a.lu : " matching " + a.search) + " (pass event for its parameters and action SQL):"];
  for (const e of ev.sort((p, r) => (p.EventLuName + p.EventId).localeCompare(r.EventLuName + r.EventId))) {
    out.push("- " + e.EventLuName + "." + e.EventId + "  " + (e.EventEnable ? "enabled" : "DISABLED") + ", " + fires(e) + (e.EventTableName ? " of " + e.EventTableName : "") + (e.EventDescription ? " - " + one(e.EventDescription, 90) : ""));
    for (const x of acts.filter((x) => x.EventLuName === e.EventLuName && x.EventId === e.EventId).sort((p, r) => Number(p.ActionNumber) - Number(r.ActionNumber))) {
      out.push("    " + x.ActionNumber + " " + x.FndEventActionType + (x.ActionEnable ? "" : " (disabled)") + (x.Description ? " - " + one(x.Description, 80) : ""));
    }
  }
  return cap(out.join("\n"));
}

// ------------------------------------------------------------------ custom fields
async function customFields(hub, a) {
  const s = hub.session(a.env);
  if (!a.lu) return "Give lu: the entity's LU name, e.g. CustomerOrder.";
  const lus = rowsOf(await get(s, "EntityConfigHandling.svc/CustomLusSet?" + filter("Lu eq " + q(a.lu)) + "&$top=5"));
  let f = "Lu eq " + q(a.lu);
  if (a.attribute) f += " and AttributeName eq " + q(String(a.attribute).toUpperCase());
  const attrs = rowsOf(await get(s, "EntityConfigHandling.svc/CustomFieldAttributesSet?" + filter(f) + "&$top=500"));
  const out = [head(s) + " " + a.lu];
  for (const l of lus) out.push("  configuration " + l.LuType + ": " + ["PublishedDb", "UsedDb", "SynchronizedDb", "Rowstate", "Objstate", "State"].filter((k) => l[k] != null).map((k) => k + " " + val(l[k])).join(", "));
  if (!lus.length) out.push("  no entity configuration yet (the first custom field creates it)");
  if (a.attribute) {
    if (!attrs.length) return out.concat("No custom attribute " + a.attribute + " on " + a.lu + ".").join("\n");
    for (const x of attrs) out.push("attribute " + x.AttributeName + " (column CF$_" + x.AttributeName + " in the _CFT table, " + a.lu + "'s _CFV view):", ...fields(x, ["Lu", "AttributeName", "Objid", "Objversion", "Objkey"]));
    return cap(out.join("\n"));
  }
  if (!attrs.length) return out.concat("No custom attributes on " + a.lu + ".").join("\n");
  const pref = ["AttributeName", "LuType", "Prompt", "CustomFieldType", "DataType", "DataLength", "Used", "Published", "Rowstate"];
  const cols = pref.filter((c) => attrs.some((x) => x[c] != null && x[c] !== ""));
  out.push(attrs.length + " custom attributes (column CF$_<NAME>; pass attribute for all its settings):", ...table(attrs.sort((p, r) => String(p.AttributeName).localeCompare(String(r.AttributeName))), cols));
  return cap(out.join("\n"));
}

// ------------------------------------------------------------------ writes: events
// Create a custom event with an Execute Online SQL action, or add the action
// to an existing event. The sequence (proven live): stage + SaveNewCustomEvent; UpdateDetailsOnFndEventParameter per
// column; the action staged DISABLED, GetId (the native assistant's step that
// stages the event conditions), CreateNewEventAction, then the SQL and the
// enable flag PATCHed once the row exists.
async function createEvent(hub, a) {
  const s = hub.session(a.env);
  const lu = String(a.lu || "").trim(), id = String(a.event_id || "").trim().toUpperCase();
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(lu)) return "lu must be an LU name such as CustomerOrder.";
  if (!/^[A-Z][A-Z0-9_]{0,31}$/.test(id)) return "event_id must be letters, digits and _ (32 at most), e.g. C_ORDER_RELEASED.";
  const on = [].concat(a.fire_on || []).map((x) => String(x).toLowerCase());
  const act = a.action || null;
  if (act && (typeof act.sql !== "string" || !act.sql.trim() || typeof act.enabled !== "boolean")) return "action needs sql (the Execute Online SQL block) and enabled (true or false).";
  if (act && hiddenIn(act.sql)) return hiddenIn(act.sql) + " Nothing changed.";
  const newCols = [].concat((a.parameters && a.parameters.new) || []).map((c) => String(c).toUpperCase());
  const oldCols = [].concat((a.parameters && a.parameters.old) || []).map((c) => String(c).toUpperCase());

  const ex = await call(s, { method: "GET", path: eventPath(lu, id) + "?$select=" + EVENT_SEL });
  if (!ex.ok && ex.status !== 404) return head(s) + "\nCannot read whether the event exists: " + errText(ex);
  const exists = ex.ok;
  if (!exists) {
    if (!a.table || !/^[A-Za-z][A-Za-z0-9_$#]*$/.test(a.table)) return "table is needed for a new event: the table it fires on, e.g. CUSTOMER_ORDER_TAB.";
    if (!on.length || on.some((x) => ["new", "modify", "remove"].indexOf(x) < 0)) return "fire_on is needed for a new event: any of new, modify, remove.";
  } else if (a.table && String(ex.body.EventTableName || "").toUpperCase() !== String(a.table).toUpperCase()) {
    return head(s) + "\nEvent " + lu + "." + id + " exists on table " + ex.body.EventTableName + ", not " + a.table + ". Nothing changed.";
  }
  if (exists && !act && !newCols.length && !oldCols.length) return head(s) + "\nEvent " + lu + "." + id + " already exists; give an action or parameters to add.";

  const gate = await preflight(s, "ifs_env_create_event");
  if (gate) return gate;
  const run = new Run(s, a.apply);
  run.note(exists ? "Event " + lu + "." + id + " exists (" + fires(ex.body) + " of " + ex.body.EventTableName + ") - it is kept; only what is listed below is added." : "Event " + lu + "." + id + " does not exist yet (read just now).");
  let before = [];
  try {
    if (!exists) {
      const st = await run.step("stage the event", { method: "POST", path: "NewCustomEventAssistantHandling.svc/FndEvents", body: {
        EventLuName: lu, EventId: id, EventDescription: a.description || id, EventEnable: true, EventTableName: String(a.table).toUpperCase(),
        NewRow: on.indexOf("new") >= 0, ModifyRow: on.indexOf("modify") >= 0, RemoveRow: on.indexOf("remove") >= 0 } });
      await run.step("save the event", { method: "POST", path: "NewCustomEventAssistantHandling.svc/SaveNewCustomEvent", body: { Objkey: objkeyOf(run, st) } });
    }
    if (newCols.length || oldCols.length) {
      let cols = null;
      if (run.apply || exists) cols = await eventParams(s, lu, id);
      const byName = {};
      for (const c of cols || []) byName[String(c.ColumnName).toUpperCase()] = c;
      for (const c of [...new Set(newCols.concat(oldCols))]) {
        const cur = byName[c];
        if (cols && !cur) { run.note("column " + c + " is not on the event's table - skipped"); if (run.apply) throw Object.assign(new Error("stopped"), { stopped: true }); continue; }
        await run.step("parameter " + c, { method: "POST", path: "CustomEventHandling.svc/UpdateDetailsOnFndEventParameter", body: {
          EventLuName: lu, EventId: id, ColumnName: c,
          OldValue: oldCols.indexOf(c) >= 0 || !!(cur && cur.OldValue), NewValue: newCols.indexOf(c) >= 0 || !!(cur && cur.NewValue),
          DataType: cur ? cur.DataType : "<the column's DataType, read from the event>" } });
      }
    }
    if (act) {
      if (run.apply) before = rowsOf(await get(s, "EventActionHandling.svc/FndEventActions?$select=ActionNumber&" + filter("EventLuName eq " + q(lu) + " and EventId eq " + q(id)))).map((x) => String(x.ActionNumber));
      const st = await run.step("stage the Execute Online SQL action (disabled)", { method: "POST", path: "NewEventActionHandling.svc/NewEventActionVirtualSet", body: {
        EventLuName: lu, EventId: id, FndEventActionType: "ExecuteOnlineSQL", Description: act.description || id, SqlStatement: act.sql, ActionEnable: false } });
      const ok = objkeyOf(run, st);
      await run.step("prepare it (GetId, as the native assistant does)", { method: "POST", path: "NewEventActionHandling.svc/GetId", body: { EventLuName: lu, EventId: id, Objkey: ok } });
      await run.step("create the action", { method: "POST", path: "NewEventActionHandling.svc/CreateNewEventAction", body: { EventLuName: lu, EventId: id, Objkey: ok } });
      let num = "<the new ActionNumber>";
      if (run.apply) {
        const after = rowsOf(await get(s, "EventActionHandling.svc/FndEventActions?$select=ActionNumber&" + filter("EventLuName eq " + q(lu) + " and EventId eq " + q(id)))).map((x) => String(x.ActionNumber));
        const fresh = after.filter((n) => before.indexOf(n) < 0).sort((x, y) => Number(y) - Number(x));
        if (!fresh.length) { run.note("the new action could not be found when read back - check the event in IFS"); throw Object.assign(new Error("stopped"), { stopped: true }); }
        num = fresh[0];
      }
      await run.step("write the SQL and " + (act.enabled ? "enable" : "keep disabled") + " action " + num, { method: "PATCH", path: actionPath(lu, id, num), body: { SqlStatement: act.sql, ActionEnable: act.enabled } });
    }
  } catch (e) {
    if (!e.stopped) throw e;
    run.note("Stopped at the first failure; the steps before it were made. ifs_env_events shows what exists now.");
    return run.text("Creating " + lu + "." + id);
  }
  if (!run.apply) {
    run.note("Columns are checked against the table once the event exists; DataType comes from IFS, not from this plan.");
    return run.text("");
  }
  const back = await events(hub, { env: a.env, lu, event: id });
  return run.text("Created " + lu + "." + id, ["", back]);
}

// Change one action: its SQL, its enable flag, its description.
async function setAction(hub, a) {
  const s = hub.session(a.env);
  const lu = String(a.lu || ""), id = String(a.event_id || "").toUpperCase(), n = String(a.action_number || "");
  if (!lu || !id || !n) return "Give lu, event_id and action_number (ifs_env_events lists them).";
  if (typeof a.sql === "string" && hiddenIn(a.sql)) return hiddenIn(a.sql) + " Nothing changed.";
  const cur = await call(s, { method: "GET", path: actionPath(lu, id, n) });
  if (!cur.ok) return head(s) + "\n" + errText(cur);
  const body = {};
  if (typeof a.sql === "string") body.SqlStatement = a.sql;
  if (typeof a.enabled === "boolean") body.ActionEnable = a.enabled;
  if (typeof a.description === "string") body.Description = a.description;
  if (!Object.keys(body).length) return "Give sql, enabled or description to change.";
  const c = cur.body || {};
  const gate = await preflight(s, "ifs_env_set_action");
  if (gate) return gate;
  const run = new Run(s, a.apply);
  run.note("Action " + lu + "." + id + " " + n + " (" + c.FndEventActionType + ", " + (c.ActionEnable ? "enabled" : "disabled") + ") now:");
  if (body.SqlStatement != null) {
    if (c.FndEventActionType && c.FndEventActionType !== "ExecuteOnlineSQL") return head(s) + "\nAction " + n + " is " + c.FndEventActionType + ", not Execute Online SQL; its SQL is not changed here.";
    noteDiff(run, c.SqlStatement, body.SqlStatement);
  }
  if (body.ActionEnable != null) run.note("enabled: " + (c.ActionEnable ? "yes" : "no") + " -> " + (body.ActionEnable ? "yes" : "no"));
  if (body.Description != null) run.note("description: " + (c.Description || "") + " -> " + body.Description);
  try { await run.step("update the action", { method: "PATCH", path: actionPath(lu, id, n), body }); }
  catch (e) { if (!e.stopped) throw e; return run.text("Changing action " + n); }
  return run.text("Changed action " + n + " of " + lu + "." + id);
}

// ------------------------------------------------------------------ writes: custom fields
// A persistent custom field on an existing entity: EntityConfigHandling with
// LuType CUSTOM_FIELD - the same calls that are proven live for
// a custom LU (CUSTOM_LU). Custom_Field_Attributes_API.Save__
// creates the entity's configuration row when it has none (25.1.3 source).
const FORMATS = { STRING: ["UNFORMATTED", "UPPERCASE", "LOWERCASE"], NUMBER: ["NORMAL", "DECIMAL", "CURRENCY", "PERCENTAGE"], DATE: ["DATE", "DATETIME", "TIME"] };

async function createCustomField(hub, a) {
  const s = hub.session(a.env);
  const lu = String(a.lu || "").trim(), attr = String(a.attribute || "").trim().toUpperCase();
  const type = String(a.data_type || "STRING").toUpperCase();
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(lu)) return "lu must be the entity's LU name, e.g. CustomerOrder.";
  if (!/^[A-Z][A-Z0-9_]{0,25}$/.test(attr)) return "attribute must be letters, digits and _ - it becomes column CF$_" + (attr || "<NAME>") + ".";
  if (!FORMATS[type]) return "data_type is STRING, NUMBER or DATE here (enumerations, references and read-only fields are made in IFS).";
  const fmt = String(a.format || FORMATS[type][0]).toUpperCase();
  if (FORMATS[type].indexOf(fmt) < 0) return "format for " + type + " is one of " + FORMATS[type].join(", ") + ".";
  if (!a.prompt) return "prompt is the label users see.";
  const len = parseInt(a.length, 10) || 100;
  if (type === "STRING" && (len < 1 || len > 4000)) return "length is 1-4000 for a STRING field.";

  const ex = rowsOf(await get(s, "EntityConfigHandling.svc/CustomFieldAttributesSet?" + filter("Lu eq " + q(lu) + " and AttributeName eq " + q(attr)) + "&$top=2"));
  if (ex.length) return head(s) + "\n" + lu + " already has custom attribute " + attr + ". Nothing changed.";
  const body = {
    Lu: lu, LuType: "CUSTOM_FIELD", AttributeName: attr, Prompt: a.prompt,
    CustomAttributeType: "PERSISTENT_FIELD", DataType: type, DefaultValueType: "NO_DEFAULT_VALUE",
    AlternateKey: false, Insertable: true, Updatable: true, Queryable: true, Lov: false, Indexed: false,
    EnabledOnReports: !!a.on_reports, Private: false, Used: false, Published: false, Multiline: false, ClickableHyperlink: false, Swap: false,
  };
  if (type === "STRING") { body.DataLength = len; body.TextFormat = fmt; }
  if (type === "NUMBER") body.NumberFormat = fmt;
  if (type === "DATE") body.DateFormat = fmt;

  const gate = await preflight(s, "ifs_env_create_custom_field");
  if (gate) return gate;
  const run = new Run(s, a.apply);
  run.note(lu + " has no custom attribute " + attr + " (read just now). It becomes column CF$_" + attr + ".");
  try {
    const st = await run.step("stage the attribute", { method: "POST", path: "EntityConfigHandling.svc/CustomAttributesVirtuals", body });
    const ok = objkeyOf(run, st);
    await run.step("create it", { method: "POST", path: "EntityConfigHandling.svc/CustomAttributesVirtuals(Objkey='" + key(ok) + "')/IfsApp.EntityConfigHandling.CustomAttributesVirtual_CreateCustomAttributes", body: {} });
    await run.step("approve the attribute", { method: "POST", path: "EntityConfigHandling.svc/ApproveAttribute", body: { Lu: lu, LuType: "CUSTOM_FIELD", AttributeName: attr } });
    await run.step("approve " + lu + "'s configuration", { method: "POST", path: "EntityConfigHandling.svc/Approve", body: { Lu: lu, LuType: "CUSTOM_FIELD" } });
    if (a.publish) await run.step("publish " + lu + "'s custom fields (regenerates its _CFT table and _CFV view for everyone)", { method: "POST", path: "EntityConfigHandling.svc/Publish", body: { Lu: lu, LuType: "CUSTOM_FIELD" } });
    else run.note("not published: publish: true does it, or Publish in Entity Configuration. Until then the column does not exist.");
  } catch (e) {
    if (!e.stopped) throw e;
    run.note("Stopped at the first failure; the steps before it were made. ifs_env_custom_fields shows what exists now.");
    return run.text("Creating " + lu + "." + attr);
  }
  const tail = ["", "Proven live for CUSTOM_FIELD up to approve (25R1 DEV, 2026-12-16); publish: true is not yet. The field is not Public (the box in Entity Configuration), as IFS makes a new attribute."];
  if (!run.apply) return run.text("", tail);
  const back = await customFields(hub, { env: a.env, lu, attribute: attr });
  return run.text("Created " + lu + "." + attr, ["", back].concat(tail));
}

// ------------------------------------------------------------------ writes: removing, publishing
// What IFS's own pages send (captured on a 25R1 DEV, 2026-12-16), with the
// 25.1.3 source behind it:
// - An item a configuration package (ACP) holds is not deleted: IFS answers
//   ORA-20110 ...ITEM_CONNECTED_TO_PKG and names the package. Its page takes
//   the item out of the package (RemovePackage) and deletes it again. Here
//   that takes from_package: true - the package then no longer delivers it.
// - An event goes after its actions: each action (RemovePackage, DELETE),
//   then the event (RemovePackage, DELETE).
// - A custom field: DisapproveAttribute; Publish when it was published (its
//   column leaves the entity's views); RemovePackage; DELETE under its
//   configuration (CustomLusSet/CustomFieldAttributesArray). CleanUpData
//   (Custom_Fields_API.Remove_Unused_Columns__) drops every table column no
//   attribute uses, so it runs only when asked (drop_data).
// - Publish (Custom_Fields_API.Deploy__) regenerates the entity's custom
//   fields as approved - everyone's. Unpublish (Undeploy__) would take every
//   custom field of the entity offline, so it is not offered here.
// Events and actions show no package in their projections; it is read as IFS
// reads it (App_Config_Package_API.Get_Item_Package_Name): the item's objkey
// in app_config_package_item. A custom field's read has it (ApplicationPackage).
const ENTITY_CFG = "EntityConfigHandling.svc/";
const cfLuKey = (lu) => "Lu='" + key(lu) + "',LuType=IfsApp.EntityConfigHandling.CustomObjectsType'CUSTOM_FIELD'";
const cfAttrPath = (lu, attr) => ENTITY_CFG + "CustomLusSet(" + cfLuKey(lu) + ")/CustomFieldAttributesArray(" + cfLuKey(lu) + ",AttributeName='" + key(attr) + "')";
const isTrue = (v) => v === true || v === "TRUE" || v === "True";
const HELD = "IFS deletes nothing a configuration package holds. To take it out of the package first, pass from_package: true - the package then no longer delivers it.";

// { event: package name or null, actions: {number: package name} } or { error }
async function eventPackages(s, lu, id) {
  const of = (x) => x + ".event_lu_name = '" + key(lu) + "' AND " + x + ".event_id = '" + key(id) + "'";
  const got = await scratchQuery(s, "SELECT 'EVENT' kind, NULL action_number, p.name package_name FROM fnd_event e, app_config_package_item i, app_config_package p " +
    "WHERE i.configuration_item_id = e.objkey AND p.package_id = i.package_id AND " + of("e") +
    " UNION ALL SELECT 'ACTION', TO_CHAR(a.action_number), p.name FROM fnd_event_action a, app_config_package_item i, app_config_package p " +
    "WHERE i.configuration_item_id = a.objkey AND p.package_id = i.package_id AND " + of("a"), "", 200);
  if (got.error) return { error: got.error };
  const out = { event: null, actions: {} };
  for (const r of rowsOf(got.r)) {
    const v = (n) => { const k = Object.keys(r).find((c) => c.replace(/^C\d+_/, "").toUpperCase() === n); return k ? r[k] : null; };
    if (v("KIND") === "EVENT") out.event = v("PACKAGE_NAME");
    else out.actions[String(v("ACTION_NUMBER"))] = v("PACKAGE_NAME");
  }
  return out;
}

async function removeEvent(hub, a) {
  const s = hub.session(a.env);
  const lu = String(a.lu || "").trim(), id = String(a.event_id || "").trim().toUpperCase();
  const only = a.action_number != null && a.action_number !== "" ? String(a.action_number).trim() : null;
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(lu) || !/^[A-Z0-9_]{1,30}$/.test(id)) return "Give lu and event_id (ifs_env_events lists them); action_number removes only that action.";
  if (only !== null && !/^\d+$/.test(only)) return "action_number is the action's number (ifs_env_events lists them).";
  const ev = await call(s, { method: "GET", path: eventPath(lu, id) });
  if (!ev.ok) return head(s) + "\n" + (ev.status === 404 ? "No event " + lu + "." + id + " - nothing to remove." : errText(ev));
  const e = ev.body || {};
  let acts = rowsOf(await get(s, "EventActionHandling.svc/FndEventActions?$select=" + ACTION_SEL + "&" + filter("EventLuName eq " + q(lu) + " and EventId eq " + q(id)) + "&$top=200"))
    .sort((p, r) => Number(p.ActionNumber) - Number(r.ActionNumber));
  if (only !== null) {
    acts = acts.filter((x) => String(x.ActionNumber) === only);
    if (!acts.length) return head(s) + "\nEvent " + lu + "." + id + " has no action " + only + " - nothing to remove.";
  }
  const pk = await eventPackages(s, lu, id);
  const held = [];
  if (!pk.error) {
    for (const x of acts) if (pk.actions[String(x.ActionNumber)]) held.push("action " + x.ActionNumber + " is in package " + pk.actions[String(x.ActionNumber)]);
    if (only === null && pk.event) held.push("the event is in package " + pk.event);
  }
  if (held.length && !a.from_package) return head(s) + "\nNothing removed: " + held.join("; ") + ". " + HELD;
  const gate = await preflight(s, "ifs_env_remove_event");
  if (gate) return gate;
  const run = new Run(s, a.apply);
  run.note("Event " + lu + "." + id + " - " + (isTrue(e.EventEnable) ? "enabled" : "disabled") + ", fires on " + fires(e) + (e.EventTableName ? " of " + e.EventTableName : "") +
    (only !== null ? "; its action " + only + " goes, the event stays." : "; it goes with its " + acts.length + " action(s)."));
  run.note(pk.error ? "Which packages hold them could not be read (" + one(pk.error, 160) + "); if IFS refuses for a package, the run stops there and names it."
    : held.length ? "Taken out of their package first (from_package): " + held.join("; ") + "."
    : "No configuration package holds " + (only !== null || !acts.length ? "it" : "them") + ".");
  try {
    for (const x of acts) {
      const n = String(x.ActionNumber);
      if (!pk.error && pk.actions[n]) await run.step("take action " + n + " out of package " + pk.actions[n], { method: "POST", path: "EventActionHandling.svc/RemovePackage", body: { EventLuName: lu, EventId: id, ActionNumber: Number(n) } });
      await run.step("delete action " + n + " (" + x.FndEventActionType + (x.Description ? " - " + one(x.Description, 60) : "") + ")", { method: "DELETE", path: actionPath(lu, id, n) });
    }
    if (only === null) {
      if (!pk.error && pk.event) await run.step("take the event out of package " + pk.event, { method: "POST", path: "CustomEventHandling.svc/RemovePackage", body: { EventLuName: lu, EventId: id } });
      await run.step("delete the event", { method: "DELETE", path: eventPath(lu, id) });
    }
  } catch (err) {
    if (!err.stopped) throw err;
    run.note("Stopped at the first failure; the steps before it were done. ifs_env_events shows what is left.");
    return run.text("Removing " + (only !== null ? "action " + only + " of " : "") + lu + "." + id);
  }
  return run.text("Removed " + (only !== null ? "action " + only + " of " : "event ") + lu + "." + id);
}

async function removeCustomField(hub, a) {
  const s = hub.session(a.env);
  const lu = String(a.lu || "").trim(), attr = String(a.attribute || "").trim().toUpperCase();
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(lu) || !/^[A-Z][A-Z0-9_]{0,29}$/.test(attr)) return "Give lu (the entity, e.g. CustomerOrder) and attribute (ifs_env_custom_fields lists them).";
  const rows = rowsOf(await get(s, ENTITY_CFG + "CustomFieldAttributesSet?$select=Lu,LuType,AttributeName,Prompt,Used,Published,ApplicationPackage&" +
    filter("Lu eq " + q(lu) + " and AttributeName eq " + q(attr)) + "&$top=5"));
  const x = rows.find((r) => r.LuType === "CUSTOM_FIELD");
  if (!x) return head(s) + "\n" + (rows.length ? lu + "." + attr + " belongs to a custom LU; that is removed in IFS." : "No custom field " + attr + " on " + lu + " - nothing to remove.");
  const approved = isTrue(x.Used), published = isTrue(x.Published), pkg = x.ApplicationPackage || "";
  if (pkg && !a.from_package) return head(s) + "\nNothing removed: " + lu + "." + attr + " is in package " + pkg + ". " + HELD;
  const gate = await preflight(s, "ifs_env_remove_custom_field");
  if (gate) return gate;
  const run = new Run(s, a.apply);
  run.note(lu + "." + attr + (x.Prompt ? " \"" + x.Prompt + "\"" : "") + " (column CF$_" + attr + ") - " + (approved ? "approved" : "not approved") + ", " + (published ? "published" : "not published") + (pkg ? ", in package " + pkg : ", in no package") + ".");
  if (published) run.note("Publishing " + lu + " without it regenerates its custom fields for everyone, and also publishes any other change approved on " + lu + " that is not published yet.");
  const body = { Lu: lu, LuType: "CUSTOM_FIELD" };
  try {
    if (approved) await run.step("disapprove the attribute", { method: "POST", path: ENTITY_CFG + "DisapproveAttribute", body: Object.assign({}, body, { AttributeName: attr }) });
    if (published) await run.step("publish " + lu + "'s custom fields without it (its column leaves the views)", { method: "POST", path: ENTITY_CFG + "Publish", body });
    if (pkg) await run.step("take it out of package " + pkg, { method: "POST", path: ENTITY_CFG + "RemovePackage", body: Object.assign({}, body, { AttributeName: attr }) });
    await run.step("delete the attribute", { method: "DELETE", path: cfAttrPath(lu, attr) });
    if (a.drop_data && published) await run.step("drop the columns no attribute of " + lu + " uses (CF$_" + attr + " with its data, and any an earlier removal left)", { method: "POST", path: ENTITY_CFG + "CleanUpData", body: Object.assign({}, body, { CanCleanupAll: false }) });
    else if (a.drop_data) run.note("drop_data: nothing to drop - it was never published, so it has no column.");
    else if (published) run.note("Column CF$_" + attr + " and its data stay in " + lu + "'s custom-field table. drop_data: true drops them - IFS's Clean Up Data, which drops every column no attribute uses.");
  } catch (err) {
    if (!err.stopped) throw err;
    run.note("Stopped at the first failure; the steps before it were done. ifs_env_custom_fields shows where it stands.");
    return run.text("Removing " + lu + "." + attr);
  }
  return run.text("Removed " + lu + "." + attr);
}

async function publishCustomFields(hub, a) {
  const s = hub.session(a.env);
  const lu = String(a.lu || "").trim();
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(lu)) return "Give lu: the entity whose custom fields to publish, e.g. CustomerOrder.";
  const cfg = rowsOf(await get(s, ENTITY_CFG + "CustomLusSet?" + filter("Lu eq " + q(lu)) + "&$top=5")).find((r) => r.LuType === "CUSTOM_FIELD");
  if (!cfg) return head(s) + "\n" + lu + " has no custom fields - nothing to publish.";
  const attrs = rowsOf(await get(s, ENTITY_CFG + "CustomFieldAttributesSet?$select=Lu,LuType,AttributeName,Prompt,Used,Published&" + filter("Lu eq " + q(lu)) + "&$top=500"))
    .filter((r) => r.LuType === "CUSTOM_FIELD");
  const waiting = attrs.filter((r) => isTrue(r.Used) && !isTrue(r.Published)).map((r) => r.AttributeName);
  const leaving = attrs.filter((r) => !isTrue(r.Used) && isTrue(r.Published)).map((r) => r.AttributeName);
  if (!waiting.length && !leaving.length && isTrue(cfg.SynchronizedDb)) return head(s) + "\n" + lu + "'s custom fields are published as approved - nothing to publish.";
  const gate = await preflight(s, "ifs_env_publish_custom_fields");
  if (gate) return gate;
  const run = new Run(s, a.apply);
  run.note(lu + ": " + (waiting.length ? "approved, not published yet: " + waiting.join(", ") : "no new field waiting") + (leaving.length ? "; disapproved, leaving the views: " + leaving.join(", ") : "") +
    (isTrue(cfg.SynchronizedDb) ? "." : "; the configuration differs from the database."));
  run.note("Publishing regenerates " + lu + "'s custom-field table, views and package for everyone, with every change approved on it - not only yours.");
  const body = { Lu: lu, LuType: "CUSTOM_FIELD" };
  try {
    if (!isTrue(cfg.UsedDb)) await run.step("approve " + lu + "'s configuration", { method: "POST", path: ENTITY_CFG + "Approve", body });
    await run.step("publish " + lu + "'s custom fields", { method: "POST", path: ENTITY_CFG + "Publish", body });
  } catch (err) {
    if (!err.stopped) throw err;
    return run.text("Publishing " + lu + "'s custom fields");
  }
  if (!run.apply) return run.text("");
  const back = await customFields(hub, { env: a.env, lu });
  return run.text("Published " + lu + "'s custom fields", ["", back.split("\n").slice(0, 2).join("\n")]);
}

// ------------------------------------------------------------------ writes: Quick Reports
// A SQL-statement Quick Report that users run from IFS. Created with the
// scratch report's calls (QuickReportVirtualSet + SaveNewAction, proven live).
// From the 25.1.3 source:
// - Save_New_Action___ (QuickReportHandling.plsvc) creates the report, writes
//   its SQL (IFS validates it there, so a statement it refuses creates
//   nothing), and grants the report's projection to permission set
//   FND_QUICK_REPORTS (Quick_Report_API.Grant_Projec_To_Permission_Set).
// - PublishAction is IFS's own Publish (Quick_Report_API.Publish__): every
//   permission set whose grants cover the views the SQL reads gets it.
// - Insert___/Update___ rebuild the report's metadata themselves, so no
//   Refresh call is needed after a change.
const QR = "QuickReportHandling.svc/";
const QR_SCRATCH_RE = /^IFS MCP Scratch\b/i;

// &NAME parameters as IFS binds them, read the way IFS's Quick Report page reads
// them (panel/sql.js sqlParams): &AO. &APPOWNER. &IAL. are schema prefixes,
// &[M]NAME is mandatory, [&NAME] is the expandable form, and a name glued to
// more text (&NAME%) is a different, unusable name.
function qrParams(sql) {
  const re = /&(\[M\])?([A-Za-z_][A-Za-z0-9_]*)/gi, list = [], by = {};
  let m;
  while ((m = re.exec(sql))) {
    const name = m[2], next = sql.charAt(m.index + m[0].length);
    if (next === "." && ["AO", "APPOWNER", "IAL"].indexOf(name.toUpperCase()) >= 0) continue;
    const k = name.toUpperCase();
    if (!by[k]) { by[k] = { name, mandatory: false, bad: "" }; list.push(by[k]); }
    if (m[1]) by[k].mandatory = true;
    const expandable = sql.charAt(m.index - 1) === "[" && next === "]";
    if (next && !/['\s]/.test(next) && !expandable && !by[k].bad) by[k].bad = next;
  }
  return list;
}

function paramLines(list) {
  if (!list.length) return ["parameters: none"];
  const out = ["parameters users are asked for: " + list.map((p) => p.name + (p.mandatory ? " (mandatory)" : "")).join(", ")];
  for (const p of list.filter((x) => x.bad)) out.push("WARNING: IFS reads &" + p.name + p.bad + " as a parameter named " + p.name + p.bad + ", which no one can fill in. Write '&" + p.name + "' || '" + p.bad + "…' instead.");
  return out;
}

async function qrCategories(s) {
  return rowsOf(await get(s, QR + "ReportCategorySet?$select=CategoryId,Description&$top=1000"));
}

// The category as an id: a number, or a description matched in any case.
async function qrCategory(s, cat) {
  if (cat == null || cat === "") return { id: null };
  const rows = await qrCategories(s);
  const t = String(cat).trim();
  const hits = /^\d+$/.test(t) ? rows.filter((r) => String(r.CategoryId) === t) : rows.filter((r) => String(r.Description || "").toLowerCase() === t.toLowerCase());
  if (hits.length === 1) return { id: Number(hits[0].CategoryId), name: hits[0].Description };
  return { error: (hits.length ? "Several report categories are called " + t : "No report category " + t) + ". Categories: " +
    (rows.map((r) => r.CategoryId + " " + r.Description).join(", ") || "none") + ". New categories are made in IFS (Report Categories)." };
}

// Run the report once, as users would, to prove it answers. Right after a
// report is saved, IFS can answer 400 "Cannot find EntitySet ... QuickReport_<id>"
// for a few seconds, until it has registered the report's projection (25R1 DEV,
// 2026-12-16: the same read answered 5 seconds later), so that answer is
// read again, QR_RUN_WAIT_MS apart.
const QR_RUN_WAIT_MS = 2000, QR_RUN_TRIES = 5;
async function qrTryRun(s, id, params, sqlText) {
  const p = params || {};
  const names = Object.keys(p).filter((n) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n));
  const args = names.map((n) => n + "='" + key(p[n]) + "'").join(",");
  const shown = names.map((n) => n + "=" + q(p[n])).join(",");
  const wait = s.io && s.io.qrRunWaitMs != null ? s.io.qrRunWaitMs : QR_RUN_WAIT_MS;
  const notYet = (x) => (x.status === 400 && /Cannot find EntitySet/i.test(errText(x))) || (x.status === 503 && /MI_MODIFIED_ERROR/.test(errText(x)));
  let r, tries = 0;
  do {
    if (tries) await pause(wait);
    r = await call(s, { method: "GET", path: "QuickReports.svc/QuickReport_" + id + "(" + args + ")?$top=3" });
    tries++;
  } while (notYet(r) && tries < QR_RUN_TRIES);
  if (notYet(r)) return ["test run: IFS had not registered the new report yet after " + Math.round((tries - 1) * wait / 1000) + " s - it is saved; run it from Quick Reports in a moment."];
  if (!r.ok) return ["test run failed: " + errText(r)];
  const { rows, notes } = hideInRows(rowsOf(r), stripSqlComments(String(sqlText || "")), p);
  const out = ["test run" + (shown ? " (" + shown + ")" : "") + ": " + (rows.length ? "it answers; first " + rows.length + " row(s):" : "it answers, with no rows")];
  if (rows.length) {
    const cols = Object.keys(rows[0]).filter((k) => k.indexOf("@") < 0);
    out.push("  " + cols.map((c) => c.replace(/^C\d+_/, "")).join("\t"));
    for (const row of rows) out.push("  " + cols.map((c) => (row[c] == null ? "" : one(val(row[c]), 60))).join("\t"));
    out.push(...notes.map((l) => "  " + l));
  }
  return out;
}

async function qrDetail(s, id) {
  const r = await call(s, { method: "GET", path: QR + "QuickReportSet(QuickReportId=" + id + ")" });
  return r.ok ? r.body : null;
}

function qrShow(s, c, catName) {
  const sqlText = String(c.SqlExpression || "");
  return [head(s) + " Quick Report " + c.QuickReportId + " \"" + c.Description + "\" (" + c.QrType + ")",
    "  category: " + (c.CategoryId != null ? c.CategoryId + (catName ? " " + catName : "") : "none"),
    c.Comments ? "  comments: " + c.Comments : null,
    c.ProjectionName ? "  projection: " + c.ProjectionName + " (run as QuickReports.svc/QuickReport_" + c.QuickReportId + "(…))" : null,
    ...paramLines(qrParams(sqlText)).map((l) => "  " + l),
    "  SQL:", sqlText.split(/\r?\n/).map((l) => "    " + l).join("\n")].filter((l) => l != null).join("\n");
}

async function quickReport(hub, a) {
  const s = hub.session(a.env);
  const id = a.quick_report_id != null && a.quick_report_id !== "" ? String(a.quick_report_id).trim() : "";
  if (id && !/^\d+$/.test(id)) return "quick_report_id is the report's number in IFS.";
  if (a.remove && !id) return "remove needs quick_report_id: the report to delete.";
  if (a.remove && (a.sql != null || a.title != null || a.comments != null || a.category != null || a.publish)) return "remove deletes the report: give it with quick_report_id alone (and apply).";
  const title = a.title != null ? String(a.title).trim() : null;
  if (title !== null && (!title || title.length > 50)) return "title is the name users see: 1-50 characters.";
  if (title && QR_SCRATCH_RE.test(title)) return "That title belongs to a scratch report (its SQL is replaced on every run) - choose another.";
  const comments = a.comments != null ? String(a.comments) : null;
  if (comments && comments.length > 2000) return "comments is 2000 characters at most.";
  let sqlText = null, stripped = false;
  if (a.sql != null) {
    sqlText = stripSqlComments(String(a.sql));
    stripped = sqlText !== String(a.sql).trim().replace(/;\s*$/, "").trim();
    if (!/^(select|with)\b/i.test(sqlText)) return "A Quick Report's SQL is one SELECT or WITH statement.";
    if (hiddenIn(sqlText)) return hiddenIn(sqlText) + " Nothing was saved.";
  }
  const cat = await qrCategory(s, a.category);
  if (cat.error) return head(s) + "\n" + cat.error;

  let run, newId = id, nowSql = sqlText;
  // ---- an existing report: show it, or change it
  if (id) {
    const c = await qrDetail(s, id);
    if (!c) return head(s) + "\nNo Quick Report " + id + " (or it cannot be read).";
    if (c.QrType && c.QrType !== "SQLStatement") return head(s) + "\nQuick Report " + id + " is a " + c.QrType + " report; only SQL statement reports are handled here.";
    if (QR_SCRATCH_RE.test(String(c.Description || ""))) return head(s) + "\nQuick Report " + id + " is a scratch report: its SQL is replaced on every run, so it is not changed here.";
    // removal: the DELETE IFS's own page sends (captured on a 25R1 DEV, 2026-12-16)
    if (a.remove) {
      const gate = await preflight(s, "ifs_env_quick_report");
      if (gate) return gate;
      const rm = new Run(s, a.apply);
      rm.note("Quick Report " + id + " \"" + (c.Description || "") + "\"" + (c.SqlExpression ? ": " + one(c.SqlExpression, 160) : "") + " - users no longer find it in Quick Reports.");
      rm.note("A report a configuration package holds is refused by IFS, which names the package; take it out of the package in IFS first.");
      try { await rm.step("delete the report", { method: "DELETE", path: QR + "QuickReportSet(QuickReportId=" + id + ")" }); }
      catch (e) { if (!e.stopped) throw e; return rm.text("Removing Quick Report " + id); }
      return rm.text("Removed Quick Report " + id);
    }
    const body = {};
    if (sqlText == null) nowSql = c.SqlExpression;
    if (sqlText != null && sqlText !== String(c.SqlExpression || "").trim()) body.SqlExpression = sqlText;
    if (title != null && title !== c.Description) body.Description = title;
    if (comments != null && comments !== (c.Comments || "")) body.Comments = comments;
    if (cat.id != null && cat.id !== Number(c.CategoryId)) body.CategoryId = cat.id;
    if (!Object.keys(body).length && !a.publish) {
      const catName = c.CategoryId != null ? ((await qrCategories(s)).find((r) => String(r.CategoryId) === String(c.CategoryId)) || {}).Description : "";
      return cap(qrShow(s, c, catName) + (sqlText != null || title != null || comments != null || cat.id != null ? "\n(nothing to change: what was given is what it has)" : ""));
    }
    if (body.Description) {
      const dup = rowsOf(await get(s, QR + "QuickReportSet?$select=QuickReportId,Description&" + filter("tolower(Description) eq " + q(body.Description.toLowerCase())) + "&$top=5")).filter((r) => String(r.QuickReportId) !== id);
      if (dup.length) return head(s) + "\nQuick Report " + dup[0].QuickReportId + " already has the title \"" + dup[0].Description + "\". Nothing changed.";
    }
    const gate = await preflight(s, "ifs_env_quick_report");
    if (gate) return gate;
    run = new Run(s, a.apply);
    run.note("Quick Report " + id + " \"" + c.Description + "\" now:");
    if (body.SqlExpression != null) noteDiff(run, c.SqlExpression, body.SqlExpression);
    if (body.Description != null) run.note("title: " + c.Description + " -> " + body.Description);
    if (body.Comments != null) run.note("comments: " + (c.Comments || "(none)") + " -> " + (body.Comments || "(none)"));
    if (body.CategoryId != null) run.note("category: " + (c.CategoryId != null ? c.CategoryId : "none") + " -> " + body.CategoryId + " " + cat.name);
    if (body.SqlExpression != null) for (const l of paramLines(qrParams(sqlText))) run.note(l);
    if (body.SqlExpression != null && stripped) run.note("comments and the closing ; are left out of the SQL: IFS runs it inside its own paging query, where a -- comment would cut it off.");
    try {
      if (Object.keys(body).length) await run.step("update the report", { method: "PATCH", path: QR + "QuickReportSet(QuickReportId=" + id + ")", body });
      if (a.publish) await run.step("publish it (IFS's Publish: every permission set whose grants cover its views gets it)", { method: "POST", path: QR + "PublishAction", body: { QuickReportId: Number(id) } });
    } catch (e) {
      if (!e.stopped) throw e;
      run.note("Stopped at the first failure; the steps before it were made.");
      return run.text("Changing Quick Report " + id);
    }
  } else {
    // ---- a new report
    if (!title || sqlText == null) return "To create a Quick Report give title and sql; to change or show one, give quick_report_id.";
    const dup = rowsOf(await get(s, QR + "QuickReportSet?$select=QuickReportId,Description&" + filter("tolower(Description) eq " + q(title.toLowerCase())) + "&$top=5"));
    if (dup.length) return head(s) + "\nQuick Report " + dup[0].QuickReportId + " already has the title \"" + dup[0].Description + "\". Pass quick_report_id: " + dup[0].QuickReportId + " to change it, or choose another title.";
    const gate = await preflight(s, "ifs_env_quick_report");
    if (gate) return gate;
    run = new Run(s, a.apply);
    run.note("No Quick Report is titled \"" + title + "\" (read just now).");
    for (const l of paramLines(qrParams(sqlText))) run.note(l);
    if (stripped) run.note("comments and the closing ; are left out of the SQL: IFS runs it inside its own paging query, where a -- comment would cut it off.");
    run.note("IFS checks the SQL when it saves the report; a statement it refuses creates nothing.");
    const body = { Description: title, QrType: "SQLStatement", SqlExpression: sqlText };
    if (comments) body.Comments = comments;
    if (cat.id != null) body.CategoryId = cat.id;
    try {
      const st = await run.step("stage the report", { method: "POST", path: QR + "QuickReportVirtualSet", body });
      const ok = objkeyOf(run, st);
      const saved = await run.step("save it (IFS creates it and grants it to permission set FND_QUICK_REPORTS)", { method: "POST", path: QR + "SaveNewAction", body: { Objkey: ok } });
      newId = run.apply ? (saved.body && saved.body.value != null ? String(saved.body.value) : "") : "<the new id>";
      if (run.apply && !newId) { run.note("IFS saved it but did not answer with its id - find it by its title in Quick Reports."); throw Object.assign(new Error("stopped"), { stopped: true }); }
      await run.step("clean up the staging row", { method: "POST", path: QR + "QuickReportVirtualSet(Objkey='" + key(ok) + "')/IfsApp.QuickReportHandling.QuickReportVirtual_CleanupVirtualEntity", body: {} }, null, true);
      if (a.publish) await run.step("publish it (IFS's Publish: every permission set whose grants cover its views gets it)", { method: "POST", path: QR + "PublishAction", body: { QuickReportId: run.apply ? Number(newId) : "<the new id>" } });
    } catch (e) {
      if (!e.stopped) throw e;
      run.note("Stopped at the first failure; the steps before it were made.");
      return run.text("Creating Quick Report \"" + title + "\"");
    }
  }

  const access = a.publish ? "Access: published - every permission set that can read the views it uses has it, plus FND_QUICK_REPORTS."
    : "Access: permission set FND_QUICK_REPORTS (IFS grants it on save). publish: true gives it to every permission set that can read the views it uses.";
  if (!run.apply) return run.text("", ["", access]);
  const after = await qrDetail(s, newId);
  const tail = ["", access];
  if (after) tail.push("", qrShow(s, after, cat.name || ""));
  tail.push(...(await qrTryRun(s, newId, a.params, after ? after.SqlExpression : nowSql)));
  tail.push("Users find it in Aurena under Quick Reports, by its title.");
  return cap(run.text(id ? "Changed Quick Report " + id : "Created Quick Report " + newId + " \"" + title + "\"", tail));
}

// ------------------------------------------------------------------ lobbies
// Lobby Designer's own calls, from a designer session the owner captured
// (2026-12-12) and the 25.1.3 source (Composite_Page_Repository_API):
// - they go to Aurena's web server, not a projection (base "lobby" in
//   client.js), with the same bearer token (a read checked on DEV);
// - the client makes every ID, and each save is an upsert on it;
// - a page keeps only a reference per element (its ID and grid position), so
//   each element is saved first through its own call, and a data source
//   before the element that reads it;
// - a section heading is a group with IsSeparator, its title and an empty
//   Elements, as IFS's own pages have it: a heading group without Elements
//   fails the page save with HTTP 500 in
//   CompositePage.removeProjectionAndGraphDatasources (25R1 DEV, 2026-12-16;
//   the same page without a heading saved, 2026-12-12);
// - a save body is what a read returns, plus Type "sql" and New: true on a
//   new data source and keyType on an element (the designer adds them);
// - a delete sends what a read returned ({Objid, Objversion}, or a data
//   source's whole definition), and nothing cascades;
// - IFS grants each object to the permission set in system setting
//   LOBBY_DEFAULT_GRANT, which is '*' as installed: nothing is granted.
const LOBBY_TYPES = { Counter: { span: 1, cols: 1, types: ["Number"] }, BarChart: { span: 2, cols: 2, types: ["Text", "Number"] } };
const LOBBY_DATA_TYPES = ["Text", "Number"];
const LOBBY_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const LOBBY_COMPONENT = "CONFIG"; // what Lobby Designer gives an object made from scratch
const lb = (method, path, body) => ({ base: "lobby", method, path, body });
const elPath = (id) => "elementinfo/" + id + "?v=" + Math.random();
const lobbyLink = (s, id) => s.env.origin + "/main/ifsapplications/web/lobby/" + id;
const lobbyAuthor = (s) => String((s.tok && s.tok.user) || "").split("@")[0].toUpperCase();
const lobbyStamp = () => { const d = new Date(), p = (n) => String(n).padStart(2, "0"); return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "-" + p(d.getHours()) + "." + p(d.getMinutes()) + "." + p(d.getSeconds()); };
const pick = (o, ks) => { for (const k of ks) if (o[k] != null && o[k] !== "") return String(o[k]); return ""; };
const without = (o, ks) => { const c = Object.assign({}, o); for (const k of ks) delete c[k]; return c; };
const stopped = () => Object.assign(new Error("stopped"), { stopped: true });

async function lobbyPage(s, id) {
  const r = await call(s, lb("GET", id));
  if (!r.ok) return { error: errText(r) };
  const p = r.body && typeof r.body === "object" ? r.body.page || r.body : null;
  return p && p.PageId ? { page: p } : { error: "no lobby page " + id };
}
async function lobbyElement(s, id) {
  const r = await call(s, lb("GET", elPath(id)));
  if (!r.ok) return { error: errText(r) };
  return r.body && typeof r.body === "object" && r.body.ID ? { el: r.body } : { error: "no lobby element " + id };
}
async function lobbyDataSource(s, id) {
  const r = await call(s, lb("GET", "ds-designer-definition/" + id));
  if (!r.ok) return { error: errText(r) };
  const d = r.body && r.body.dataSource;
  return d && d.ID ? { ds: d, usedIn: Array.isArray(r.body.usedInElements) ? r.body.usedInElements : [] } : { error: "no lobby data source " + id };
}

// Every element on a page, in order, and its separators. The repository also
// reads DynamicWidthElements and GroupColumns' elements (Save_Page_Internal___).
function pageElements(page) {
  const out = [];
  const collect = (g, gi) => {
    for (const k of ["Elements", "DynamicWidthElements"]) for (const [type, arr] of Object.entries(g[k] || {})) for (const e of [].concat(arr)) if (e && typeof e === "object" && e.ID) out.push({ group: gi, type, e });
    if (g.GroupColumns && typeof g.GroupColumns === "object") for (const v of Object.values(g.GroupColumns)) for (const c of [].concat(v)) if (c && typeof c === "object") collect(c, gi);
  };
  [].concat((page.Layout && page.Layout.Groups && page.Layout.Groups.Group) || []).forEach((g, gi) => {
    if (!g || typeof g !== "object") return;
    if (g.IsSeparator) out.push({ group: gi, separator: g.SeparatorTitle || "" });
    else collect(g, gi);
  });
  return out;
}

// The page list (overview/Web). Its shape is read loosely: the first array,
// each row's id and title under the names the designer uses elsewhere.
function lobbyRows(body) {
  let arr = Array.isArray(body) ? body : null;
  if (!arr && body && typeof body === "object") arr = Object.values(body).find(Array.isArray) || null;
  return (arr || []).filter((o) => o && typeof o === "object").map((o) => ({
    PageId: pick(o, ["PageId", "pageId", "ID", "Id", "id"]), Title: pick(o, ["PageTitle", "pageTitle", "Title", "title", "Name", "name"]),
    Author: pick(o, ["Author", "author"]), Modified: pick(o, ["LastModified", "lastModified"]) })).filter((x) => x.PageId);
}

// The SQL a data source runs, for a test through the scratch report: lobby
// parameters ($NAME$) are left empty, as an unset page parameter is.
function lobbyTestSql(ds) {
  let t = "SELECT " + ds.Select.DataColumn.map((c, i) => c.Column + " AS c" + (i + 1)).join(", ") + " FROM " + ds.View;
  if (ds.Where) t += " WHERE " + ds.Where;
  if (ds.GroupBy) t += " GROUP BY " + ds.GroupBy;
  if (ds.OrderBy) t += " ORDER BY " + ds.OrderBy;
  return t.replace(/\$[A-Za-z_][A-Za-z0-9_]*\$/g, "");
}

async function lobbyTest(s, ds) {
  const text = lobbyTestSql(ds), got = await scratchQuery(s, text, "", 4);
  if (got.error) return { error: got.error };
  const cols = ds.Select.DataColumn;
  const rows = hideInRows(rowsOf(got.r), text).rows.map((row) => cols.map((c, i) => {
    const k = Object.keys(row).find((x) => new RegExp("^C" + (i + 1) + "_", "i").test(x));
    return c.Name + "=" + (k && row[k] != null ? one(val(row[k]), 40) : "");
  }).join(", "));
  return { line: rows.length ? rows.length + (rows.length > 3 ? "+" : "") + " row(s); " + rows.slice(0, 3).join(" | ") : "no rows" };
}

// IFS selects a data source's columns in an order of its own, so ORDER BY 2 is
// not the second column as given (seen on 25.1.0): the number becomes its text.
function orderText(text, cols) {
  const parts = [""];
  let depth = 0, quoted = false;
  for (const ch of text) {
    if (ch === "'") quoted = !quoted;
    else if (!quoted && ch === "(") depth++;
    else if (!quoted && ch === ")") depth--;
    if (ch === "," && !quoted && depth === 0) parts.push(""); else parts[parts.length - 1] += ch;
  }
  let bad = "";
  const out = parts.map((p) => p.replace(/^(\s*)(\d+)(?=\s*$|\s+(ASC|DESC|NULLS)\b)/i, (m, gap, n) => {
    if (cols[n - 1]) return gap + cols[n - 1].Column;
    bad = "sql.order_by " + n + " names no column: there are " + cols.length + ".";
    return m;
  })).join(",");
  return bad ? { error: bad } : { text: out };
}

// A new SQL data source from {view, columns, where, group_by, order_by}.
function lobbyDsSpec(sp, type) {
  if (!sp || typeof sp !== "object") return { error: "sql is {view, columns, where, group_by, order_by}." };
  const view = String(sp.view || "").trim();
  if (!/^(&AO\.|&APPOWNER\.)?[A-Za-z][A-Za-z0-9_$#]*$/i.test(view)) return { error: "sql.view is one view name, e.g. customer_order or &AO.CUSTOMER_ORDER_JOIN." };
  const list = Array.isArray(sp.columns) ? sp.columns : [];
  if (!list.length || list.length > 20) return { error: "sql.columns lists 1-20 columns: {column, name, data_type}." };
  const T = LOBBY_TYPES[type];
  const cols = [];
  for (const [i, c0] of list.entries()) {
    const c = typeof c0 === "string" ? { column: c0 } : c0 || {};
    const column = String(c.column || "").trim();
    if (!column) return { error: "sql.columns[" + i + "] needs column: a column or an expression." };
    const name = String(c.name || (/^[A-Za-z_][A-Za-z0-9_$#]*$/.test(column) ? column : "")).trim();
    if (!name) return { error: "sql.columns[" + i + "] (" + column + ") needs a name: it is not a plain column." };
    const dt = c.data_type ? String(c.data_type) : T.types[i] || "Text";
    const hit = LOBBY_DATA_TYPES.find((x) => x.toLowerCase() === dt.toLowerCase());
    if (!hit) return { error: "sql.columns[" + i + "] data_type is " + LOBBY_DATA_TYPES.join(" or ") + " (format a date with TO_CHAR)." };
    cols.push({ Column: column, Name: name, DataType: hit });
  }
  const clause = (v, kw) => String(v || "").trim().replace(new RegExp("^" + kw + "\\s+", "i"), "").trim();
  const order = orderText(clause(sp.order_by, "ORDER\\s+BY"), cols);
  if (order.error) return order;
  return { cols, where: clause(sp.where, "WHERE"), groupBy: clause(sp.group_by, "GROUP\\s+BY"), orderBy: order.text, view };
}

const mapped = (c) => ({ Column: c.Column, Name: c.Name, DisplayName: c.Name, Aggregate: "NA", DataType: c.DataType, ConditionalFormats: {} });

function lobbyElementBody(s, p, name, dsId) {
  const it = p.it, base = {
    ElementType: p.type, keyType: p.type, Name: name, ID: p.id, Title: p.title,
    Author: lobbyAuthor(s), LastModified: lobbyStamp(), Locked: false, ClientTypes: "Web", Component: LOBBY_COMPONENT,
    Row: p.pos.Row, Column: p.pos.Column, RowSpan: p.pos.RowSpan, ColumnSpan: p.pos.ColumnSpan,
    Background: "#00FFFFFF", Foreground: "#FF4B4A4D", PassFilterToWebPage: !!it.web_url, UnifiedElement: false, DataSourceId: dsId,
  };
  if (it.web_url) base.WebUrl = String(it.web_url);
  if (p.type === "Counter") {
    if (it.footer) base.Footer = String(it.footer);
    if (it.suffix) base.Suffix = String(it.suffix);
    base.UseKMB = !!it.use_kmb;
    base.ColumnMapping = { MappedColumns: { MappedColumn: [mapped(p.cols[0])] } };
  } else {
    const [x, y] = p.cols;
    Object.assign(base, { Orientation: "HORIZONTAL", ColorStyle: "Default",
      ColumnMapping: { MappedColumns: { MappedColumn: [mapped(x), mapped(y)] } },
      XYDataSeries: { XColumn: { Name: x.Column, Aggregate: "NA" }, YColumn: { Name: y.Column, Aggregate: "NA", DisplayName: y.Name }, TopNOptions: { Enabled: false } },
      OptionalDataSeries: {} });
  }
  return base;
}

function showPage(s, page) {
  const out = [head(s) + " Lobby page \"" + (page.PageTitle || "") + "\" " + page.PageId + (page.Locked ? " (locked: an IFS page)" : ""), "  open: " + lobbyLink(s, page.PageId)];
  for (const k of ["Author", "LastModified", "Component", "Keywords"]) if (page[k]) out.push("  " + k + ": " + page[k]);
  let g = -1, rowNo = 0;
  for (const x of pageElements(page)) {
    if (x.separator != null) { out.push("  -- " + x.separator + " --"); g = x.group; continue; }
    if (x.group !== g) { out.push("  row " + ++rowNo + ":"); g = x.group; }
    const e = x.e;
    out.push("    " + x.type + " \"" + (e.Title || e.Name || "") + "\" " + e.ID + (e.DataSourceId ? " · data source " + e.DataSourceId : "") + " · column " + (e.Column != null ? e.Column : "?") + (e.ColumnSpan > 1 ? ", " + e.ColumnSpan + " wide" : "") + (e.WebUrl ? " · opens " + e.WebUrl : ""));
  }
  for (const [kind, arr] of Object.entries(page.DataSources || {})) for (const d of [].concat(arr)) {
    if (d && d.ID) out.push("  data source \"" + (d.Name || "") + "\" " + d.ID + " (" + (d.Type || kind) + (d.View ? ", " + d.View : d.Projection ? ", " + d.Projection + "." + (d.EntitySet || "") : "") + ")");
  }
  out.push("  (element_id or data_source_id shows one in full)");
  return cap(out.join("\n"));
}

async function showDataSource(s, id, nested) {
  const x = await lobbyDataSource(s, id);
  const pre = nested ? "  " : "";
  if (x.error) return (nested ? "" : head(s) + "\n") + pre + "Data source " + id + ": " + x.error;
  const d = x.ds;
  const out = [(nested ? "  data source" : head(s) + " Lobby data source") + " \"" + (d.Name || "") + "\" " + d.ID + (d.Locked ? " (locked: an IFS one)" : "")];
  if (d.View) out.push(pre + "  view: " + d.View);
  if (d.Projection) out.push(pre + "  projection: " + d.Projection + "." + (d.EntitySet || "") + (d.Filter ? " filter " + d.Filter : ""));
  const cols = (d.Select && [].concat(d.Select.DataColumn || [])) || [];
  if (cols.length) out.push(pre + "  columns:", ...cols.map((c) => pre + "    " + c.Name + " = " + c.Column + " (" + (c.DataType || "?") + ")"));
  for (const [k, label] of [["Where", "where"], ["GroupBy", "group by"], ["OrderBy", "order by"]]) {
    if (d[k]) out.push(pre + "  " + label + ":", ...String(d[k]).split(/\r?\n/).map((l) => pre + "    " + l));
  }
  const ps = d.Parameters && Object.keys(d.Parameters).length ? JSON.stringify(d.Parameters) : "";
  if (ps) out.push(pre + "  parameters: " + one(ps, 300));
  out.push(pre + "  used by " + x.usedIn.length + " element(s)" + (x.usedIn.length ? ": " + x.usedIn.map((u) => (u.displayName || "") + " " + u.id + (u.elementType ? " (" + u.elementType + ")" : "")).join(", ") : ""));
  return out.join("\n");
}

async function showElement(s, id) {
  const x = await lobbyElement(s, id);
  if (x.error) return head(s) + "\nElement " + id + ": " + x.error;
  const e = x.el;
  const out = [head(s) + " Lobby element " + (e.ElementType || "") + " \"" + (e.Title || e.Name || "") + "\" " + e.ID + (e.Locked ? " (locked: an IFS one)" : "")];
  out.push(...fields(e, ["ID", "ElementType", "keyType", "Title", "ColumnMapping", "XYDataSeries", "OptionalDataSeries", "Objid", "Objversion", "Row", "Column", "RowSpan", "ColumnSpan", "Background", "Foreground"]));
  const mc = (e.ColumnMapping && e.ColumnMapping.MappedColumns && [].concat(e.ColumnMapping.MappedColumns.MappedColumn || [])) || [];
  if (mc.length) out.push("  shows: " + mc.map((c) => (c.DisplayName || c.Name || "") + " = " + c.Column).join(", "));
  if (e.XYDataSeries) out.push("  series: x " + ((e.XYDataSeries.XColumn || {}).Name || "?") + ", y " + ((e.XYDataSeries.YColumn || {}).Name || "?"));
  if (e.DataSourceId) out.push(await showDataSource(s, e.DataSourceId, true));
  return cap(out.join("\n"));
}

// The pages whose stored layout names an element, through the scratch report.
async function pagesUsing(s, elId) {
  const got = await scratchQuery(s, "SELECT id FROM composite_page WHERE dbms_lob.instr(value, '" + elId + "') > 0", "", 50);
  if (got.error) return { error: got.error };
  return { ids: rowsOf(got.r).map((r) => { const k = Object.keys(r).find((x) => x[0] !== "@" && /ID$/i.test(x)); return k ? String(r[k]) : ""; }).filter(Boolean) };
}

async function lobbyList(s, a) {
  const r = await call(s, lb("GET", "overview/Web"));
  if (!r.ok) return head(s) + "\n" + errText(r);
  let rows = lobbyRows(r.body);
  if (!rows.length) return cap(head(s) + " The page list came back in a shape this tool does not read yet:\n" + JSON.stringify(r.body, null, 1));
  if (a.search) { const t = String(a.search).toLowerCase(); rows = rows.filter((x) => (x.Title + " " + x.PageId).toLowerCase().indexOf(t) >= 0); }
  const cols = ["Title", "PageId", "Author", "Modified"].filter((c) => rows.some((x) => x[c]));
  return cap([head(s) + " " + rows.length + " lobby pages" + (a.search ? " matching " + a.search : "") + " (pass page_id for one in full):"].concat(table(rows.sort((p, q2) => p.Title.localeCompare(q2.Title)), cols)).join("\n"));
}

async function lobbyCreate(s, a) {
  const title = String(a.title || "").trim();
  if (!title || title.length > 100) return "title is the page's title: 1-100 characters.";
  const items = Array.isArray(a.elements) ? a.elements : [];
  if (!items.length || items.length > 40) return "elements lists what goes on the page (1-40 items): {type, title, sql}, {type, title, data_source_id}, {element_id} or {separator}.";
  const width = Math.min(Math.max(parseInt(a.row_width, 10) || 4, 1), 12);
  const span = (v, def, max) => { const n = parseInt(v, 10); return n >= 1 && n <= max ? n : def; };

  const notes = [];
  const list = await call(s, lb("GET", "overview/Web"));
  if (list.ok) {
    const rows = lobbyRows(list.body);
    const dup = rows.find((x) => x.Title.toLowerCase() === title.toLowerCase());
    if (dup) return head(s) + "\nLobby page " + dup.PageId + " already has the title \"" + dup.Title + "\". Choose another title, or pass page_id: " + dup.PageId + " to see it.";
    notes.push(rows.length ? "No lobby page is titled \"" + title + "\" (read just now)." : "The page list's titles could not be read, so a duplicate title was not checked.");
  } else notes.push("The page list could not be read, so a duplicate title was not checked: " + errText(list));

  // what goes on the page, checked before anything is saved
  const plan = [];
  for (const [i, it] of items.entries()) {
    const n = "elements[" + i + "]";
    if (!it || typeof it !== "object") return n + " is not an object.";
    if (it.separator != null) {
      const t = String(it.separator).trim();
      if (!t) return n + ": a separator needs its title.";
      plan.push({ kind: "separator", title: t });
      continue;
    }
    if (it.element_id) {
      if (!LOBBY_ID_RE.test(String(it.element_id))) return n + ": element_id is a lobby id (letters, digits and -).";
      const x = await lobbyElement(s, String(it.element_id));
      if (x.error) return head(s) + "\n" + n + ": element " + it.element_id + " - " + x.error;
      const type = x.el.ElementType || x.el.keyType;
      if (!type) return head(s) + "\n" + n + ": element " + it.element_id + " does not say what kind it is, so it is not placed here.";
      plan.push({ kind: "existing", type, el: x.el, title: x.el.Title || x.el.Name || "", span: span(it.column_span, x.el.ColumnSpan || 1, 12), rowSpan: span(it.row_span, x.el.RowSpan || 1, 6) });
      continue;
    }
    const T = LOBBY_TYPES[it.type];
    if (!T) return n + ": type is " + Object.keys(LOBBY_TYPES).join(" or ") + ". Another kind of element: build it in Lobby Designer and place it here by element_id.";
    const et = String(it.title || "").trim();
    if (!et || et.length > 100) return n + ": title is the element's heading, 1-100 characters.";
    if (it.web_url != null && !/^(page|lobby|assistant)\/\S+$/.test(String(it.web_url))) return n + ": web_url is an Aurena route such as page/CustomerOrder/Form.";
    const p = { kind: "new", type: it.type, title: et, it, id: crypto.randomUUID(), span: span(it.column_span, T.span, 12), rowSpan: span(it.row_span, 1, 6) };
    if (it.sql) {
      const d = lobbyDsSpec(it.sql, it.type);
      if (d.error) return n + ": " + d.error;
      p.cols = d.cols;
      p.ds = { Name: title + " - " + et, ID: crypto.randomUUID(), Type: "sql", View: d.view, Select: { DataColumn: d.cols } };
      if (d.where) p.ds.Where = d.where;
      if (d.groupBy) p.ds.GroupBy = d.groupBy;
      if (d.orderBy) p.ds.OrderBy = d.orderBy;
      Object.assign(p.ds, { Parameters: {}, Author: "", LastModified: "", Locked: false, Component: LOBBY_COMPONENT, New: true });
      p.dsId = p.ds.ID;
    } else if (it.data_source_id) {
      if (!LOBBY_ID_RE.test(String(it.data_source_id))) return n + ": data_source_id is a lobby id (letters, digits and -).";
      const x = await lobbyDataSource(s, String(it.data_source_id));
      if (x.error) return head(s) + "\n" + n + ": data source " + it.data_source_id + " - " + x.error;
      const have = (x.ds.Select && [].concat(x.ds.Select.DataColumn || [])) || [];
      const want = Array.isArray(it.columns) && it.columns.length ? it.columns.map(String) : null;
      const cols = want ? want.map((w) => have.find((c) => String(c.Column).toLowerCase() === w.toLowerCase() || String(c.Name).toLowerCase() === w.toLowerCase())) : have.slice(0, T.cols);
      if (want && cols.some((c) => !c)) return head(s) + "\n" + n + ": data source " + it.data_source_id + " has columns " + have.map((c) => c.Name + " (" + c.Column + ")").join(", ") + " - columns names some it does not.";
      p.cols = cols.map((c) => ({ Column: c.Column, Name: c.Name, DataType: c.DataType || "Text" }));
      p.dsId = x.ds.ID;
      p.dsName = x.ds.Name;
    } else return n + ": give sql (a new data source for it) or data_source_id (an existing one).";
    if (p.cols.length < T.cols) return n + ": a " + it.type + " needs " + T.cols + " column" + (T.cols > 1 ? "s: the bars' labels, then their values." : ": the value it shows.");
    plan.push(p);
  }
  if (!plan.some((p) => p.kind !== "separator")) return "elements has only separators: give the page at least one element.";

  // each new data source runs once before anything is saved
  const tests = [];
  let failed = 0;
  for (const p of plan.filter((x) => x.ds)) {
    const t = await lobbyTest(s, p.ds);
    if (t.error) failed++;
    tests.push("test run of \"" + p.title + "\": " + (t.error ? "FAILED - " + t.error : t.line));
  }
  if (failed) return [head(s) + " Creating lobby page \"" + title + "\": " + failed + " data source(s) failed their test run, so nothing was saved:"].concat(tests.map((l) => "  " + l),
    "  (the test runs SELECT <columns> FROM <view> WHERE … GROUP BY … ORDER BY … through the scratch Quick Report, with $PARAMETERS$ left empty)").join("\n");

  // the layout: a row of up to row_width columns, a new row after a separator
  const pageId = crypto.randomUUID(), who = lobbyAuthor(s), when = lobbyStamp();
  const groups = [];
  let cur = null, used = 0;
  for (const p of plan) {
    if (p.kind === "separator") { groups.push({ Elements: {}, IsSeparator: true, SeparatorTitle: p.title, SeparatorId: crypto.randomUUID() }); cur = null; continue; }
    if (!cur || (used > 0 && used + p.span > width)) { cur = { Elements: {} }; groups.push(cur); used = 0; }
    p.pos = { Row: 0, Column: used, RowSpan: p.rowSpan, ColumnSpan: p.span };
    used += p.span;
    if (p.kind === "new") {
      if (p.ds) Object.assign(p.ds, { Author: who, LastModified: when });
      p.body = lobbyElementBody(s, p, p.ds ? p.ds.Name : title + " - " + p.title, p.dsId);
    } else p.body = Object.assign(without(p.el, ["Objid", "Objversion"]), p.pos);
    const type = p.type;
    cur.Elements[type] = (cur.Elements[type] || []).concat(without(p.body, ["ElementType", "keyType", "Objid", "Objversion"]));
  }
  const page = { Author: who, ClientTypesPage: "Web", Layout: { Groups: groups.length ? { Group: groups } : {} }, DataSources: {}, Parameters: {},
    PageTitle: title, PageId: pageId, Translations: {}, Locked: false, AurenaLobby: true, Component: LOBBY_COMPONENT, LastModified: when };

  const gate = await preflight(s, "ifs_env_lobby");
  if (gate) return gate;
  const run = new Run(s, a.apply);
  for (const l of notes.concat(tests)) run.note(l);
  for (const p of plan.filter((x) => x.kind === "existing")) run.note("element \"" + p.title + "\" " + p.el.ID + " (" + p.type + ") is placed as it is: it stays one element, shown on every page that has it.");
  const saved = [];
  try {
    for (const p of plan.filter((x) => x.kind === "new")) {
      if (p.ds) {
        await run.step("save data source \"" + p.ds.Name + "\" " + p.ds.ID, lb("POST", "data-source/save/sql/" + p.ds.ID, p.ds));
        if (run.apply) saved.push("data source " + p.ds.ID);
      }
      await run.step("save " + p.type + " \"" + p.title + "\" " + p.id + (p.ds ? "" : " on data source \"" + p.dsName + "\""), lb("POST", elPath(p.id), p.body));
      if (run.apply) saved.push("element " + p.id);
    }
    await run.step("save the page \"" + title + "\" " + pageId, lb("POST", "save/" + pageId, page));
  } catch (e) {
    if (!e.stopped) throw e;
    run.note("Stopped at the first failure. Saved before it: " + (saved.length ? saved.join(", ") + " - remove: true with element_id, then data_source_id, removes each." : "nothing."));
    return run.text("Creating lobby page \"" + title + "\"");
  }
  const access = "Who sees it: IFS grants each new object to the permission set in system setting LOBBY_DEFAULT_GRANT; as installed it is *, and nothing is granted. Whether people without a grant see the page is not tested.";
  if (!run.apply) return cap(run.text("", ["", "Layout: rows of " + width + " columns (row_width); a Counter takes 1, a BarChart 2 (column_span).", access,
    "Proven on a 25R1 DEV (2026-12-16): the saves, a section heading, and remove with_parts."]));
  const back = await lobbyPage(s, pageId);
  return cap(run.text("Created lobby page \"" + title + "\"", ["", back.error ? "Read back: " + back.error : showPage(s, back.page), access]));
}

async function lobbyRemove(s, a) {
  const gate = await preflight(s, "ifs_env_lobby");
  if (gate) return gate;
  const run = new Run(s, a.apply);
  const steps = [];
  const kept = [];
  const elementStep = async (id, title, pagesOk) => {
    const x = await lobbyElement(s, id);
    if (x.error) { kept.push("element " + id + ": " + x.error); return null; }
    if (x.el.Locked) { kept.push("element \"" + (x.el.Title || x.el.Name) + "\" " + id + " is locked (an IFS one)"); return null; }
    const used = await pagesUsing(s, id);
    if (used.error) { kept.push("element \"" + (x.el.Title || x.el.Name) + "\" " + id + ": which pages use it could not be read (" + used.error + ")"); return null; }
    const others = used.ids.filter((p) => pagesOk.indexOf(p) < 0);
    if (others.length) { kept.push("element \"" + (x.el.Title || x.el.Name) + "\" " + id + " is on page(s) " + others.join(", ")); return null; }
    if (!x.el.Objid) { kept.push("element " + id + ": its read gave no Objid"); return null; }
    steps.push(["remove element \"" + (x.el.Title || x.el.Name || title || "") + "\" " + id, lb("DELETE", "element/" + id, { Objid: x.el.Objid, Objversion: x.el.Objversion })]);
    return x.el;
  };
  const dsStep = async (id, elsOk) => {
    const x = await lobbyDataSource(s, id);
    if (x.error) { kept.push("data source " + id + ": " + x.error); return; }
    if (x.ds.Locked) { kept.push("data source \"" + x.ds.Name + "\" " + id + " is locked (an IFS one)"); return; }
    const others = x.usedIn.filter((u) => elsOk.indexOf(u.id) < 0);
    if (others.length) { kept.push("data source \"" + x.ds.Name + "\" " + id + " is used by element(s) " + others.map((u) => u.id).join(", ")); return; }
    if (!x.ds.Objid) { kept.push("data source " + id + ": its read gave no Objid"); return; }
    steps.push(["remove data source \"" + x.ds.Name + "\" " + id, lb("DELETE", "data-source/delete/" + id, x.ds)]);
  };

  let what;
  if (a.page_id) {
    const x = await lobbyPage(s, String(a.page_id));
    if (x.error) return head(s) + "\nPage " + a.page_id + ": " + x.error;
    const pg = x.page;
    what = "lobby page \"" + pg.PageTitle + "\" " + pg.PageId;
    if (pg.Locked) return head(s) + "\nLobby page \"" + pg.PageTitle + "\" is locked (an IFS page) - not removed here.";
    if (!pg.Objid) return head(s) + "\nThe read of page " + pg.PageId + " gave no Objid, which its delete needs. Nothing removed.";
    const els = [...new Map(pageElements(pg).filter((y) => y.e).map((y) => [y.e.ID, y.e])).values()];
    run.note("Lobby page \"" + pg.PageTitle + "\" " + pg.PageId + " holds " + els.length + " element(s).");
    steps.push(["remove the page", lb("DELETE", "remove/" + pg.PageId, { Objid: pg.Objid, Objversion: pg.Objversion })]);
    if (a.with_parts) {
      const gone = [];
      for (const e of els) { const el = await elementStep(e.ID, e.Title, [pg.PageId]); if (el) gone.push(el); }
      const dss = [...new Set(gone.map((e) => e.DataSourceId).filter(Boolean))];
      for (const d of dss) await dsStep(d, gone.map((e) => e.ID));
    } else if (els.length) run.note("Its elements and their data sources are kept (with_parts: true also removes the ones nothing else uses).");
  } else if (a.element_id) {
    what = "element " + a.element_id;
    await elementStep(String(a.element_id), "", []);
  } else if (a.data_source_id) {
    what = "data source " + a.data_source_id;
    await dsStep(String(a.data_source_id), []);
  } else return "remove: true needs page_id, element_id or data_source_id.";

  for (const k of kept) run.note("kept: " + k);
  if (!steps.length) return [head(s) + " Nothing to remove for " + what + ":"].concat(run.lines).join("\n");
  try { for (const [label, req] of steps) await run.step(label, req); }
  catch (e) { if (!e.stopped) throw e; run.note("Stopped at the first failure; the steps before it were made."); return run.text("Removing " + what); }
  return run.text("Removed " + what);
}

async function lobby(hub, a) {
  const s = hub.session(a.env);
  for (const k of ["page_id", "element_id", "data_source_id"]) if (a[k] != null && a[k] !== "" && !LOBBY_ID_RE.test(String(a[k]))) return k + " is a lobby id: letters, digits and -.";
  if (a.remove) return lobbyRemove(s, a);
  if (a.title != null || a.elements != null) return lobbyCreate(s, a);
  if (a.page_id) { const x = await lobbyPage(s, String(a.page_id)); return x.error ? head(s) + "\nPage " + a.page_id + ": " + x.error : showPage(s, x.page); }
  if (a.element_id) return showElement(s, String(a.element_id));
  if (a.data_source_id) return showDataSource(s, String(a.data_source_id));
  return lobbyList(s, a);
}

// The building blocks permissions.js and pageconfig.js share with these tools.
const helpers = { Run, rowsOf, clean, val, one, table, fields, cap, get, head, objkeyOf, scratchQuery, preflight };

module.exports = { hideLogins, hideInRows, status, login, setup, check, get: getTool, sql, exportCsv, describe, navigator, events, customFields, createEvent, setAction, createCustomField, removeEvent, removeCustomField, publishCustomFields, quickReport, lobby, stripSqlComments, qrParams, lobbyTestSql, helpers };
