"use strict";
// ifs_client: what a Marble client (or a fragment's client part) holds -
// navigator entries, pages and what each places, lists, groups, selectors,
// cards, commands and what they run - instead of reading thousands of lines.

const fs = require("fs");
const path = require("path");
const names = require("./names");
const C = require("./client");
const { World } = require("./client-check");

const MAX_OUT = 14000;
const key = (s) => names.key(String(s || ""));
function cap(s) {
  if (s.length <= MAX_OUT) return s;
  const cut = s.lastIndexOf("\n", MAX_OUT);
  return s.slice(0, cut > 0 ? cut : MAX_OUT) + "\n… cut at " + MAX_OUT + " characters - narrow it with part or filter.";
}
const plural = (n, w) => n + " " + w + (n === 1 ? "" : "s");
// Kinds in the order a reader wants them.
const ORDER = ["page", "assistant", "tree", "list", "group", "selector", "card", "singleton", "dialog", "fieldset", "command", "searchcontext", "stateindicator"];

// The files to show: [{ text, where, layer, isFrag }].
function sources(store, a) {
  let name = String(a.name || "").trim();
  let part = a.part ? String(a.part) : "";
  if (!name) throw new Error("name is required: a client, Client/Page, a fragment, or a .client / .fragment file");
  if (/\.(client|fragment)$/i.test(name) && fs.existsSync(name)) {
    const isFrag = /\.fragment$/i.test(name);
    return { files: [{ text: fs.readFileSync(name, "utf8").replace(/^﻿/, ""), where: name.split(path.sep).join("/"), layer: /-Cust\./i.test(name) ? "Cust" : "", isFrag }], part, isFrag };
  }
  name = name.replace(/^.*?\bpage\//i, ""); // a page URL: …/main/ifsapplications/web/page/CustomerOrder/Form
  const m = /^([A-Za-z0-9_]+)[/.]([A-Za-z0-9_]+)/.exec(name); // CustomerOrder/Form
  if (m && !store.idx.clients[key(name)]) { name = m[1]; if (!part) part = m[2]; }
  const k = key(name);
  const map = store.idx.clients[k] ? "clients" : store.idx.fragments[k] ? "fragments" : null;
  if (!map) return null;
  const isFrag = map === "fragments";
  let recs = store.recs(map, k);
  if (a.layer) recs = recs.filter((r) => r.l === a.layer);
  const files = [];
  for (const r of recs) { try { files.push({ text: store.read(r.f), where: store.where(r.f), layer: r.l, isFrag }); } catch (e) { /* moved */ } }
  return { files, part, isFrag };
}

function client(store, a) {
  const src = sources(store, a);
  if (!src) return "No client or fragment named \"" + a.name + "\" in " + store.release + ". ifs_search with kind client finds names.";
  if (!src.files.length) return "No " + (a.layer || "") + " file for " + a.name + ".";
  const world = new World(store);
  const parsed = src.files.map((f) => Object.assign({ p: C.parseClient(f.text, f.isFrag) }, f));
  const first = parsed[0];
  const h = first.p.header;
  const nm = h.client || h.fragment || a.name;
  if (src.part) return cap(part(world, parsed, src.part, nm));
  const out = [];
  out.push((src.isFrag ? "Fragment " : "Client ") + nm + " - " + (h.component || "?") + ", " + parsed.map((x) => x.p.header.layer || x.layer || "?").join(" + "));
  if (h.description && !/useful description/i.test(h.description)) out.push("  \"" + h.description + "\"");
  out.push("  source: " + parsed.map((x) => x.where + " (" + x.text.split(/\r?\n/).length + " lines)").join(" + "));
  const proj = parsed.map((x) => x.p.header.projection).find(Boolean);
  if (proj) out.push("  projection " + proj + " - ifs_projection " + proj + " for its entity sets, actions and functions");
  const incs = [...new Set(parsed.flatMap((x) => x.p.includes.map((i) => i.name)))];
  if (incs.length) out.push("  includes " + plural(incs.length, "fragment") + ": " + incs.slice(0, 40).join(", ") + (incs.length > 40 ? " … " + (incs.length - 40) + " more" : ""));
  const nav = parsed.flatMap((x) => x.p.navigator.map((e) => Object.assign({ layer: x.layer }, e)));
  if (nav.length) {
    out.push("navigator:");
    for (const e of nav.slice(0, 20)) out.push("  " + e.name + (e.parent ? " under " + e.parent + (e.index !== undefined ? " at " + e.index : "") : "") + (e.target ? ": " + e.target.kind + " " + e.target.name : "") + (e.label ? " \"" + e.label + "\"" : "") + " :" + e.line + tag(e.layer, parsed));
  }
  const filter = a.filter ? String(a.filter).toLowerCase() : "";
  const all = parsed.flatMap((x) => x.p.defs.map((d) => ({ d, x })));
  const byKind = new Map();
  for (const it of all) {
    if (filter && !matches(it.d, filter)) continue;
    if (!byKind.has(it.d.kind)) byKind.set(it.d.kind, []);
    byKind.get(it.d.kind).push(it);
  }
  const kinds = [...byKind.keys()].sort((p, q) => rank(p) - rank(q) || (p < q ? -1 : 1));
  if (filter) out.push("definitions matching \"" + a.filter + "\" (name, entity, fields, calls):");
  for (const kind of kinds) {
    const list = byKind.get(kind);
    if (kind === "page" || kind === "assistant") {
      out.push(kind + "s (" + list.length + "):");
      for (const { d, x } of list.slice(0, 30)) {
        const r = C.refsOf(d);
        const placed = summarizePlaces(r.places);
        out.push("  " + ann(d) + d.name + (d.using ? " using " + d.using : "") + (d.entity ? " for " + d.entity : "") + (d.label ? " \"" + d.label + "\"" : "") + " :" + d.line + tag(x.layer, parsed) + (placed ? " - " + placed : ""));
      }
      if (list.length > 30) out.push("  … " + (list.length - 30) + " more");
      continue;
    }
    const items = list.map(({ d, x }) => {
      const r = C.refsOf(d);
      const bits = [];
      if (kind === "command") {
        const runs = r.calls.map((c) => c.op + "()").concat(r.opens.map((o) => o.kind + " " + o.name));
        if (runs.length) bits.push("-> " + [...new Set(runs)].slice(0, 3).join(", "));
      } else {
        const nf = r.fields.filter((f) => C.FIELD_KINDS.has(f.kind)).length;
        if (nf) bits.push(plural(nf, "field"));
        const nc = r.places.filter((p) => p.kind === "command").length;
        if (nc) bits.push(plural(nc, "command"));
      }
      return ann(d) + d.name + (d.entity ? "(" + d.entity + ")" : d.using ? "(using " + d.using + ")" : "") + " :" + d.line + tag(x.layer, parsed) + (bits.length ? " " + bits.join(", ") : "");
    });
    const shown = items.slice(0, kind === "command" ? 60 : 80);
    out.push(kind + "s (" + list.length + "): " + shown.join("; ") + (items.length > shown.length ? "; … " + (items.length - shown.length) + " more (filter narrows)" : ""));
  }
  if (!kinds.length) out.push(filter ? "  nothing" : "no definitions");
  out.push("", "part with a definition's name shows it in full: fields and the attributes they use, what it places, what its commands run.");
  return cap(out.join("\n"));
}

function rank(kind) { const i = ORDER.indexOf(kind); return i < 0 ? ORDER.length : i; }
function ann(d) { const o = d.ann.find((x) => /^@(Override|Overtake)\b/.test(x)); return o ? o.split(/\s/)[0] + " " : ""; }
function tag(layer, parsed) { return parsed.length > 1 && layer === "Cust" ? " [Cust]" : ""; }

function matches(d, f) {
  if (d.name.toLowerCase().indexOf(f) >= 0 || (d.entity || "").toLowerCase().indexOf(f) >= 0 || (d.using || "").toLowerCase().indexOf(f) >= 0) return true;
  const r = C.refsOf(d);
  return r.fields.some((x) => x.path.toLowerCase().indexOf(f) >= 0) || r.calls.some((x) => x.op.toLowerCase().indexOf(f) >= 0) ||
    r.places.some((x) => x.name.toLowerCase().indexOf(f) >= 0);
}

function summarizePlaces(places) {
  const by = new Map();
  for (const p of places) {
    if (!by.has(p.kind)) by.set(p.kind, []);
    by.get(p.kind).push(p.name + (p.args ? "(" + p.args.join(", ") + ")" : "") + (p.bind ? " bind " + p.bind : ""));
  }
  const parts = [];
  for (const kind of ["selector", "group", "list", "singleton", "card", "tree", "stateindicator", "command"]) {
    const l = by.get(kind);
    if (!l) continue;
    if (kind === "command") { parts.push(plural(l.length, "command")); continue; }
    parts.push(kind + (l.length > 1 ? "s" : "") + " " + l.slice(0, 8).join(", ") + (l.length > 8 ? " … " + (l.length - 8) + " more" : ""));
  }
  return parts.join("; ");
}

// One definition in full, from this client (and its Cust overlay) or the
// fragments it includes.
function part(world, parsed, name, clientName) {
  const found = [];
  for (const x of parsed) for (const d of x.p.defs) if (key(d.name) === key(name)) found.push({ d, where: x.where, layer: x.layer, text: x.text });
  if (!found.length) {
    // From an included fragment.
    for (const x of parsed) {
      const defs = world.clientDefs(x.p, "");
      for (const [dk, list] of defs) if (dk.split(":")[1] === key(name)) for (const it of list) if (it.where) found.push({ d: it.def, where: it.where, layer: "", text: null });
      if (found.length) break;
    }
  }
  if (!found.length) {
    const near = parsed.flatMap((x) => x.p.defs).filter((d) => d.name.toLowerCase().indexOf(String(name).toLowerCase().slice(0, 6)) >= 0).slice(0, 12).map((d) => d.kind + " " + d.name);
    return "No definition " + name + " in " + clientName + " or the fragments it includes." + (near.length ? " Similar: " + near.join(", ") : "");
  }
  const out = [];
  for (const { d, where, layer } of found) {
    const r = C.refsOf(d);
    out.push(ann(d) + d.kind + " " + d.name + (d.entity ? " for " + d.entity : "") + (d.using ? " using " + d.using + (d.usingArgs ? "(" + d.usingArgs.join(", ") + ")" : "") : "") + (d.clone ? " clone " + d.clone : "") +
      " - " + where + ":" + d.line + "-" + d.end + (layer ? " [" + layer + "]" : ""));
    if (d.label) out.push("  label \"" + d.label + "\"");
    const fields = r.fields.filter((f) => C.FIELD_KINDS.has(f.kind) || / unit$/.test(f.kind));
    if (fields.length) {
      out.push("  fields (" + fields.filter((f) => C.FIELD_KINDS.has(f.kind)).length + "):");
      const withs = new Map(r.withs.map((w) => [w.line + ":" + w.field, w.name]));
      for (const f of fields) {
        if (/ unit$/.test(f.kind)) continue;
        const w = withs.get(f.line + ":" + f.path);
        out.push("    " + f.kind + " " + f.path + (w ? " with " + w : "") + (f.ctx ? "  (in " + f.ctx.replace(/^@/, "") + ")" : "") + " :" + f.line);
      }
    }
    const places = r.places.filter((p) => p.kind !== "command");
    if (places.length) out.push("  places: " + places.map((p) => p.kind + " " + p.name + (p.args ? "(" + p.args.join(", ") + ")" : "") + (p.bind ? " bind " + p.bind : "") + (p.using ? " using " + p.using : "") + " :" + p.line).join("; "));
    const cmds = r.places.filter((p) => p.kind === "command");
    if (cmds.length) out.push("  commands: " + cmds.map((p) => p.name + " :" + p.line).join(", "));
    if (r.calls.length) out.push("  calls: " + r.calls.map((c) => c.op + "(" + c.args.join(", ") + ") :" + c.line).join("; "));
    if (r.opens.length) out.push("  opens: " + r.opens.map((o) => o.kind + " " + o.name + " :" + o.line).join("; "));
    if (r.nested.length) out.push("  nested: " + r.nested.map((n) => n.kind + " " + n.name + " for " + n.entity.replace(/^@/, "") + " :" + n.line).join("; "));
  }
  return out.join("\n");
}

module.exports = { client };
