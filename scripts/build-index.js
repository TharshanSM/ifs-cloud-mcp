#!/usr/bin/env node
"use strict";
// Builds the lookup index for one IFS release from its source checkout, for
// the IFS source tools (ifs_search, ifs_entity, ifs_method ...).
//
//   node scripts/build-index.js [--release 25.1.3] [--config path/to/config.json]
//
// The releases and their folders come from config.json ("releases"; the same
// file the server reads). Reads every model and PL/SQL file once and writes,
// into the index folder (indexDir, default: index next to config.json):
//   <release>.json        names, files, methods (what every lookup needs)
//   <release>.calls.json  every Package.Method call site (loaded on demand)
// The index holds names and line numbers only; details are read from the
// source files when asked, so they always match the checkout.

const fs = require("fs");
const path = require("path");
const xml = require("../lib/source/xml");
const names = require("../lib/source/names");
const plsql = require("../lib/source/plsql");
const marble = require("../lib/source/marble");
const report = require("../lib/source/report");
const { loadConfig } = require("../lib/config");

const EXT = new Set([".entity", ".enumeration", ".utility", ".plsql", ".plsvc", ".projection", ".fragment", ".client", ".views",
  ".report", ".rdf", ".rdl", ".xsd"]);
const CALL_RE = /\b([A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9#$]+)*_(?:API|SYS|SVC|RPI|CFP))\.([A-Za-z][A-Za-z0-9_#$]*)/g;

function log(s) { process.stderr.write(s + "\n"); }

function walk(root) {
  const out = [];
  const entries = fs.readdirSync(root, { recursive: true, withFileTypes: true });
  for (const d of entries) {
    if (!d.isFile()) continue;
    const ext = path.extname(d.name).toLowerCase();
    if (!EXT.has(ext)) continue;
    const full = path.join(d.parentPath || d.path, d.name);
    out.push(path.relative(root, full).split(path.sep).join("/"));
  }
  out.sort();
  return out;
}

// CustomerOrder-Cust.plsql -> CustomerOrder
function baseName(rel) {
  return path.basename(rel).replace(/\.[^.]+$/, "").replace(/-Cust$/i, "");
}

function componentOf(rel) {
  return rel.split("/")[0].toUpperCase();
}

function build(cfg, release) {
  const roots = cfg.releases[release];
  if (!roots) throw new Error("No release " + release + " in config");
  const t0 = Date.now();
  const idx = {
    v: 1, release, built: new Date().toISOString(), roots: {},
    files: [], entities: {}, enums: {}, utils: {}, packages: {},
    projections: {}, fragments: {}, clients: {}, views: {}, reports: {}, stats: {},
  };
  const calls = {};
  const spellings = {};
  const plsqlFiles = []; // [fileIdx, layer, rel, methods, kind]
  const rep = { models: [], rdfs: [], schemas: [], layouts: [] }; // joined on the report id after the scan

  for (const layer of Object.keys(roots)) {
    const root = roots[layer];
    if (!fs.existsSync(root)) { log("skip " + layer + ": " + root + " not found"); continue; }
    idx.roots[layer] = root;
    log("scanning " + layer + " " + root);
    const files = walk(root);
    log("  " + files.length + " files");
    let done = 0;
    for (const rel of files) {
      const f = idx.files.length;
      idx.files.push(layer + ":" + rel);
      const ext = path.extname(rel).toLowerCase();
      let text;
      try { text = fs.readFileSync(path.join(root, rel), "utf8"); } catch (e) { continue; }
      const push = (map, k, rec) => { (map[k] = map[k] || []).push(rec); };
      if (ext === ".entity" || ext === ".enumeration" || ext === ".utility") {
        const doc = xml.parse(text);
        const n = xml.text(doc, "NAME");
        if (!n) continue;
        const rec = { n, c: xml.text(doc, "COMPONENT") || componentOf(rel), l: xml.text(doc, "LAYER") || layer, f };
        const cg = xml.codeGen(doc);
        if (ext === ".entity") {
          if (cg.DB_TABLE_NAME) rec.t = cg.DB_TABLE_NAME;
          if (cg.DB_VIEW_NAME) rec.vw = cg.DB_VIEW_NAME;
          const based = xml.text(doc, "BASED_ON");
          if (based) rec.b = based;
          push(idx.entities, names.key(n), rec);
        } else if (ext === ".enumeration") {
          push(idx.enums, names.key(n), rec);
        } else {
          if (cg.DB_PACKAGE_NAME) rec.p = cg.DB_PACKAGE_NAME;
          push(idx.utils, names.key(n), rec);
        }
      } else if (ext === ".projection" || ext === ".fragment" || ext === ".client") {
        const h = marble.header(text);
        const n = h.name || baseName(rel);
        const rec = { n, c: h.component || componentOf(rel), l: h.layer || layer, f };
        if (h.projection) rec.p = h.projection;
        // The fragments it includes: ifs_check checks a fragment inside the clients that include it.
        const inc = [];
        const re = /^[ \t]*include\s+fragment\s+([A-Za-z0-9_]+)\s*;/gm;
        let mi;
        while ((mi = re.exec(text))) inc.push(mi[1]);
        if (inc.length) rec.i = inc;
        const map = ext === ".projection" ? idx.projections : ext === ".fragment" ? idx.fragments : idx.clients;
        push(map, names.key(n), rec);
      } else if (ext === ".views") {
        const lu = baseName(rel);
        const lines = text.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          const m = /^VIEW\s+([A-Za-z][A-Za-z0-9_$#]*)\s+IS\b/i.exec(lines[i]);
          if (m) push(idx.views, names.key(m[1]), { n: m[1], lu, f, line: i + 1 });
        }
        scanCalls(text, f, calls, spellings);
      } else if (ext === ".plsql" || ext === ".plsvc") {
        const methods = plsql.scanMethods(text).map((m) => [m.name, m.line, m.type]);
        plsqlFiles.push([f, layer, rel, methods, ext === ".plsvc" ? "svc" : "api"]);
        scanCalls(text, f, calls, spellings);
      } else if (ext === ".report") {
        let m;
        try { m = report.parseModel(text); } catch (e) { continue; }
        if (!m.name && !m.lu) continue;
        rep.models.push({ f, l: m.layer || layer, n: m.name || baseName(rel), lu: m.lu, c: m.component || componentOf(rel), b: baseName(rel).toLowerCase() });
      } else if (ext === ".rdf") {
        // A report's PL/SQL package. &PKG, &METHOD … are DEFINEs; substitute
        // them so methods and calls read as the database sees them.
        const r = report.parseRdf(text);
        const code = report.rdfSubst(text, r.defs);
        const methods = r.pkg ? plsql.scanMethods(code).map((m) => [m.name, m.line, m.type]) : [];
        rep.rdfs.push({ f, l: layer, c: componentOf(rel), b: baseName(rel).toLowerCase(), id: r.view, pkg: r.pkg, method: r.method, t: r.title, methods });
        scanCalls(code, f, calls, spellings);
      } else if (ext === ".xsd") {
        const h = report.xsdHead(text);
        rep.schemas.push({ f, l: layer, id: h.id || baseName(rel) });
      } else if (ext === ".rdl") {
        const h = report.layoutHead(text);
        rep.layouts.push({ f, l: layer, id: h.id || "", t: h.title, s: h.schema });
      }
      if (++done % 5000 === 0) log("  " + done + " / " + files.length);
    }
  }

  // Package names. A utility names its own (DB_PACKAGE_NAME); an entity's is
  // <Entity>_API; a .plsvc is <Projection or Fragment>_SVC. Underscores are
  // taken from how the code actually spells the package when it does.
  const spelled = (k, fallback) => {
    const s = spellings[k];
    if (!s) return fallback;
    let best = fallback, bc = -1;
    for (const [w, c] of Object.entries(s)) if (c > bc) { best = w; bc = c; }
    // Prefer the conventional casing of the most common spelling.
    return best.split("_").map((p, i, a) => i === a.length - 1 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1).toLowerCase()).join("_");
  };
  let ruleMismatch = 0;
  for (const [f, layer, rel, methods, kind] of plsqlFiles) {
    const lu = baseName(rel);
    const luKey = names.key(lu);
    let pkg, pk;
    if (kind === "svc") {
      pkg = names.luSnake(lu) + "_SVC";
      pk = names.key(pkg);
      const isFrag = !!idx.fragments[luKey] && !idx.projections[luKey];
      addPkg(pk, spelled(pk, pkg), lu, isFrag ? "fragment-svc" : "svc");
    } else if (idx.utils[luKey]) {
      // A utility names its package when it is not <Name>_API: the framework's
      // do (Client.utility: CLIENT_SYS), the rest do not (FndSession.utility
      // is Fnd_Session_API, InvoiceLibrary.utility Invoice_Library_API).
      const u = idx.utils[luKey].find((r) => r.p) || idx.utils[luKey][0];
      const rule = names.luSnake(lu) + "_API";
      pkg = u.p ? spelled(names.key(u.p), u.p) : spelled(names.key(rule), rule);
      pk = names.key(pkg);
      addPkg(pk, pkg, lu, "utility");
    } else {
      const rule = names.luSnake(lu) + "_API";
      pk = names.key(rule);
      pkg = spelled(pk, rule);
      if (pkg.toLowerCase() !== rule.toLowerCase()) ruleMismatch++;
      addPkg(pk, pkg, lu, idx.entities[luKey] ? "entity" : "other");
    }
    idx.packages[pk].src.push({ l: layer, f, m: methods });
  }
  function addPkg(pk, n, lu, k) {
    if (!idx.packages[pk]) idx.packages[pk] = { n, lu, k, src: [] };
  }

  // Reports. The id is the report view (CUSTOMER_ORDER_CONF_REP), which
  // the RDF DEFINEs. A model reaches its RDF by file name (CustomerOrderConf
  // .report / .rdf), since its LU_NAME is not always the id (LU
  // EmployeeObjectivesInd, id EMPLOYEE_OBJECTIVES_IND_REP; LU TaxDcumentRep,
  // id TAX_DOCUMENT_REP). Schemas and layouts name the id themselves.
  const rdfByBase = {};
  for (const r of rep.rdfs) if (r.id) (rdfByBase[r.b] = rdfByBase[r.b] || []).push(r);
  const named = new Set(rep.schemas.map((x) => names.key(x.id)).concat(rep.layouts.map((x) => names.key(x.id))));
  const R = (id) => {
    const k = names.key(id);
    return idx.reports[k] || (idx.reports[k] = { id: String(id).toUpperCase(), models: [], rdfs: [], schemas: [], layouts: [] });
  };
  for (const r of rep.rdfs) {
    if (!r.id) continue;
    R(r.id).rdfs.push({ f: r.f, l: r.l, c: r.c, pkg: r.pkg, m: r.method, t: r.t });
  }
  for (const m of rep.models) {
    const rd = rdfByBase[m.b] || [];
    const same = rd.find((r) => r.l === m.l && r.c === m.c) || rd.find((r) => r.c === m.c) || rd[0];
    let id = same ? same.id : "";
    if (!id) id = named.has(names.key(m.lu)) ? m.lu : named.has(names.key(m.n + "Rep")) ? m.n + "Rep" : (m.lu || m.n);
    if (!same && !idx.reports[names.key(id)]) id = names.upperSnake(id);
    R(id).models.push({ f: m.f, l: m.l, n: m.n, lu: m.lu, c: m.c });
  }
  for (const x of rep.schemas) if (idx.reports[names.key(x.id)]) idx.reports[names.key(x.id)].schemas.push({ f: x.f, l: x.l });
  for (const x of rep.layouts) {
    const k = names.key(x.id);
    if (!k) continue;
    R(x.id).layouts.push({ f: x.f, l: x.l, t: x.t, s: x.s });
  }
  // A report's package is a package like any other: ifs_method and
  // ifs_callers read it. Its LU is the report id.
  for (const r of rep.rdfs) {
    if (!r.pkg) continue;
    const pk = names.key(r.pkg);
    addPkg(pk, spelled(pk, r.pkg), r.id || r.pkg, "report");
    idx.packages[pk].src.push({ l: r.l, f: r.f, m: r.methods });
  }

  let methodCount = 0;
  for (const p of Object.values(idx.packages)) for (const s of p.src) methodCount += s.m.length;
  let callCount = 0;
  for (const v of Object.values(calls)) callCount += v.length / 2;
  idx.stats = {
    files: idx.files.length,
    entities: Object.keys(idx.entities).length,
    enumerations: Object.keys(idx.enums).length,
    utilities: Object.keys(idx.utils).length,
    packages: Object.keys(idx.packages).length,
    methods: methodCount,
    projections: Object.keys(idx.projections).length,
    fragments: Object.keys(idx.fragments).length,
    clients: Object.keys(idx.clients).length,
    views: Object.keys(idx.views).length,
    reports: Object.keys(idx.reports).length,
    reportLayouts: rep.layouts.length,
    callSites: callCount,
    packageNameRuleMismatches: ruleMismatch,
    seconds: Math.round((Date.now() - t0) / 1000),
  };
  return { idx, calls };
}

function scanCalls(text, f, calls, spellings) {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.indexOf("_") < 0) continue;
    const t = line.trimStart();
    if (t.startsWith("--")) continue;
    CALL_RE.lastIndex = 0;
    let m;
    while ((m = CALL_RE.exec(line))) {
      const pk = names.key(m[1]);
      const k = pk + "." + m[2].toLowerCase();
      const arr = calls[k] || (calls[k] = []);
      if (arr.length < 2 || arr[arr.length - 2] !== f || arr[arr.length - 1] !== i + 1) arr.push(f, i + 1);
      const sp = spellings[pk] || (spellings[pk] = {});
      const w = m[1];
      sp[w] = (sp[w] || 0) + 1;
    }
  }
}

function main() {
  const args = process.argv.slice(2);
  const opt = {};
  for (let i = 0; i < args.length; i++) if (args[i].startsWith("--")) opt[args[i].slice(2)] = args[i + 1];
  const cfg = loadConfig(opt.config ? Object.assign({}, process.env, { IFS_CLOUD_MCP_CONFIG: opt.config }) : process.env);
  if (!cfg.releases) throw new Error("No \"releases\" in " + (cfg.file || "config.json") + ": name each release's source folders, e.g. \"releases\": { \"25.1.3\": { \"Core\": \"C:/IFS/25.1.3/core\" } }.");
  const releases = opt.release ? [opt.release] : Object.keys(cfg.releases);
  fs.mkdirSync(cfg.indexDir, { recursive: true });
  for (const r of releases) {
    log("== " + r);
    const { idx, calls } = build(cfg, r);
    fs.writeFileSync(path.join(cfg.indexDir, r + ".json"), JSON.stringify(idx));
    fs.writeFileSync(path.join(cfg.indexDir, r + ".calls.json"), JSON.stringify(calls));
    log(JSON.stringify(idx.stats, null, 1));
  }
}

if (require.main === module) {
  try { main(); } catch (e) { log("build failed: " + (e && e.stack || e)); process.exit(1); }
}

module.exports = { build };
