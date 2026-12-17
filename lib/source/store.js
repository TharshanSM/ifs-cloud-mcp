"use strict";
// Loads a release's index and resolves names to source files.

const fs = require("fs");
const path = require("path");
const names = require("./names");
const report = require("./report");

class Store {
  constructor(cfg, release) {
    this.cfg = cfg;
    this.release = release;
    const file = path.join(cfg.indexDir, release + ".json");
    if (!fs.existsSync(file)) throw new Error("No index for " + release + " - run: node scripts/build-index.js --release " + release + " (in the ifs-cloud-mcp folder)");
    this.idx = JSON.parse(fs.readFileSync(file, "utf8"));
    // Roots come from the config when set, so a moved checkout only needs a config edit.
    this.roots = Object.assign({}, this.idx.roots, cfg.releases[release] || {});
    this.callsFile = path.join(cfg.indexDir, release + ".calls.json");
    this.calls = null;
    this._derive();
  }

  _derive() {
    const idx = this.idx;
    this.tables = {};
    this.baseViews = {};
    for (const [k, recs] of Object.entries(idx.entities)) {
      const core = recs.find((r) => r.l !== "Cust") || recs[0];
      const t = core.t || this.luBase(core.n) + "_TAB";
      const v = core.vw || this.luBase(core.n);
      this.tables[names.key(t)] = k;
      this.baseViews[names.key(v)] = k;
    }
    this.methods = {}; // lower-case method name (underscores count: X, X__ and X___ differ) -> [[pkgKey, srcIndex, entryIndex]]
    for (const [pk, p] of Object.entries(idx.packages)) {
      p.src.forEach((s, si) => s.m.forEach((m, mi) => {
        const k = m[0].toLowerCase();
        (this.methods[k] = this.methods[k] || []).push([pk, si, mi]);
      }));
    }
    // Reports by any name they go by: model, LU, package, file names.
    this.reportAlias = {};
    this.layoutFiles = {}; // key(layout file name) -> [[reportKey, layoutIndex]]
    const base = (f) => path.basename(idx.files[f]).replace(/\.[^.]+$/, "");
    for (const [k, r] of Object.entries(idx.reports || {})) {
      const add = (n) => { const a = names.key(n || ""); if (a && !idx.reports[a] && !this.reportAlias[a]) this.reportAlias[a] = k; };
      for (const m of r.models) { add(m.n); add(m.lu); add(base(m.f)); }
      for (const x of r.rdfs) { add(x.pkg); add(base(x.f)); }
      for (const x of r.schemas) add(base(x.f));
      r.layouts.forEach((x, i) => { const a = names.key(base(x.f)); (this.layoutFiles[a] = this.layoutFiles[a] || []).push([k, i]); add(base(x.f)); });
    }
    this.byLu = {}; // key(lu) -> [pkgKey]
    for (const [pk, p] of Object.entries(idx.packages)) {
      const k = names.key(p.lu);
      (this.byLu[k] = this.byLu[k] || []).push(pk);
    }
  }

  // CUSTOMER_ORDER for CustomerOrder: the package's spelling without _API,
  // upper-cased - tables and views are named like the package.
  luBase(lu) {
    const p = this.idx.packages[names.key(lu) + "api"];
    return (p ? p.n.replace(/_API$/i, "") : names.luSnake(lu)).toUpperCase();
  }

  // "Core:order/model/order/X.entity" -> { layer, rel, abs }
  file(f) {
    const s = this.idx.files[f];
    const i = s.indexOf(":");
    const layer = s.slice(0, i), rel = s.slice(i + 1);
    return { layer, rel, abs: path.join(this.roots[layer] || "", rel) };
  }

  read(f) {
    return fs.readFileSync(this.file(f).abs, "utf8");
  }

  // Source as the database sees it: an RDF's &DEFINEs substituted (lines unchanged).
  code(f) {
    const t = this.read(f);
    return /\.rdf$/i.test(this.idx.files[f]) ? report.rdfSubst(t, report.rdfDefines(t)) : t;
  }

  // A report from its id, model, LU, package or a file name.
  report(name) {
    const k = names.key(String(name || "").replace(/\.(rdl|xsd|report|rdf)$/i, ""));
    if (!k) return null;
    if (this.idx.reports && this.idx.reports[k]) return k;
    return this.reportAlias[k] || null;
  }

  where(f, line) {
    const x = this.file(f);
    return x.layer + " " + x.rel + (line ? ":" + line : "");
  }

  // An entity from its name, table, base view, other view or package.
  entity(name) {
    const k = names.key(name);
    if (this.idx.entities[k]) return k;
    if (this.tables[k]) return this.tables[k];
    if (this.baseViews[k]) return this.baseViews[k];
    const v = this.idx.views[k];
    if (v && this.idx.entities[names.key(v[0].lu)]) return names.key(v[0].lu);
    const p = this.idx.packages[k];
    if (p && this.idx.entities[names.key(p.lu)]) return names.key(p.lu);
    if (/api$/.test(k) && this.idx.entities[k.slice(0, -3)]) return k.slice(0, -3);
    return null;
  }

  // A package from its name, or from an LU / projection name.
  pkg(name) {
    const k = names.key(name);
    if (this.idx.packages[k]) return k;
    for (const suffix of ["api", "sys", "svc"]) if (this.idx.packages[k + suffix]) return k + suffix;
    const lu = this.byLu[k];
    if (lu && lu.length === 1) return lu[0];
    if (lu) return lu.find((pk) => this.idx.packages[pk].k !== "svc") || lu[0];
    return null;
  }

  // Core record first, then the customer layer.
  recs(map, k) {
    const r = (this.idx[map][k] || []).slice();
    r.sort((a, b) => (a.l === "Cust") - (b.l === "Cust"));
    return r;
  }

  viewsByLu() {
    if (!this._viewsByLu) {
      const m = (this._viewsByLu = {});
      for (const recs of Object.values(this.idx.views)) for (const v of recs) (m[names.key(v.lu)] = m[names.key(v.lu)] || []).push(v);
    }
    return this._viewsByLu;
  }

  clientsByProjection() {
    if (!this._clients) {
      const m = (this._clients = {});
      for (const recs of Object.values(this.idx.clients)) for (const c of recs) {
        if (c.p) (m[names.key(c.p)] = m[names.key(c.p)] || []).push(c.n + (c.l === "Cust" ? " (Cust)" : ""));
      }
    }
    return this._clients;
  }

  // "Package.Method" holding line `line` of file `f`, or "".
  methodAt(f, line) {
    if (!this._fileMethods) {
      const m = (this._fileMethods = {});
      for (const p of Object.values(this.idx.packages)) for (const s of p.src) m[s.f] = { pkg: p.n, list: s.m };
    }
    const fm = this._fileMethods[f];
    if (!fm) return "";
    let best = null;
    for (const e of fm.list) { if (e[1] <= line) best = e; else break; }
    return best ? fm.pkg + "." + best[0] : "";
  }

  loadCalls() {
    if (!this.calls) this.calls = fs.existsSync(this.callsFile) ? JSON.parse(fs.readFileSync(this.callsFile, "utf8")) : {};
    return this.calls;
  }
}

module.exports = { Store };
