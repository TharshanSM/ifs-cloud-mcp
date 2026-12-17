"use strict";
// ifs_report and ifs_layout: operational reports from their source files.

const fs = require("fs");
const path = require("path");
const names = require("./names");
const report = require("./report");
const layout = require("./layout");

const MAX_OUT = 14000;
function cap(s, hint) {
  if (s.length <= MAX_OUT) return s;
  const cut = s.lastIndexOf("\n", MAX_OUT);
  return s.slice(0, cut > 0 ? cut : MAX_OUT) + "\n… cut at " + MAX_OUT + " characters - " + (hint || "narrow it with filter.");
}

const coreFirst = (list) => list.slice().sort((a, b) => (a.l === "Cust") - (b.l === "Cust"));

function typeMark(a) {
  const t = String(a.type || "").toUpperCase();
  if (!t || t === "TEXT" || t === "STRING") return "";
  if (t === "NUMBER" || t === "INTEGER" || t === "DECIMAL") return ":N";
  if (/DATE|TIME/.test(t)) return ":D";
  return ":" + t[0] + t.slice(1).toLowerCase();
}
function typeFull(a) {
  const t = a.type ? a.type[0] + a.type.slice(1).toLowerCase() : "?";
  return t + (a.length ? "(" + a.length + ")" : "");
}

function listReports(store, q, limit) {
  const k = names.key(q);
  const out = [];
  for (const [rk, r] of Object.entries(store.idx.reports || {})) {
    const title = (r.rdfs[0] && r.rdfs[0].t) || "";
    const hay = [rk, names.key(title)].concat(r.models.map((m) => names.key(m.n))).join(" ");
    if (k && hay.indexOf(k) >= 0) out.push(r.id + (title ? " \"" + title + "\"" : ""));
    if (out.length >= limit) break;
  }
  return out;
}

// ---------------------------------------------------------------- ifs_report

function reportTool(store, a) {
  const nm = String(a.name || "").trim();
  let R = null, direct = null;
  if (/[\\/]/.test(nm) && /\.report$/i.test(nm)) {
    if (!fs.existsSync(nm)) return "No file " + nm + ".";
    direct = nm;
  } else {
    const k = store.report(nm);
    if (!k) {
      const near = listReports(store, nm, 12);
      return "No report named \"" + nm + "\" in " + store.release + ".\n" + (near.length ? "Did you mean: " + near.join(" · ") : "Try ifs_search with kind report and part of the title or id.");
    }
    R = store.idx.reports[k];
  }

  let shown, base = null, shownLabel;
  if (direct) {
    shown = report.parseModel(fs.readFileSync(direct, "utf8"));
    const k = store.report(shown.lu) || store.report(shown.name) || store.report(shown.name + "Rep");
    R = k ? store.idx.reports[k] : null;
    const std = R && coreFirst(R.models).find((m) => m.l !== "Cust");
    if (std) base = report.parseModel(store.read(std.f));
    shownLabel = "file " + direct;
  } else {
    const ms = coreFirst(R.models);
    const core = ms.find((m) => m.l !== "Cust"), cust = ms.find((m) => m.l === "Cust");
    const pick = cust || core;
    if (pick) shown = report.parseModel(store.read(pick.f));
    if (cust && core) base = report.parseModel(store.read(core.f));
    shownLabel = pick ? pick.l + " copy" : "";
  }
  const id = R ? R.id : names.upperSnake((shown && shown.lu) || "REPORT");
  const rdfs = R ? coreFirst(R.rdfs) : [];
  const rdfParsed = rdfs.map((x) => ({ x, r: report.parseRdf(store.read(x.f)) }));
  const mainRdf = rdfParsed.find((p) => p.x.l === "Cust") || rdfParsed[0];
  const title = mainRdf && mainRdf.r.title;
  const out = [];
  const comp = (shown && shown.component) || (rdfs[0] && rdfs[0].c) || "";
  out.push("Report " + id + (title ? " \"" + title + "\"" : "") + (comp ? " - component " + comp : ""));

  if (R) {
    if (R.models.length) {
      out.push("  model: " + coreFirst(R.models).map((m) => "[" + m.l + "] " + store.file(m.f).rel).join(" + ") +
        "  (model " + R.models[0].n + (R.models[0].lu ? ", LU " + R.models[0].lu : "") + ")");
    } else out.push("  model: none in the source (an RDF-only report)");
  }
  if (direct) out.push("  showing " + shownLabel + (base ? "; * marks what it has and the standard Core model does not" : ""));
  else if (base) out.push("  the customer layer has a full copy of the model, and the build uses it: shown below, * marks what it adds to Core's");

  if (rdfs.length) {
    const pkg = rdfs.find((x) => x.pkg) || {};
    const p = pkg.pkg ? store.idx.packages[names.key(pkg.pkg)] : null;
    const lineOf = (f) => {
      if (!p || !pkg.m) return "";
      const s = p.src.find((x) => x.f === f);
      const e = s && s.m.find((m) => m[0].toLowerCase() === String(pkg.m).toLowerCase());
      return e ? ":" + e[1] : "";
    };
    out.push("  package: " + (p ? p.n : pkg.pkg || "?") + (pkg.m ? "." + pkg.m : "") + "  " +
      rdfs.map((x) => "[" + x.l + "] " + store.file(x.f).rel + lineOf(x.f)).join(" + ") +
      (rdfs.length > 1 && rdfs.some((x) => x.l === "Cust") ? "  (the Cust RDF replaces Core's)" : ""));
    if (mainRdf) {
      const r = mainRdf.r;
      out.push("  result table " + (r.reptab || "?") + " · report view " + (r.view || id) + (r.lu ? " · LU " + r.lu : "") +
        (r.defineLine ? " · registered by Report_SYS.Define_Report_ at :" + r.defineLine : ""));
    }
  } else if (R) out.push("  package: no .rdf found for this report");

  const schemas = R ? coreFirst(R.schemas) : [];
  if (schemas.length) {
    const shownLayer = direct ? "Cust" : (shownLabel || "").split(" ")[0];
    const sc = schemas.find((x) => x.l === shownLayer) || schemas[schemas.length - 1];
    const stext = store.read(sc.f);
    const h = report.xsdHead(stext);
    out.push("  schema: " + schemas.map((x) => "[" + x.l + "] " + store.file(x.f).rel).join(" + ") + (h.ns ? " · namespace " + h.ns + " (layouts bind it as tns)" : ""));
    if (shown) {
      // The schema is generated from the model, so a name the model has and
      // the schema file lacks means the file is behind the model.
      const have = report.xsdElements(stext);
      const missing = [...report.elementNames(shown, id)].filter((n) => !have.has(n));
      const list = missing.slice(0, 8).join(", ") + (missing.length > 8 ? ", …" : "");
      if (missing.length && sc.l !== shownLayer) {
        out.push("  ⚠ the only schema file is " + sc.l + "'s, and it lacks " + missing.length + " element(s) the " + (direct ? "file" : shownLayer + " copy") + " has (" + list +
          "). The deployed schema is generated from the model; generate the model to get a schema with them.");
      } else if (missing.length) {
        out.push("  ⚠ the schema file lacks " + missing.length + " element(s) the model has (" + list +
          "): it is older than the model. Generate the model to refresh it before binding a layout to them.");
      }
    }
  }
  if (R && R.layouts.length) {
    const ls = coreFirst(R.layouts);
    out.push("  layouts (" + ls.length + "): " + ls.slice(0, 25).map((x) => path.basename(store.file(x.f).rel) + (x.t ? " \"" + x.t + "\"" : "") + " [" + x.l + "]").join(" · ") +
      (ls.length > 25 ? " … +" + (ls.length - 25) : "") + "  - ifs_layout outlines one");
  }
  if (!shown) return cap(out.join("\n"));

  const REQ = "/tns:" + id + "_REQUEST";
  const ROOT = REQ + "/tns:" + id;
  const t = report.tree(shown, id);
  // What the shown model adds to the base one (Core), by block and name.
  const baseKeys = new Set(), shownKeys = new Set();
  const keyOf = (blk, el) => blk + "|" + el;
  if (base) {
    for (const n of report.tree(base, id).nodes) for (const x of n.attrs) baseKeys.add(keyOf(n.block, x.el));
    for (const p of base.params) baseKeys.add("param|" + p.el);
    for (const x of base.texts) baseKeys.add("text|" + x.el);
    for (const b of Object.keys(base.blocks)) baseKeys.add("block|" + b);
  }
  const added = (k) => base && !baseKeys.has(k);
  for (const n of t.nodes) for (const x of n.attrs) shownKeys.add(keyOf(n.block, x.el));
  for (const p of shown.params) shownKeys.add("param|" + p.el);
  for (const x of shown.texts) shownKeys.add("text|" + x.el);
  for (const b of Object.keys(shown.blocks)) shownKeys.add("block|" + b);

  const filter = a.filter ? String(a.filter).toLowerCase() : "";
  const fkey = names.key(filter);
  const matches = (s) => !filter || String(s).toLowerCase().indexOf(filter) >= 0 || (fkey && names.key(s).indexOf(fkey) >= 0);

  if (filter) {
    const hits = [];
    const seen = new Set();
    for (const n of t.nodes) {
      const rel = n.path.slice(1);
      const at = ROOT + rel.map((e) => "/tns:" + e).join("");
      if (n.block && matches(n.block) && !seen.has("b" + at)) {
        seen.add("b" + at);
        hits.push("block " + n.block + (added("block|" + n.block) ? " *" : "") + " at " + at + (n.loop ? "  (repeats a block above it)" : "") +
          "\n      a table over it: body <data>" + rel.slice(-n.steps).map((e) => "tns:" + e).join("/") + "</data>, relative to its parent's row");
      }
      for (const x of n.attrs) {
        if (!matches(x.name) && !matches(x.el)) continue;
        const k = at + "/" + x.el;
        if (seen.has(k)) continue;
        seen.add(k);
        hits.push(x.el + (added(keyOf(n.block, x.el)) ? " *" : "") + "  " + typeFull(x) + "  (" + (n.block ? "block " + n.block : "report level") + ", attribute " + x.name + ")" +
          "\n      " + at + "/tns:" + x.el +
          "\n      label: " + REQ + "/tns:" + id + "_TRANSLATIONS/tns:ATTRIBUTE_DISPLAY_TEXTS" + rel.map((e) => "/tns:" + e).join("") + "/tns:" + x.el);
      }
    }
    for (const p of shown.params) if (matches(p.name) || matches(p.el)) {
      hits.push("parameter " + p.el + (added("param|" + p.el) ? " *" : "") + "  " + typeFull(p) + (p.def ? " default '" + p.def + "'" : "") +
        "\n      " + REQ + "/tns:" + id + "_DATA_ASSEMBLY_PARAMETERS/tns:" + p.el + "/tns:VALUE  (and …/tns:DISPLAY_TEXT)");
    }
    for (const x of shown.texts) if (matches(x.name) || matches(x.el) || matches(x.value)) {
      hits.push("text " + x.el + (added("text|" + x.el) ? " *" : "") + " \"" + x.value + "\"\n      " + REQ + "/tns:" + id + "_TRANSLATIONS/tns:REPORT_TEXTS/tns:" + x.el);
    }
    out.push("matching \"" + a.filter + "\" (" + hits.length + "):");
    out.push(hits.length ? hits.map((h) => "  " + h).join("\n") : "  nothing in the model");
    return cap(out.join("\n"));
  }

  if (shown.params.length) {
    out.push("parameters (" + shown.params.length + ") - " + REQ + "/tns:" + id + "_DATA_ASSEMBLY_PARAMETERS/tns:<NAME>/tns:VALUE; M mandatory, S single value, B between allowed, W wildcards:");
    for (const p of shown.params) {
      const f = [p.mandatory && "M", p.single && "S", p.between && "B", p.wildcards && "W"].filter(Boolean).join(" ");
      out.push("  " + p.el + (added("param|" + p.el) ? " *" : "") + "  " + typeFull(p) + (p.def ? " = '" + p.def + "'" : "") + (f ? "  " + f : "") + (p.label ? "  \"" + p.label + "\"" : ""));
    }
  }
  out.push("data - under " + ROOT + " (:N number, :D date, otherwise text" + (base ? "; * not in Core" : "") + "; ifs_report with filter gives one element's full path):");
  const printed = new Map();
  let skipUnder = null; // a repeated block's subtree is the same as the first time: not printed again
  for (const n of t.nodes) {
    const p = n.path.join("/");
    if (skipUnder && p.startsWith(skipUnder)) continue;
    skipUnder = null;
    const ind = "  ".repeat(n.depth + 1);
    const label = n.depth === 0 ? id : n.path.slice(-n.steps).join("/");
    const blk = n.block ? "  " + n.block + (added("block|" + n.block) ? " *" : "") : "";
    if (n.missing) { out.push(ind + label + blk + ": the model names this block but does not define it"); continue; }
    if (n.loop || (n.block && printed.has(n.block))) {
      const first = printed.get(n.block);
      out.push(ind + label + blk + ": same block as at " + (first ? (first.split("/").length > 3 ? "…/" : "") + first.split("/").slice(-3).join("/") : "a level above"));
      skipUnder = p + "/";
      continue;
    }
    if (n.block) printed.set(n.block, n.path.slice(1).join("/"));
    const attrs = n.attrs.map((x) => x.el + typeMark(x) + (added(keyOf(n.block, x.el)) ? "*" : ""));
    out.push(ind + label + blk + " (" + n.attrs.length + "): " + (attrs.join(", ") || "-"));
  }
  if (t.unused.length) out.push("blocks the report never reaches: " + t.unused.join(", "));
  if (shown.texts.length) {
    out.push("texts (" + shown.texts.length + ") - " + REQ + "/tns:" + id + "_TRANSLATIONS/tns:REPORT_TEXTS/tns:<NAME>: " +
      shown.texts.map((x) => x.el + (added("text|" + x.el) ? "*" : "") + " \"" + x.value + "\"").join(", "));
  }
  out.push("labels: every data element's translated label is under " + REQ + "/tns:" + id + "_TRANSLATIONS/tns:ATTRIBUTE_DISPLAY_TEXTS/<same path below " + id + ">.");
  if (mainRdf && mainRdf.r.custom.length) {
    out.push("custom fields: the RDF enables those of " + mainRdf.r.custom.map((c) => c.lu + " (" + (c.path === id ? "report level" : c.path.replace(id + "/", "")) + ")").join(", ") + ".");
  }
  if (base) {
    const dropped = [...baseKeys].filter((k) => !shownKeys.has(k)).map((k) => { const [b, e] = k.split("|"); return b === "param" || b === "text" || b === "block" ? b + " " + e : (b ? b + "." : "") + e; });
    if (dropped.length) out.push((direct ? "this file" : "the Cust copy") + " drops " + dropped.length + " that Core has: " + dropped.slice(0, 30).join(", ") + (dropped.length > 30 ? " …" : ""));
  }
  return cap(out.join("\n"));
}

// ---------------------------------------------------------------- ifs_layout

function layoutTool(store, a) {
  const nm = String(a.name || "").trim();
  let file, display, rid = "";
  const others = [];
  if (/[\\/]/.test(nm)) {
    if (!/\.rdl$/i.test(nm)) return "Give a Report Designer layout (.rdl) file.";
    if (!fs.existsSync(nm)) return "No file " + nm + ".";
    file = nm; display = nm;
  } else {
    const bare = nm.replace(/\.rdl$/i, "");
    let cands = store.layoutFiles[names.key(bare)] || [];
    // Spelled as a file - with .rdl, or exactly a layout's file name - it is
    // that file. Otherwise a report's name lists its layouts, even when one
    // file is named like the report (CUSTOMER_ORDER_CONF_REP has
    // CustomerOrderConfRep.rdl and two more); layer narrows that list.
    const exact = cands.filter(([rk, i]) => path.basename(store.file(store.idx.reports[rk].layouts[i].f).rel).replace(/\.rdl$/i, "").toLowerCase() === bare.toLowerCase());
    const isFile = /\.rdl$/i.test(nm) || exact.length > 0;
    if (exact.length) cands = exact;
    const rk = isFile ? null : store.report(nm);
    if (rk) {
      const R = store.idx.reports[rk];
      if (!R.layouts.length) return "Report " + R.id + " has no layout in the source.";
      const mine = R.layouts.map((x, i) => [rk, i]).filter(([, i]) => !a.layer || R.layouts[i].l === a.layer);
      if (!mine.length) return "Report " + R.id + " has no " + a.layer + " layout; its layouts are " + R.layouts.map((x) => path.basename(store.file(x.f).rel) + " [" + x.l + "]").join(", ") + ".";
      if (mine.length > 1) {
        return "Report " + R.id + " has " + mine.length + (a.layer ? " " + a.layer : "") + " layouts - name one:\n" +
          coreFirst(mine.map(([, i]) => R.layouts[i])).map((x) => "  " + path.basename(store.file(x.f).rel) + (x.t ? " \"" + x.t + "\"" : "") + " [" + x.l + "]  " + store.where(x.f)).join("\n");
      }
      cands = mine;
    }
    if (!cands.length) return "No layout or report named \"" + nm + "\". ifs_report lists a report's layouts; a path to any .rdl file works too.";
    let list = cands.map(([rk, i]) => ({ rk, x: store.idx.reports[rk].layouts[i] }));
    if (a.layer) list = list.filter((c) => c.x.l === a.layer);
    if (!list.length) return "No " + a.layer + " layout named " + nm + ".";
    list.sort((p, q) => (q.x.l === "Cust") - (p.x.l === "Cust")); // a Cust file of the same name is the one deployed
    const pick = list[0];
    for (const o of list.slice(1)) others.push("[" + o.x.l + "] " + store.file(o.x.f).rel);
    file = store.file(pick.x.f).abs;
    display = "[" + pick.x.l + "] " + store.file(pick.x.f).rel;
    rid = store.idx.reports[pick.rk].id;
  }
  let o;
  try { o = layout.outline(fs.readFileSync(file, "utf8"), { filter: a.filter, depth: +a.depth || 0, columns: !!a.columns }); }
  catch (e) { return "Cannot read " + display + ": " + e.message; }
  const h = o.head;
  const out = [];
  out.push("Layout " + display + (h.title ? " \"" + h.title + "\"" : "") + " - report " + (h.id || rid || "?") + (h.schema ? ", schema " + h.schema : ""));
  if (others.length) out.push("  also: " + others.join(", ") + " (pass layer to read it)");
  out.push("  page " + h.page + " · margins top/right/bottom/left " + h.margins + " cm · usable width " + (h.usable == null ? "?" : Math.round(h.usable * 100) / 100 + "cm"));
  if (o.pages.length) out.push("  pages: " + o.pages.join("; "));
  out.push("  … in paths = /tns:" + (h.id || "<ID>") + "_REQUEST/tns:" + (h.id || "<ID>") + " · a table body's <data> is what it loops over · a cell prints its own <data> · :N is the line in the file");
  if (o.warn.length) {
    out.push("geometry notes (" + o.warn.length + "; IFS's own layouts carry some too - look at the ones near what changed):");
    for (const w of o.warn.slice(0, 25)) out.push("  " + w);
    if (o.warn.length > 25) out.push("  … +" + (o.warn.length - 25));
  }
  if (a.filter) {
    out.push("matching \"" + a.filter + "\" in data, conditions and images (" + o.hits.length + "):");
    out.push(o.hits.length ? o.hits.map((x) => "  " + x).join("\n") : "  nothing");
  } else {
    out.push(...o.lines);
    if (o.hidden) out.push("(" + o.hidden + " tables nested deeper than " + a.depth + " not shown)");
  }
  return cap(out.join("\n"), "pass depth (e.g. 2) for the top levels, or filter for one element.");
}

module.exports = { report: reportTool, layout: layoutTool, listReports };
