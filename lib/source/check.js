"use strict";
// ifs_check: a customer-layer solution (a Developer Studio workspace, or any
// folder or file of one) checked against the release's Core source before it
// is deployed, and - with env - against what the environment runs after.
//
// Read only. The workspace is read from disk; which files changed comes from
// git status / git diff with GIT_OPTIONAL_LOCKS=0, so git does not even
// refresh its index file. The environment is read through the scratch Quick
// Report (all_objects, all_errors).
//
// What it checks:
//   PL/SQL (.plsql .plsvc .rdf): every @Override / @Overtake has its method in
//     Core with the same parameters; every $SEARCH block of an overtake is
//     still in Core's method (the code generator fails when it is not); a full
//     overtaken copy is compared with Core's method; a method that Core also
//     has needs @Override or @Overtake; every Package.Method call names a
//     method that exists, with arguments one of its overloads takes.
//   .views: an overtaken or overridden view exists in Core; an overtaken one
//     keeps Core's annotations (@SecurityCheck, @RmcomAccessCheck …), its
//     $SEARCH blocks match, and a full copy is compared with Core's view (an
//     @Override only adds columns and keeps Core's annotations); the calls in it.
//   .projection / .fragment / .client: @Override targets, included fragments,
//     a client's projection.
//   .entity: referenced entities and enumerations exist.
//   any file: whether it is identical to Core's file of the same path.

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const names = require("./names");
const plsql = require("./plsql");
const marble = require("./marble");
const xml = require("./xml");
const report = require("./report");
const CC = require("./client-check");

const MAX_OUT = 14000;
const MAX_FILES = 3000;
const PLSQL = new Set([".plsql", ".plsvc", ".rdf"]);
const RULES = new Set([".plsql", ".plsvc", ".rdf", ".views", ".entity", ".enumeration", ".utility", ".projection", ".fragment", ".client"]);
const ALL_KINDS = new Set([...RULES, ".report", ".rdl", ".ini"]);
const CALL_RE = /\b([A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9#$]+)*_(?:API|SYS|SVC|RPI|CFP))\.([A-Za-z][A-Za-z0-9_#$]*)/g;
// Public methods the code generator writes into an entity's or an
// enumeration's package; Get_<Attribute> and Get_<Attribute>_Db are checked
// against the entity's attributes.
const GEN_PUBLIC = new Set(["new__", "modify__", "remove__", "lock__", "get", "exists", "exist", "exist_db", "exists_db", "get_objstate", "get_objevents", "get_state",
  "get_by_rowkey", "get_objkey", "get_key_by_rowkey", "get_obj_state", "language_refreshed", "init", "finite_state_decode__", "finite_state_encode__",
  "enumerate_states__", "enumerate_events__", "finite_state_events__", "enumerate", "enumerate_db", "enumerate_client_and_db", "decode", "encode", "get_db_value", "get_client_value",
  "get_db_values", "get_client_values", "get_description"]);
const TYPE_NAME = /(^public_rec$|_rec$|_arr$|_tab$|_table$|_type$|_list$|_collection$)/i;

// Tests replace these.
const io = {
  git: (root, args) => execFileSync("git", ["-C", root].concat(args), {
    encoding: "utf8", maxBuffer: 64 * 1024 * 1024, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: Object.assign({}, process.env, { GIT_OPTIONAL_LOCKS: "0" }),
  }),
  // One read-only query in env: { head, rows } with the C1_ prefixes dropped.
  query: async (hub, env, sql, top) => {
    const L = require("../tools").helpers;
    const s = hub.session(env);
    const got = await L.scratchQuery(s, sql, "", top);
    if (got.error) throw new Error(got.error);
    const rows = L.rowsOf(got.r).map((r) => {
      const o = {};
      for (const k of Object.keys(r)) if (k.indexOf("@") < 0) o[k.replace(/^C\d+_/, "").toUpperCase()] = r[k];
      return o;
    });
    return { head: L.head(s), rows };
  },
};

// ------------------------------------------------------------------ text helpers
const slash = (p) => p.split(path.sep).join("/");
const lower = (s) => String(s || "").toLowerCase();
const short = (s, n) => { s = String(s).replace(/\s+/g, " ").trim(); return s.length > (n || 140) ? s.slice(0, n || 140) + " …" : s; };
const plural = (n, w) => n + " " + w + (n === 1 ? "" : "s");

// Code with comments removed and string contents blanked; offsets and line
// breaks stay where they were, so a position still names its line.
function blankCode(text) {
  let out = "";
  const n = text.length;
  let i = 0;
  while (i < n) {
    const c = text[i], d = text[i + 1];
    if (c === "-" && d === "-") { while (i < n && text[i] !== "\n") { out += " "; i++; } continue; }
    if (c === "/" && d === "*") {
      const j = text.indexOf("*/", i + 2);
      const e = j < 0 ? n : j + 2;
      out += text.slice(i, e).replace(/[^\n]/g, " ");
      i = e;
      continue;
    }
    if (c === "'") {
      out += "'"; i++;
      while (i < n) {
        if (text[i] === "'") { if (text[i + 1] === "'") { out += "  "; i += 2; continue; } out += "'"; i++; break; }
        out += text[i] === "\n" ? "\n" : " ";
        i++;
      }
      continue;
    }
    out += c; i++;
  }
  return out;
}

// The text inside the bracket that opens at `open`, or null.
function inside(t, open) {
  let depth = 0;
  for (let i = open; i < t.length; i++) {
    if (t[i] === "(") depth++;
    else if (t[i] === ")") { depth--; if (!depth) return t.slice(open + 1, i); }
  }
  return null;
}

function splitTop(s) {
  const out = [];
  let depth = 0, cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && !depth) { out.push(cur); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim() || out.length) out.push(cur);
  return out;
}

// A signature's parameters: [{ name, opt }], or [] for none.
function paramsOf(sig) {
  const t = blankCode(sig.join("\n"));
  const open = t.indexOf("(");
  const ret = t.search(/\bRETURN\b/i);
  if (open < 0 || (ret >= 0 && ret < open)) return [];
  const body = inside(t, open);
  if (body === null) return null;
  return splitTop(body).map((p) => {
    const w = p.trim().split(/\s+/);
    return { name: lower(w[0]), opt: /\bDEFAULT\b|:=/i.test(p) };
  }).filter((p) => p.name);
}

const paramText = (ps) => "(" + ps.map((p) => (p.opt ? "[" + p.name + "]" : p.name)).join(", ") + ")";

// Does a call with these arguments fit this parameter list?
function fits(ps, args) {
  const pos = [];
  const named = [];
  for (const a of args) { const m = /^\s*([A-Za-z][\w$#]*)\s*=>/.exec(a); if (m) named.push(lower(m[1])); else if (!named.length) pos.push(a); else return false; }
  if (pos.length > ps.length) return false;
  for (const n of named) { const i = ps.findIndex((p) => p.name === n); if (i < 0 || i < pos.length) return false; }
  return ps.every((p, i) => p.opt || i < pos.length || named.indexOf(p.name) >= 0);
}

// Code lines to compare: comments gone, blanks gone, spacing collapsed.
function codeLines(lines, first) {
  return blankCode(lines.join("\n")).split("\n")
    .map((t, i) => ({ n: first + i, t: t.replace(/\s+/g, " ").trim(), raw: lines[i] }))
    .filter((x) => x.t);
}

// Longest common subsequence of two line lists: [["=", i, j] | ["-", i] | ["+", j]].
function diff(a, b) {
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const A = a.slice(s, a.length - e), B = b.slice(s, b.length - e);
  const n = A.length, m = B.length;
  if (n * m > 4e6) return null;
  const W = m + 1;
  const dp = new Uint32Array((n + 1) * W);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    dp[i * W + j] = A[i] === B[j] ? dp[(i + 1) * W + j + 1] + 1 : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1]);
  }
  const ops = [];
  for (let k = 0; k < s; k++) ops.push(["=", k, k]);
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { ops.push(["=", s + i, s + j]); i++; j++; }
    else if (dp[(i + 1) * W + j] >= dp[i * W + j + 1]) { ops.push(["-", s + i]); i++; }
    else { ops.push(["+", s + j]); j++; }
  }
  for (; i < n; i++) ops.push(["-", s + i]);
  for (; j < m; j++) ops.push(["+", s + j]);
  for (let k = 0; k < e; k++) ops.push(["=", a.length - e + k, b.length - e + k]);
  return ops;
}

// Core's lines against the Cust copy's: a count, and the changed lines with
// their line numbers (Core :n, Cust :n), at most `max` of them.
function diffText(core, cust, max) {
  const ops = diff(core.map((x) => x.t), cust.map((x) => x.t));
  if (!ops) return { summary: "too different to compare line by line (" + core.length + " and " + cust.length + " code lines)", lines: [] };
  const minus = ops.filter((o) => o[0] === "-").length, plus = ops.filter((o) => o[0] === "+").length;
  if (!minus && !plus) return { summary: "the same code as Core's (comments and spacing aside)", lines: [], same: true };
  const lines = [];
  let shown = 0;
  for (const o of ops) {
    if (o[0] === "=") continue;
    if (shown++ >= max) continue;
    lines.push(o[0] === "-" ? "- Core :" + core[o[1]].n + "  " + short(core[o[1]].raw) : "+ Cust :" + cust[o[1]].n + "  " + short(cust[o[1]].raw));
  }
  if (shown > max) lines.push("… " + (shown - max) + " more changed lines (detail with this name shows them all)");
  return { summary: plural(minus, "Core line") + " not in the copy, " + plural(plus, "line") + " added (comments and spacing aside)", lines };
}

// The search blocks of an overtake: $SEARCH <text> $REPLACE|$APPEND <code>
// $END, or $PREPEND <code> $SEARCH <text> $END. $IF … $END (conditional
// compilation) inside a block is nested, not its end.
const SECTION = new Set(["SEARCH", "REPLACE", "APPEND", "PREPEND"]);
function searchBlocks(lines, first) {
  const out = [];
  let cur = null, sec = "", depth = 0;
  lines.forEach((raw, i) => {
    const kw = /^\$([A-Z]+)\b/i.exec(raw.trim());
    const k = kw ? kw[1].toUpperCase() : "";
    if (!cur) {
      if (!SECTION.has(k)) return;
      cur = { line: first + i, search: null, how: "", twice: false };
      depth = 0;
    } else {
      if (k === "IF") depth++;
      if (k === "END") {
        if (depth) depth--;
        else { out.push(cur); cur = null; return; }
      }
    }
    if (!depth && SECTION.has(k)) {
      if (k === "SEARCH") { if (cur.search) cur.twice = true; cur.search = []; }
      else { if (cur.how) cur.twice = true; cur.how = k; }
      sec = k;
      return;
    }
    if (sec === "SEARCH") cur.search.push(raw);
  });
  if (cur) { cur.open = true; out.push(cur); }
  return out;
}

const flat = (s) => lower(s).replace(/\s+/g, " ").trim();

// Each $SEARCH block against Core's text: [{ sev, text }].
function checkSearches(blocks, coreText, what) {
  const out = [];
  const hay = flat(coreText);
  const coreLines = new Set(coreText.split(/\r?\n/).map(flat).filter(Boolean));
  for (const b of blocks) {
    const at = "$SEARCH block at :" + b.line;
    if (b.open) { out.push({ sev: "PROBLEM", text: at + " has no $END" }); continue; }
    if (!b.search) { out.push({ sev: "PROBLEM", text: at + " has " + "$" + b.how + " but no $SEARCH before its $END" }); continue; }
    if (!b.how) { out.push({ sev: "PROBLEM", text: at + " has no $REPLACE, $APPEND or $PREPEND before its $END" }); continue; }
    if (b.twice) { out.push({ sev: "PROBLEM", text: at + " has two $SEARCH or two $REPLACE/$APPEND/$PREPEND sections before its $END" }); continue; }
    const needle = flat(b.search.join("\n"));
    if (!needle) { out.push({ sev: "PROBLEM", text: at + " searches for nothing" }); continue; }
    let count = 0;
    for (let p = hay.indexOf(needle); p >= 0; p = hay.indexOf(needle, p + 1)) count++;
    if (count === 1) { out.push({ sev: "ok", text: at + " (" + plural(b.search.filter((l) => l.trim()).length, "line") + ", " + b.how + ") is found in " + what }); continue; }
    if (count > 1) { out.push({ sev: "WARN", text: at + " matches " + count + " places in " + what + " - make it longer so it names one" }); continue; }
    const missing = b.search.filter((l) => flat(l) && !coreLines.has(flat(l)));
    out.push({ sev: "PROBLEM", text: at + " is not in " + what + " - the code generator fails on it." +
      (missing.length ? " Lines Core no longer has: " + missing.slice(0, 3).map((l) => "\"" + short(l, 100) + "\"").join(", ") + (missing.length > 3 ? " …" : "")
        : " Every line is in Core, but not together in this order (Core changed around them)") });
  }
  return out;
}

// ------------------------------------------------------------------ the files to check
function findRoot(abs) {
  const isDir = fs.statSync(abs).isDirectory();
  const dir = isDir ? abs : path.dirname(abs);
  if (isDir && fs.existsSync(path.join(dir, "workspace", ".git"))) return { root: path.join(dir, "workspace"), scope: path.join(dir, "workspace"), git: true };
  for (let d = dir; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, ".git"))) return { root: d, scope: abs, git: true };
    if (path.dirname(d) === d) break;
  }
  return { root: dir, scope: abs, git: false };
}

function walk(dir, list, cap) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
  for (const d of entries) {
    if (d.name === ".git" || d.name === "node_modules") continue;
    const p = path.join(dir, d.name);
    if (d.isDirectory()) walk(p, list, cap);
    else if (ALL_KINDS.has(path.extname(d.name).toLowerCase())) list.push(p);
    if (list.length > cap) return;
  }
}

function gitChanged(root, scopeRel, since) {
  const spec = scopeRel ? ["--", scopeRel] : [];
  const out = new Map();
  if (since) {
    const parts = io.git(root, ["diff", "--name-status", "-z", "--no-renames", since].concat(spec)).split("\0");
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const st = parts[i], f = parts[i + 1];
      if (f) out.set(f, st[0] === "A" ? "new since " + since : st[0] === "D" ? "deleted" : "changed since " + since);
    }
  }
  const parts = io.git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"].concat(spec)).split("\0");
  for (const e of parts) {
    if (e.length < 4) continue;
    const xy = e.slice(0, 2), f = e.slice(3);
    out.set(f, xy === "??" ? "new, not committed" : /D/.test(xy) ? "deleted" : /A/.test(xy) ? "added, not committed" : "changed, not committed");
  }
  return [...out].map(([rel, status]) => ({ rel, status })).sort((a, b) => (a.rel < b.rel ? -1 : 1));
}

function selectFiles(a) {
  const given = String(a.path || "").trim();
  if (!given) throw new Error("path is required: a solution workspace (or its Developer Studio project folder), a folder in it, or one file.");
  const abs = path.resolve(given);
  if (!fs.existsSync(abs)) throw new Error("No such file or folder: " + abs);
  const where = findRoot(abs);
  const isFile = fs.statSync(abs).isFile();
  const mode = a.files === "all" || isFile || !where.git ? "all" : "changed";
  if (a.since && !/^[A-Za-z0-9_][\w.\/~^@{}-]*$/.test(String(a.since))) throw new Error("since must be a git ref: a branch, tag or commit");
  let files;
  if (mode === "changed") {
    const scopeRel = slash(path.relative(where.root, where.scope));
    try { files = gitChanged(where.root, scopeRel === "" ? "" : scopeRel, a.since ? String(a.since) : ""); } catch (e) {
      throw new Error("git could not list the changes in " + where.root + ": " + short(e.stderr || e.message, 300));
    }
  } else if (isFile) {
    files = [{ rel: slash(path.relative(where.root, abs)), status: "" }];
  } else {
    const list = [];
    walk(where.scope, list, MAX_FILES * 20);
    files = list.map((p) => ({ rel: slash(path.relative(where.root, p)), status: "" }));
  }
  return { root: where.root, scope: where.scope, mode, files, git: where.git };
}

// ------------------------------------------------------------------ the release
class Ctx {
  constructor(store, root, detail) {
    this.store = store;
    this.idx = store.idx;
    this.root = root;
    this.detail = detail ? lower(detail) : "";
    this.texts = new Map();
    this.ws = new Map(); // package key -> [{ name, line, text, rel }] from the files being checked
    this._wsFiles = null;
  }

  coreRoot() { return this.store.roots.Core || ""; }

  // Core's file at the same path, the -Cust suffix dropped.
  corePath(rel) {
    if (!this.coreRoot()) return null;
    const p = path.join(this.coreRoot(), rel.replace(/-Cust(\.[^./]+)$/i, "$1"));
    return fs.existsSync(p) ? p : null;
  }

  code(f) {
    if (!this.texts.has(f)) { let t = ""; try { t = this.store.code(f); } catch (e) { /* moved */ } this.texts.set(f, t); }
    return this.texts.get(f);
  }

  // Lower-case base names of the workspace's model and PL/SQL files, so a
  // package new in this solution is found even though the index lacks it.
  wsFiles() {
    if (!this._wsFiles) {
      const m = (this._wsFiles = new Map());
      const list = [];
      // Only a repository is a workspace; a loose folder (a file copied
      // somewhere) is not walked.
      if (this.repo) walk(this.root, list, 200000);
      for (const p of list) {
        const ext = path.extname(p).toLowerCase();
        if (ext !== ".plsql" && ext !== ".plsvc" && ext !== ".entity" && ext !== ".enumeration" && ext !== ".utility" && ext !== ".fragment" && ext !== ".projection" && ext !== ".client") continue;
        const k = names.key(path.basename(p).replace(/\.[^.]+$/, "").replace(/-Cust$/i, "")) + ext;
        if (!m.has(k)) m.set(k, p);
      }
    }
    return this._wsFiles;
  }

  // The package a PL/SQL file builds: { key, name }.
  pkgOfFile(rel, text) {
    const ext = path.extname(rel).toLowerCase();
    const lu = path.basename(rel).replace(/\.[^.]+$/, "").replace(/-Cust$/i, "");
    if (ext === ".rdf") {
      const r = report.parseRdf(text);
      return r.pkg ? { key: names.key(r.pkg), name: r.pkg, lu: r.view || lu } : null;
    }
    if (ext === ".plsvc") {
      const k = names.key(lu) + "svc";
      return { key: k, name: this.idx.packages[k] ? this.idx.packages[k].n : names.luSnake(lu) + "_SVC", lu };
    }
    for (const k of [names.key(lu) + "api", names.key(lu) + "sys"]) if (this.idx.packages[k]) return { key: k, name: this.idx.packages[k].n, lu };
    const u = (this.idx.utils[names.key(lu)] || []).find((r) => r.p);
    if (u) return { key: names.key(u.p), name: u.p, lu };
    return { key: names.key(lu) + "api", name: names.luSnake(lu) + "_API", lu };
  }

  // The package and, for a projection's _SVC, the _SVC packages of every
  // fragment it includes: a fragment's .plsvc code is built into each
  // projection that includes it.
  family(pk) {
    if (!/svc$/.test(pk)) return [pk];
    if (!this._family) this._family = new Map();
    if (this._family.has(pk)) return this._family.get(pk);
    const out = [pk];
    const seen = new Set();
    const queue = [pk.slice(0, -3)];
    while (queue.length && seen.size < 200) {
      const k = queue.shift();
      if (seen.has(k)) continue;
      seen.add(k);
      const texts = [];
      for (const map of ["projections", "fragments"]) for (const r of this.store.recs(map, k)) { try { texts.push(this.store.read(r.f)); } catch (e) { /* moved */ } }
      for (const ext of [".projection", ".fragment"]) { const w = this.wsFiles().get(k + ext); if (w) { try { texts.push(fs.readFileSync(w, "utf8")); } catch (e) { /* unreadable */ } } }
      for (const t of texts) for (const n of includesOf(t)) {
        const fk = names.key(n);
        if (!seen.has(fk)) queue.push(fk);
        if ((this.idx.packages[fk + "svc"] || this.ws.has(fk + "svc")) && out.indexOf(fk + "svc") < 0) out.push(fk + "svc");
      }
    }
    this._family.set(pk, out);
    return out;
  }

  // A package's methods from its file elsewhere in the workspace (outside
  // the folder being checked): the workspace is newer than the index.
  wsLoad(pk) {
    if (this.ws.has(pk)) return;
    const m = /^(.+)(api|sys|svc)$/.exec(pk);
    const f = m && this.wsFiles().get(m[1] + (m[2] === "svc" ? ".plsvc" : ".plsql"));
    const list = [];
    if (f) {
      try {
        const text = fs.readFileSync(f, "utf8");
        for (const x of plsql.scanMethods(text)) list.push({ name: x.name, line: x.line, text, rel: slash(path.relative(this.root, f)) });
      } catch (e) { /* unreadable */ }
    }
    this.ws.set(pk, list);
  }

  // Every definition of a method: [{ layer, name, text, line, where }].
  defs(pk, method) {
    const mk = lower(method);
    const out = [];
    for (const k of this.family(pk)) {
      this.wsLoad(k);
      const p = this.idx.packages[k];
      if (p) for (const s of p.src) for (const e of s.m) {
        if (lower(e[0]) !== mk) continue;
        out.push({ layer: s.l, name: e[0], text: this.code(s.f), line: e[1], where: this.store.where(s.f, e[1]) + (k !== pk ? " (fragment " + p.lu + ")" : "") });
      }
      for (const e of this.ws.get(k) || []) if (lower(e.name) === mk) out.push({ layer: "workspace", name: e.name, text: e.text, line: e.line, where: e.rel + ":" + e.line });
    }
    return out;
  }

  hasCore(pk) {
    return this.family(pk).some((k) => { const p = this.idx.packages[k]; return !!(p && p.src.some((s) => s.l === "Core")); });
  }

  // The entity behind an _API package key, if the model has one.
  entityOf(pk) {
    if (!/api$/.test(pk)) return null;
    const ek = pk.slice(0, -3);
    return this.idx.entities[ek] ? ek : null;
  }

  // Methods generated from an entity's model: Get_<Attribute> and
  // Get_<Attribute>_Db, cut to 30 characters with the _Db kept
  // (Get_Print_Tax_In_Base_Curre_Db), and one <Event>__ per state event
  // (Release__). The workspace's own overlay of the entity counts too.
  getters(ek) {
    if (!this._getters) this._getters = new Map();
    if (!this._getters.has(ek)) {
      const set = new Set();
      const texts = this.store.recs("entities", ek).map((r) => { try { return this.store.read(r.f); } catch (e) { return ""; } });
      const ws = this.wsFiles().get(ek + ".entity");
      if (ws) { try { texts.push(fs.readFileSync(ws, "utf8")); } catch (e) { /* unreadable */ } }
      for (const t of texts) {
        if (!t) continue;
        try {
          const doc = xml.parse(t);
          for (const a of xml.kids(xml.child(doc, "ATTRIBUTES"), "ATTRIBUTE")) {
            const g = "get_" + lower(names.snake(xml.text(a, "NAME")));
            set.add(g); set.add(g + "_db"); set.add(g.slice(0, 30)); set.add(g.slice(0, 27) + "_db");
          }
          for (const s of xml.kids(xml.child(doc, "STATES"), "STATE")) {
            for (const tr of xml.kids(xml.child(s, "TRANSITIONS"), "TRANSITION")) {
              const ev = xml.text(tr, "EVENT");
              if (ev) set.add(lower(names.snake(ev)) + "__");
            }
          }
        } catch (e) { /* unreadable model */ }
      }
      this._getters.set(ek, set);
    }
    return this._getters.get(ek);
  }

  // A cursor, type, subtype, constant or variable the package declares in
  // its source (FOR r IN Config_Spec_Value_API.Get_Config_Spec_Value(…) is a cursor).
  declared(pk, name) {
    const p = this.idx.packages[pk];
    if (!p) return false;
    const n = String(name).replace(/[$#]/g, "\\$&");
    const a = new RegExp("^\\s*(CURSOR|TYPE|SUBTYPE)\\s+" + n + "\\b", "im");
    const b = new RegExp("^" + n + "\\s+(CONSTANT\\s+)?[A-Za-z_][\\w.%]*(\\([^)]*\\))?\\s*(:=|;|DEFAULT\\b)", "im");
    return p.src.some((s) => { const t = this.code(s.f); return a.test(t) || b.test(t); });
  }

  // The operations a projection publishes, its fragments' included: the
  // generated _SVC wrappers are named after them (Rd_<Function>, Do_<Action>).
  svcOps(pk) {
    if (!this._svcOps) this._svcOps = new Map();
    if (!this._svcOps.has(pk)) {
      const k = pk.slice(0, -3);
      const map = this.idx.projections[k] ? "projections" : this.idx.fragments[k] ? "fragments" : null;
      const set = new Set();
      if (map) {
        const r = marbleNames(this, map, this.store.recs(map, k)[0].n, true);
        r.ops.forEach((o) => set.add(o));
        r.blocks.forEach((ops) => ops.forEach((o) => set.add(o)));
      }
      this._svcOps.set(pk, set);
    }
    return this._svcOps.get(pk);
  }

  generatedPublic(pk, method) {
    const mk = lower(method);
    const ek = this.entityOf(pk);
    if (ek && (GEN_PUBLIC.has(mk) || this.getters(ek).has(mk))) return true;
    return /api$/.test(pk) && !!this.idx.enums[pk.slice(0, -3)];
  }

  // A package nobody indexed, but whose file is in this workspace.
  wsPackageFile(pk) {
    if (!/(api|sys)$/.test(pk)) return null;
    const base = pk.slice(0, -3);
    const f = this.wsFiles();
    return f.get(base + ".plsql") || f.get(base + ".utility") || f.get(base + ".entity") || null;
  }
}

// ------------------------------------------------------------------ checks per kind
function checkPlsql(ctx, file, text, ext) {
  const items = [];
  const code = ext === ".rdf" ? report.rdfSubst(text, report.rdfDefines(text)) : text;
  const pkg = ctx.pkgOfFile(file.rel, text);
  if (!pkg) { items.push({ sev: "note", text: "no &PKG DEFINE - not a report package; calls only" }); }
  const methods = plsql.scanMethods(code);
  const pk = pkg ? pkg.key : "";
  const pkgName = pkg ? pkg.name : "?";
  const isCust = /-Cust\.[^.]+$/i.test(file.rel);
  let fresh = 0;
  for (const m of methods) {
    const r = plsql.readMethod(code, m.line, true, 1e6);
    if (!r) continue;
    const ann = r.annotations.find((x) => /^@(Override|Overtake)\b/i.test(x));
    const label = r.name + " :" + m.line;
    const detail = ctx.detail && lower(r.name) === ctx.detail;
    const custPs = paramsOf(r.signature);
    const core = pk ? ctx.defs(pk, r.name).filter((d) => d.layer === "Core") : [];
    if (!ann) {
      if (isCust && core.length && custPs) {
        const same = core.find((d) => { const cr = plsql.readMethod(d.text, d.line, false, 0); const ps = cr && paramsOf(cr.signature); return ps && ps.map((p) => p.name).join() === custPs.map((p) => p.name).join(); });
        if (same) { items.push({ sev: "PROBLEM", text: label + " - Core has " + r.name + " with these parameters (" + same.where + "): a customer-layer method of the same name needs @Override or @Overtake Core" }); continue; }
      }
      fresh++;
      continue;
    }
    const kind = /^@Overtake/i.test(ann) ? "@Overtake" : "@Override";
    const layerAnn = (/^@Overtake\s+(\w+)/i.exec(ann) || [])[1] || "";
    if (/^base$/i.test(layerAnn)) { items.push({ sev: "note", text: label + " " + ann + " - the Base layer is generated, not in the source; not checked" }); continue; }
    if (!core.length) {
      if (!ctx.hasCore(pk)) items.push({ sev: "note", text: label + " " + kind + " - Core has no source for " + pkgName + " (a customer-layer LU, or generated): not checked" });
      else if (/___$/.test(r.name) || /^crud_/i.test(r.name) || ctx.generatedPublic(pk, r.name)) items.push({ sev: "note", text: label + " " + kind + " - not in Core's source: a generated (Base) method, not checked" });
      else items.push({ sev: "PROBLEM", text: label + " " + kind + " - Core's " + pkgName + " has no " + r.name + ", so there is nothing to " + (kind === "@Override" ? "override" : "overtake") });
      continue;
    }
    // Parameters: one of Core's overloads must match.
    const coreSigs = core.map((d) => { const cr = plsql.readMethod(d.text, d.line, true, 1e6); return { d, cr, ps: cr ? paramsOf(cr.signature) : null }; }).filter((x) => x.cr);
    const match = custPs && coreSigs.find((x) => x.ps && x.ps.map((p) => p.name).join() === custPs.map((p) => p.name).join());
    if (custPs && !match) {
      items.push({ sev: "PROBLEM", text: label + " " + kind + " - its parameters " + paramText(custPs) + " match no Core overload: " +
        coreSigs.map((x) => paramText(x.ps || []) + " " + x.d.where).join("; ") + ". Core's signature changed, or the copy is wrong." });
      continue;
    }
    const target = match || coreSigs[0];
    if (kind === "@Override") {
      const calls = /\bsuper\s*\(/i.test(blankCode(r.body.join("\n")));
      items.push({ sev: calls ? "ok" : "note", text: label + " @Override - Core has it (" + target.d.where + ")" + (calls ? "" : "; it does not call super(...), so Core's logic does not run") });
      continue;
    }
    // @Overtake: $SEARCH blocks, or a full copy compared with Core.
    const blocks = searchBlocks(r.body, r.bodyStart);
    const coreMethodText = target.cr.signature.concat(target.cr.body).join("\n");
    if (blocks.length) {
      const res = checkSearches(blocks, coreMethodText, "Core's " + r.name + " (" + target.d.where + ")");
      // The heading takes its blocks' worst; only the blocks are counted.
      items.push({ group: true, sev: res.some((x) => x.sev === "PROBLEM") ? "PROBLEM" : res.some((x) => x.sev === "WARN") ? "WARN" : "ok", text: label + " @Overtake with " + plural(blocks.length, "$SEARCH block") + ":" });
      for (const x of res) items.push(Object.assign({ sub: true }, x));
    } else {
      const d = diffText(codeLines(target.cr.body, target.cr.bodyStart), codeLines(r.body, r.bodyStart), detail ? 400 : 8);
      items.push({ sev: d.same ? "WARN" : "ok", text: label + " @Overtake - a full copy; against Core's (" + target.d.where + "): " + d.summary + (d.same ? " - the overtake changes nothing" : "") });
      for (const l of d.lines) items.push({ sev: "", sub: true, text: l });
      if (!d.same && !detail && d.lines.length) items.push({ sev: "", sub: true, text: "(a \"- Core\" line is Core code the copy lacks: removed on purpose, or added to Core after the copy was made)" });
    }
  }
  if (fresh) items.push({ sev: "note", text: plural(fresh, "method") + " of the solution's own (no Core method of that name and parameters)" });
  items.push(...checkCalls(ctx, code, pk));
  return items;
}

// Every Package.Method call in the code: the method exists, and one of its
// overloads takes the arguments given.
function checkCalls(ctx, code, ownPk) {
  const items = [];
  const t = blankCode(code);
  const starts = [0];
  for (let i = 0; i < t.length; i++) if (t[i] === "\n") starts.push(i + 1);
  const lineAt = (pos) => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= pos) lo = mid; else hi = mid - 1; } return lo + 1; };
  const seen = new Map(); // one finding per Package.Method and reason
  let ok = 0;
  CALL_RE.lastIndex = 0;
  let m;
  while ((m = CALL_RE.exec(t))) {
    const pkgName = m[1], meth = m[2];
    const pk = names.key(pkgName);
    if (/cfp$/.test(pk)) continue; // custom-field packages are generated from configuration
    const after = t.slice(m.index + m[0].length);
    const paren = /^\s*\(/.exec(after);
    const before = t.slice(starts[lineAt(m.index) - 1], m.index);
    const statement = !paren && /^\s*;/.test(after) && /^\s*((BEGIN|THEN|ELSE|LOOP)\s+)?$/i.test(before);
    if (!paren && !statement) continue; // a type, a constant or a variable
    if (!paren && TYPE_NAME.test(meth)) continue;
    let args = [];
    if (paren) {
      const open = m.index + m[0].length + paren[0].length - 1;
      const body = inside(t, open);
      if (body === null) continue;
      args = body.trim() ? splitTop(body) : [];
    }
    const line = lineAt(m.index);
    const call = pkgName + "." + meth;
    // verify: not provable from the source; with env, the database decides.
    const note = (sev, why, verify) => {
      const k = lower(call) + "|" + why;
      if (seen.has(k)) { seen.get(k).lines.push(line); return; }
      const it = { sev, why, call, lines: [line], verify: verify ? { obj: pkgName.toUpperCase(), proc: meth.toUpperCase() } : null };
      seen.set(k, it);
      items.push(it);
    };
    const UNSURE = " - not in the source or the model; the generator makes more methods than the source shows (pass env to look in the database)";
    const defs = ctx.defs(pk, meth);
    if (defs.length) {
      const sigs = defs.map((d) => { const r = plsql.readMethod(d.text, d.line, false, 0); return r ? paramsOf(r.signature) : null; });
      // A generated getter can be one more overload (Get_Parallel_Acc_Currency(company_)
      // beside the source's (company_, date_)); its parameters are the entity's keys.
      if (sigs.some((ps) => !ps) || sigs.some((ps) => fits(ps, args)) || ctx.generatedPublic(pk, meth)) { ok++; continue; }
      const uniq = [...new Set(sigs.map(paramText))];
      note("PROBLEM", "called with " + plural(args.length, "argument") + (args.some((a) => /=>/.test(a)) ? " (named: " + args.filter((a) => /=>/.test(a)).map((a) => a.split("=>")[0].trim()).join(", ") + ")" : "") +
        " - no overload takes them; " + meth + uniq.join(" or " + meth) + " (" + defs[0].where + ")");
      continue;
    }
    if (ctx.generatedPublic(pk, meth)) { ok++; continue; }
    if (/svc$/.test(pk) && /^(rd|do)_/i.test(meth) && ctx.svcOps(pk).has(names.key(meth.slice(3)))) { ok++; continue; }
    if (ctx.declared(pk, meth)) { ok++; continue; }
    if (/___$/.test(meth) || /^crud_/i.test(meth)) {
      if (pk === ownPk) { ok++; continue; } // the package's own generated implementation methods
      note("WARN", "an implementation method (___), callable only inside its own package");
      continue;
    }
    const p = ctx.idx.packages[pk];
    if (p) {
      // An entity's or a projection's package is partly generated; a utility's is all source.
      if (ctx.entityOf(pk) || /svc$/.test(pk)) note("WARN", p.n + " has no " + meth + UNSURE, true);
      else note("PROBLEM", p.n + " has no " + meth + " in the source", true);
      continue;
    }
    if (ctx.entityOf(pk)) { note("WARN", "entity " + ctx.idx.entities[ctx.entityOf(pk)][0].n + "'s package has no source" + UNSURE, true); continue; }
    if (pk === ownPk) { ok++; continue; }
    const wf = ctx.wsPackageFile(pk);
    if (wf) { note("note", "the package is not in the release index; its file is in this workspace (" + slash(path.relative(ctx.root, wf)) + "), not checked"); continue; }
    note("WARN", "no package " + pkgName + " in release " + ctx.store.release + " (Core and Cust) or this workspace", true);
  }
  const out = items.map((it) => {
    const base = it.call + " at :" + it.lines.slice(0, 6).join(", :") + (it.lines.length > 6 ? " …" : "");
    return { sev: it.sev, verify: it.verify, base, text: base + " - " + it.why };
  });
  if (ok) out.push({ sev: "ok", text: plural(ok, "call") + " to methods that exist, with arguments they take" });
  return out;
}

// VIEW blocks of a .views file: { name, ann, start (0-based), end, lines }.
function viewsIn(text) {
  const lines = text.split(/\r?\n/);
  const code = blankCode(text).split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^VIEW\s+([A-Za-z][A-Za-z0-9_$#]*)\s+IS\b/i.exec(lines[i]);
    if (!m) continue;
    const ann = [];
    for (let k = i - 1; k >= 0; k--) {
      const t = lines[k].trim();
      if (!t || t.startsWith("--")) continue;
      if (t.startsWith("@")) { ann.unshift(t); continue; }
      break;
    }
    let end = lines.length - 1;
    for (let k = i; k < lines.length; k++) if (/;\s*$/.test(code[k])) { end = k; break; }
    out.push({ name: m[1], ann, start: i, end, lines: lines.slice(i, end + 1) });
  }
  return out;
}

function checkViews(ctx, file, text) {
  const items = [];
  for (const v of viewsIn(text)) {
    const label = "VIEW " + v.name + " :" + (v.start + 1);
    const detail = ctx.detail && lower(v.name) === ctx.detail;
    const ann = v.ann.find((x) => /^@(Overtake|Override)\b/i.test(x));
    const coreRec = (ctx.idx.views[names.key(v.name)] || []).find((r) => ctx.store.file(r.f).layer === "Core");
    let core = null;
    if (coreRec) {
      try { core = viewsIn(ctx.store.read(coreRec.f)).find((x) => lower(x.name) === lower(v.name)); } catch (e) { /* moved */ }
    }
    const coreWhere = coreRec ? ctx.store.where(coreRec.f, core ? core.start + 1 : coreRec.line) : "";
    if (!ann) {
      items.push(core ? { sev: "PROBLEM", text: label + " - Core has this view (" + coreWhere + "): the customer layer needs @Overtake Core or @Override above it" }
        : { sev: "ok", text: label + " - a view of the solution's own" });
      continue;
    }
    if (/^@Overtake\s+base/i.test(ann)) { items.push({ sev: "note", text: label + " " + ann + " - the Base layer is generated; not checked" }); continue; }
    if (!core) {
      // An entity's base view is generated from its model (Base layer), so
      // overriding it is fine although no .views file has it.
      const vk = names.key(v.name);
      const ent = ctx.idx.entities[vk] ? ctx.idx.entities[vk][0].n : ctx.store.baseViews[vk] ? ctx.idx.entities[ctx.store.baseViews[vk]][0].n : ctx.wsFiles().get(vk + ".entity") ? path.basename(ctx.wsFiles().get(vk + ".entity")).replace(/(-Cust)?\.entity$/i, "") : "";
      if (ent) { items.push({ sev: "note", text: label + " " + ann.split(/\s/)[0] + " - the base view of entity " + ent + ", generated from its model (Base layer); not checked" }); continue; }
      items.push({ sev: "PROBLEM", text: label + " " + ann.split(/\s/)[0] + " - Core has no view " + v.name + " to " + (/^@Override/i.test(ann) ? "override" : "overtake") });
      continue;
    }
    const head = label + " " + ann.split(/\s/)[0] + " - Core's is " + coreWhere;
    // An @Override adds columns to Core's view and keeps its annotations; an
    // @Overtake replaces the view, annotations included.
    if (/^@Override/i.test(ann)) { items.push({ sev: "ok", text: head + "; an @Override adds to it and keeps Core's annotations" }); continue; }
    const strip = (list) => list.filter((x) => !/^@(Overtake|Override)\b/i.test(x)).map((x) => ({ raw: x, k: flat(x) }));
    const ca = strip(core.ann), ua = strip(v.ann);
    const dropped = ca.filter((x) => !ua.some((y) => y.k === x.k));
    const added = ua.filter((x) => !ca.some((y) => y.k === x.k));
    const blocks = searchBlocks(v.lines, v.start + 1);
    if (dropped.length) items.push({ sev: "PROBLEM", text: head + "; the copy drops Core's " + dropped.map((x) => x.raw).join(", ") + " - the view loses that check (row-level security)" });
    else items.push({ sev: "ok", text: head + (ca.length ? "; keeps Core's " + plural(ca.length, "annotation") : "") + (added.length ? "; adds " + added.map((x) => x.raw).join(", ") : "") });
    if (blocks.length) {
      for (const x of checkSearches(blocks, core.lines.join("\n"), "Core's view")) items.push(Object.assign({ sub: true }, x));
    } else {
      const d = diffText(codeLines(core.lines, core.start + 1), codeLines(v.lines, v.start + 1), detail ? 400 : 8);
      items.push({ sev: d.same ? "WARN" : "", sub: true, text: "a full copy; against Core's: " + d.summary + (d.same ? " - the overtake changes nothing" : "") });
      for (const l of d.lines) items.push({ sev: "", sub: true, text: l });
    }
  }
  items.push(...checkCalls(ctx, text, ""));
  return items;
}

// Every "include fragment X" of a model file. A fragment declares its
// includes above its PROJECTION FRAGMENTS part, which the parser starts after.
function includesOf(text) {
  const out = [];
  const re = /^[ \t]*include\s+fragment\s+([A-Za-z0-9_]+)\s*;/gm;
  let m;
  while ((m = re.exec(text))) out.push(m[1]);
  return out;
}

// Names a projection or fragment publishes, with its included fragments.
// Without all, the root's own customer-layer copy is left out: an overlay is
// checked against what it lays over.
function marbleNames(ctx, map, name, all, into) {
  const res = into || { found: false, blocks: new Map(), ops: new Set(), entities: new Set() };
  const seen = new Set();
  const queue = [{ map, name, root: true }];
  while (queue.length && seen.size < 300) {
    const q = queue.shift();
    const k = q.map + ":" + names.key(q.name);
    if (seen.has(k)) continue;
    seen.add(k);
    for (const r of ctx.store.recs(q.map, names.key(q.name))) {
      if (q.root && !all && r.l === "Cust") continue;
      let p, text;
      try { text = ctx.store.read(r.f); p = marble.parseProjection(text, q.map === "fragments"); } catch (e) { continue; }
      for (const n of includesOf(text)) if (!p.includes.some((i) => i.name === n)) p.includes.push({ name: n, ann: [] });
      if (q.root) res.found = true;
      for (const b of p.blocks) {
        const bk = names.key(b.name);
        if (!res.blocks.has(bk)) res.blocks.set(bk, new Set());
        for (const o of b.actions.concat(b.functions)) res.blocks.get(bk).add(names.key(o.name));
      }
      for (const s of p.entitysets) res.entities.add(names.key(s.entity));
      for (const o of p.actions.concat(p.functions)) res.ops.add(names.key(o.name));
      for (const inc of p.includes) queue.push({ map: "fragments", name: inc.name });
    }
  }
  return res;
}

function checkMarble(ctx, file, text, ext) {
  const items = [];
  const h = marble.header(text);
  const name = h.name || path.basename(file.rel).replace(/\.[^.]+$/, "").replace(/-Cust$/i, "");
  if (ext === ".client") return checkClientFile(ctx, file, text, false, name);
  const isFrag = ext === ".fragment";
  const p = marble.parseProjection(text, isFrag);
  const map = isFrag ? "fragments" : "projections";
  const what = (isFrag ? "fragment " : "projection ") + name;
  // What an @Override can lay over: Core's projection (or fragment) with its
  // fragments, and the fragments this file includes itself.
  const known = marbleNames(ctx, map, name, false);
  const coreFound = known.found;
  for (const inc of p.includes) marbleNames(ctx, "fragments", inc.name, true, known);
  const isOv = (x) => x.ann.some((a) => /^@Override\b/.test(a));
  const overridden = p.blocks.filter(isOv);
  const opOverrides = p.actions.concat(p.functions).filter(isOv);
  items.push({ sev: "ok", text: what + (coreFound ? " - an overlay of Core's" : " - the solution's own") });
  let good = 0;
  for (const b of overridden) {
    const bk = names.key(b.name);
    if (known.blocks.has(bk)) {
      const ops = known.blocks.get(bk);
      let fine = true;
      for (const o of b.actions.concat(b.functions)) {
        if (isOv(o) && !ops.has(names.key(o.name))) { fine = false; items.push({ sev: "PROBLEM", text: "@Override " + o.kind + " " + b.name + "." + o.name + " :" + o.line + " - the " + b.kind + " " + b.name + " it lays over has no " + o.name }); }
      }
      if (fine) good++;
      continue;
    }
    // "@Override entity X" / "@Override enumeration X" may also lay over the model's.
    if (b.kind === "entity" && (ctx.idx.entities[bk] || ctx.wsFiles().get(bk + ".entity"))) { good++; continue; }
    if (b.kind === "enumeration" && (ctx.idx.enums[bk] || ctx.wsFiles().get(bk + ".enumeration"))) { good++; continue; }
    const model = b.kind === "entity" || b.kind === "enumeration";
    items.push({ sev: "PROBLEM", text: "@Override " + b.kind + " " + b.name + " :" + b.line + " - no " + b.kind + " " + b.name + " in " + (coreFound ? "Core's " + name + ", " : "") + "the fragments it includes" + (model ? " or the model" : "") });
  }
  for (const o of opOverrides) {
    if (known.ops.has(names.key(o.name))) { good++; continue; }
    items.push({ sev: "PROBLEM", text: "@Override " + o.kind + " " + o.name + " :" + o.line + " - no " + o.kind + " " + o.name + " in " + (coreFound ? "Core's " + name + " or " : "") + "the fragments it includes" });
  }
  if (good) items.push({ sev: "ok", text: plural(good, "@Override") + " with a target to lay over" });
  for (const inc of p.includes) {
    if (ctx.idx.fragments[names.key(inc.name)] || ctx.wsFiles().get(names.key(inc.name) + ".fragment")) continue;
    items.push({ sev: "PROBLEM", text: "include fragment " + inc.name + " - no such fragment in the release or this workspace" });
  }
  // A fragment's CLIENT FRAGMENTS part.
  if (isFrag) items.push(...checkClientFile(ctx, file, text, true, name));
  return items;
}

// A .client, or a fragment's client part: what it places, shows and runs
// against its projection and the definitions it can use (lib/client-check.js).
function checkClientFile(ctx, file, text, isFrag, name) {
  if (!ctx.world) ctx.world = new CC.World(ctx.store, (ke) => ctx.wsFiles().get(ke) || null, () => [...ctx.wsFiles().values()]);
  const res = CC.checkClient(ctx.world, text, { fragment: isFrag, name, cust: /-Cust\.[^.]+$/i.test(file.rel) });
  const pd = res.parsed;
  if (isFrag && !pd.defs.length && !pd.navigator.length) return [];
  const items = [];
  const c = res.counts;
  const overlay = !isFrag && (ctx.idx.clients[names.key(name)] || []).some((r) => r.l === "Core");
  const what = isFrag ? "its client part" : "client " + name + (overlay ? " - an overlay of Core's" : " - the solution's own") + (pd.header.projection ? ", projection " + pd.header.projection : "");
  const checked = plural(c.defs || 0, "definition") + ": " + plural(c.fields || 0, "field") + ", " + plural(c.places || 0, "placement") + ", " + plural(c.calls || 0, "call") + " checked" +
    (c.overrides ? ", " + plural(c.overrides, "@Override") + " with a Core target" : "");
  items.push({ sev: "ok", text: what + " - " + checked + (isFrag && res.includers.length ? " (also inside " + plural(res.includers.length, "client") + (res.includers.length === 1 ? " that includes it)" : " that include it)") : "") });
  for (const x of res.items) items.push({ sev: x.sev, text: x.text });
  return items;
}

function checkEntity(ctx, file, text, ext) {
  const items = [];
  let doc;
  try { doc = xml.parse(text); } catch (e) { return [{ sev: "PROBLEM", text: "not well-formed XML: " + e.message }]; }
  const name = xml.text(doc, "NAME");
  const kind = ext.slice(1);
  const map = ext === ".entity" ? "entities" : ext === ".enumeration" ? "enums" : "utils";
  const core = (ctx.idx[map][names.key(name)] || []).some((r) => r.l === "Core");
  items.push({ sev: "ok", text: kind + " " + name + (core ? " - a customer-layer overlay of Core's" : " - the solution's own") });
  if (ext !== ".entity") return items;
  // Not in the release or the workspace: perhaps another customer
  // component's; with env, the database says whether its package exists.
  const known = (k, ext2, map2) => !!ctx.idx[map2][names.key(k)] || !!ctx.wsFiles().get(names.key(k) + ext2);
  const away = (what, n) => ({ sev: "WARN", base: what, text: what + " - in neither the release nor this workspace (another customer component's? pass env to look for it)", verify: { obj: names.upperSnake(n) + "_API", proc: null } });
  for (const a of xml.kids(xml.child(doc, "ATTRIBUTES"), "ATTRIBUTE")) {
    const en = xml.text(a, "ENUMERATION_NAME");
    if (en && !known(en, ".enumeration", "enums")) items.push(away("attribute " + xml.text(a, "NAME") + " uses enumeration " + en, en));
  }
  for (const s of xml.kids(xml.child(doc, "ASSOCIATIONS"), "ASSOCIATION")) {
    const to = xml.text(s, "TO_ENTITY");
    if (to && !known(to, ".entity", "entities")) items.push(away("association " + xml.text(s, "NAME") + " points to entity " + to, to));
  }
  return items;
}

// ------------------------------------------------------------------ the environment
// The database objects a file becomes: [{ name, types }].
function objectsOf(ctx, file, text, ext) {
  const up = (s) => String(s).toUpperCase();
  if (ext === ".plsql") { const p = ctx.pkgOfFile(file.rel, text); return [{ name: up(p.name), types: ["PACKAGE", "PACKAGE BODY"] }]; }
  if (ext === ".plsvc") { const p = ctx.pkgOfFile(file.rel, text); return [{ name: up(p.name), types: ["PACKAGE", "PACKAGE BODY"] }]; }
  if (ext === ".rdf") {
    const r = report.parseRdf(text);
    const out = [];
    if (r.pkg) out.push({ name: up(r.pkg), types: ["PACKAGE", "PACKAGE BODY"] });
    if (r.view) out.push({ name: up(r.view), types: ["VIEW"] });
    return out;
  }
  if (ext === ".views") return viewsIn(text).map((v) => ({ name: up(v.name), types: ["VIEW"] }));
  if (ext === ".projection") {
    const h = marble.header(text);
    const n = h.name || path.basename(file.rel).replace(/\.[^.]+$/, "").replace(/-Cust$/i, "");
    return [{ name: up(names.luSnake(n) + "_SVC"), types: ["PACKAGE", "PACKAGE BODY"] }];
  }
  return [];
}

// "2026-12-12 05:43:10" read as UTC milliseconds.
function utc(s) {
  const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)/.exec(String(s || ""));
  return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : NaN;
}
const local = (ms) => { const d = new Date(ms); const p = (n) => String(n).padStart(2, "0"); return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes()); };

async function checkEnv(hub, env, targets) {
  const all = [];
  for (const t of targets) for (const o of t.objects) if (all.indexOf(o.name) < 0) all.push(o.name);
  if (!all.length) return ["Nothing in these files becomes a database object (PL/SQL packages, views) - nothing to look for in " + env + "."];
  const list = all.slice(0, 200).map((n) => "'" + n.replace(/'/g, "''") + "'").join(", ");
  const objs = await io.query(hub, env, "SELECT o.owner, o.object_name, o.object_type, o.status, TO_CHAR(o.last_ddl_time, 'YYYY-MM-DD HH24:MI:SS') ddl, " +
    "TO_CHAR(SYSDATE, 'YYYY-MM-DD HH24:MI:SS') db_now FROM all_objects o WHERE o.object_name IN (" + list + ") AND o.object_type IN ('PACKAGE', 'PACKAGE BODY', 'VIEW') ORDER BY 2, 3, 1", 1000);
  const errs = await io.query(hub, env, "SELECT e.name, e.type, e.line, e.position, SUBSTR(e.text, 1, 200) text FROM all_errors e WHERE e.name IN (" + list + ") AND e.attribute = 'ERROR' ORDER BY e.name, e.type, e.sequence", 40);
  const rows = objs.rows;
  // The database clock against this PC's: last_ddl_time is in the database's time.
  const dbNow = rows.length ? utc(rows[0].DB_NOW) : NaN;
  const shift = isNaN(dbNow) ? 0 : Math.round((Date.now() - dbNow) / 60000) * 60000;
  const out = [objs.head + " what the environment has (" + plural(rows.length, "object") + "; times are this PC's):"];
  for (const t of targets) {
    for (const o of t.objects) {
      for (const type of o.types) {
        const r = rows.find((x) => x.OBJECT_NAME === o.name && x.OBJECT_TYPE === type);
        if (!r) { out.push("  MISSING  " + o.name + " " + lower(type) + " - not in " + env + ": not deployed yet (from " + t.rel + ")"); continue; }
        const ddl = utc(r.DDL) + shift;
        const saved = t.mtime;
        const when = isNaN(ddl) ? "" : " compiled " + local(ddl);
        let rel = "";
        if (!isNaN(ddl) && saved) rel = saved > ddl + 60000 ? " - but " + t.rel + " was saved later (" + local(saved) + "): " + env + " runs an older version; deploy it again"
          : " - after " + t.rel + " was last saved (" + local(saved) + ")";
        out.push("  " + (r.STATUS === "VALID" ? "VALID   " : "INVALID ") + " " + o.name + " " + lower(type) + (r.OWNER && r.OWNER !== "IFSAPP" ? " (" + r.OWNER + ")" : "") + when + rel);
        const es = errs.rows.filter((e) => e.NAME === o.name && e.TYPE === type);
        for (const e of es.slice(0, 5)) out.push("           line " + e.LINE + ":" + e.POSITION + "  " + short(e.TEXT, 160));
        if (es.length > 5) out.push("           … " + (es.length - 5) + " more errors");
      }
    }
  }
  if (all.length > 200) out.push("  (the first 200 of " + all.length + " objects were looked for)");
  return out;
}

// ------------------------------------------------------------------ the tool
async function run(store, a, hub) {
  a = a || {};
  const sel = selectFiles(a);
  const ctx = new Ctx(store, sel.root, a.detail);
  ctx.repo = sel.git;
  const out = [];
  const scopeText = slash(sel.scope);
  if (!sel.files.length) {
    return sel.mode === "changed" ? "No changes in " + scopeText + (a.since ? " since " + a.since : "") + " (git status" + (a.since ? " and git diff " + a.since : "") + "). To check files as they are, pass files: \"all\" with a folder or a file."
      : "No checkable files (" + [...ALL_KINDS].join(" ") + ") in " + scopeText + ".";
  }
  const files = sel.files.slice(0, MAX_FILES);
  // First pass: read every file and note the methods of the PL/SQL ones, so
  // a call to a method the solution adds in another file is found.
  const loaded = [];
  for (const f of files) {
    const abs = path.join(sel.root, f.rel);
    const ext = path.extname(f.rel).toLowerCase();
    const base = path.basename(f.rel).toLowerCase();
    const item = { f, abs, ext, base, text: null, mtime: 0 };
    if (f.status !== "deleted" && fs.existsSync(abs)) {
      try { item.text = fs.readFileSync(abs, "utf8").replace(/^﻿/, ""); item.mtime = fs.statSync(abs).mtimeMs; } catch (e) { item.err = e.message; }
    }
    if (item.text && PLSQL.has(ext)) {
      const pkg = ctx.pkgOfFile(f.rel, item.text);
      if (pkg) {
        const code = ext === ".rdf" ? report.rdfSubst(item.text, report.rdfDefines(item.text)) : item.text;
        const list = ctx.ws.get(pkg.key) || [];
        for (const m of plsql.scanMethods(code)) list.push({ name: m.name, line: m.line, text: code, rel: f.rel });
        ctx.ws.set(pkg.key, list);
      }
    }
    loaded.push(item);
  }
  const skipped = [];
  const results = []; // { head, items }
  const targets = [];
  for (const it of loaded) {
    const head = it.f.rel + (it.f.status ? "  (" + it.f.status + ")" : "");
    if (it.f.status === "deleted") { results.push({ head, items: [{ sev: "note", text: "deleted - nothing to check; the deploy no longer carries it" }] }); continue; }
    if (it.text === null) { results.push({ head, items: [{ sev: "note", text: "could not be read" + (it.err ? ": " + it.err : "") }] }); continue; }
    const items = [];
    const core = ctx.corePath(it.f.rel);
    if (core) {
      let same = false;
      try { same = fs.readFileSync(core, "utf8").replace(/^﻿/, "").replace(/\r\n/g, "\n") === it.text.replace(/\r\n/g, "\n"); } catch (e) { /* unreadable */ }
      if (same) items.push({ sev: "WARN", text: "identical to Core's " + slash(path.relative(ctx.coreRoot(), core)) + " - it changes nothing" + (it.base === "deploy.ini" ? " (no added component dependency)" : "") });
    }
    try {
      if (PLSQL.has(it.ext)) items.push(...checkPlsql(ctx, it.f, it.text, it.ext));
      else if (it.ext === ".views") items.push(...checkViews(ctx, it.f, it.text));
      else if (it.ext === ".projection" || it.ext === ".fragment" || it.ext === ".client") items.push(...checkMarble(ctx, it.f, it.text, it.ext));
      else if (it.ext === ".entity" || it.ext === ".enumeration" || it.ext === ".utility") items.push(...checkEntity(ctx, it.f, it.text, it.ext));
      else if (it.ext === ".report") items.push({ sev: "note", text: "a report model - ifs_report with this path shows its parameters and data tree" });
      else if (it.ext === ".rdl") items.push({ sev: "note", text: "a report layout - ifs_layout with this path outlines it" });
      else if (!items.length) { skipped.push(it.f.rel); continue; }
    } catch (e) {
      items.push({ sev: "WARN", text: "could not be checked: " + e.message });
    }
    if (a.env) { const objects = objectsOf(ctx, it.f, it.text, it.ext); if (objects.length) targets.push({ rel: it.f.rel, mtime: it.mtime, objects }); }
    results.push({ head, items });
  }
  // Calls the source cannot settle: the database can.
  const unsure = [];
  for (const r of results) for (const x of r.items) if (x.verify) unsure.push(x);
  let envLines = [];
  if (a.env) {
    try {
      const sq = (s) => "'" + String(s).replace(/'/g, "''") + "'";
      const meths = unsure.filter((x) => x.verify.proc);
      const pkgs = unsure.filter((x) => !x.verify.proc);
      const have = new Set();
      if (meths.length) {
        const pairs = [...new Set(meths.map((x) => "(" + sq(x.verify.obj) + ", " + sq(x.verify.proc) + ")"))].slice(0, 300);
        const got = await io.query(hub, a.env, "SELECT DISTINCT p.object_name, p.procedure_name FROM all_procedures p WHERE (p.object_name, p.procedure_name) IN (" + pairs.join(", ") + ")", 1000);
        for (const r of got.rows) have.add(r.OBJECT_NAME + "." + r.PROCEDURE_NAME);
      }
      if (pkgs.length) {
        const list = [...new Set(pkgs.map((x) => sq(x.verify.obj)))].slice(0, 300);
        const got = await io.query(hub, a.env, "SELECT DISTINCT o.object_name FROM all_objects o WHERE o.object_type = 'PACKAGE' AND o.object_name IN (" + list.join(", ") + ")", 1000);
        for (const r of got.rows) have.add(r.OBJECT_NAME + ".");
      }
      for (const x of unsure) {
        const found = have.has(x.verify.obj + "." + (x.verify.proc || ""));
        const what = x.verify.proc ? "method" : "package " + x.verify.obj;
        if (found) { x.sev = "ok"; x.text = x.base + " - not in the source here, but " + a.env + " has the " + what + (x.verify.proc ? " (generated)" : ""); }
        else { x.sev = "PROBLEM"; x.text = x.base + " - not in the source, and " + a.env + " has no such " + what + " either"; }
      }
      envLines = await checkEnv(hub, a.env, targets);
    } catch (e) { envLines = ["Could not read " + a.env + ": " + e.message]; }
  }
  let problems = 0, warns = 0;
  const body = [];
  const quiet = [];
  // Many files: those with nothing to look at go on one line.
  const brief = results.length > 12 && !ctx.detail;
  for (const r of results) {
    const p = r.items.filter((x) => x.sev === "PROBLEM" && !x.group).length, w = r.items.filter((x) => x.sev === "WARN" && !x.group).length;
    problems += p; warns += w;
    if (brief && !p && !w) { quiet.push(r.head.replace(/\s+\(.*$/, "")); continue; }
    body.push(r.head);
    for (const x of r.items) {
      if (brief && x.sev !== "PROBLEM" && x.sev !== "WARN" && !x.sub) continue;
      if (brief && x.sub && !/^(PROBLEM|WARN)$/.test(x.sev || "")) continue;
      body.push((x.sub ? "        " : "  ") + (x.sev ? x.sev.padEnd(7) + " " : "") + x.text);
    }
  }
  if (quiet.length) body.push("", plural(quiet.length, "file") + " with nothing to look at: " + quiet.slice(0, 40).map((q) => path.basename(q)).join(", ") + (quiet.length > 40 ? " … " + (quiet.length - 40) + " more" : ""));
  if (brief) body.push("(" + results.length + " files: only what needs a look is shown; check one file or pass detail for the rest)");
  out.push((sel.mode === "changed" ? "Changes in " + scopeText + (a.since ? " since " + a.since : "") : "Files in " + scopeText) +
    " checked against " + store.release + " Core (" + slash(ctx.coreRoot()) + "): " + plural(files.length, "file") + ", " +
    plural(problems, "problem") + ", " + plural(warns, "warning") + "." + (sel.files.length > files.length ? " Only the first " + MAX_FILES + " of " + sel.files.length + " files - narrow path." : ""));
  out.push("PROBLEM: will not generate or compile, or loses Core behaviour. WARN: look at it. Nothing here was changed.", "");
  out.push(...body);
  if (skipped.length) out.push("", "No checks for these file types: " + skipped.slice(0, 12).join(", ") + (skipped.length > 12 ? " … " + (skipped.length - 12) + " more" : ""));
  if (a.env) out.push("", ...envLines);
  else if (unsure.length) out.push("", plural(unsure.length, "call") + " could not be settled from the source (generated methods): run again with env (e.g. DEV) to look them up in the database.");
  else if (problems + warns === 0 && body.length) out.push("", "After deploying, run it again with env (e.g. DEV) to see that the objects compiled.");
  const text = out.join("\n");
  return text.length > MAX_OUT ? text.slice(0, MAX_OUT) + "\n… cut at " + MAX_OUT + " characters - narrow path, or ask for one object with detail." : text;
}

module.exports = { run, io, blankCode, paramsOf, fits, searchBlocks, checkSearches, diff, viewsIn };
