"use strict";
// Operational reports: the .report model (blocks, parameters, texts), the
// .rdf PL/SQL package, the .xsd schema and the .rdl layouts. Five file
// types, joined on the report id (CUSTOMER_ORDER_CONF_REP), which each of
// them names in its own way: the model's LU_NAME (CustomerOrderConfRep), the
// RDF's DEFINE VIEW, the schema's <?report package=…?> and the layout's
// <report-id>. names.key() makes those one key.

const xml = require("./xml");
const names = require("./names");

// ---------------------------------------------------------------- model

// An XML element name: the model's override, else every capital gets an
// underscore (TCompanyPhone -> T_COMPANY_PHONE, Gtin14Title -> GTIN14_TITLE).
// A trailing underscore is dropped (Txtpotertial_ -> TXTPOTERTIAL).
function element(node) {
  return xml.codeGen(node).XML_ELEMENT_NAME || names.upperSnake(xml.text(node, "NAME").replace(/_+$/, ""));
}

function attrsOf(node) {
  return xml.kids(xml.child(node, "ATTRIBUTES"), "ATTRIBUTE").map((a) => ({
    name: xml.text(a, "NAME"), el: element(a), type: xml.text(a, "DATATYPE"), length: xml.text(a, "LENGTH"),
    flag: xml.text(a, "IS_FLAG") === "1",
  }));
}

function aggsOf(node) {
  return xml.kids(xml.child(node, "AGGREGATES"), "AGGREGATE").map((g) => ({
    name: xml.text(g, "NAME"), el: element(g), array: xml.text(g, "IS_ARRAY") === "1", block: xml.text(g, "BLOCK"),
  }));
}

function parseModel(text) {
  const doc = xml.parse(text);
  const cg = xml.codeGen(doc);
  const m = {
    name: xml.text(doc, "NAME"), component: xml.text(doc, "COMPONENT"), lu: xml.text(doc, "LU_NAME"),
    layer: xml.text(doc, "LAYER"), schemaSource: cg.SCHEMA_SOURCE_NAME || "",
    blocks: {}, attrs: attrsOf(doc), aggs: aggsOf(doc), params: [], texts: [],
  };
  for (const b of xml.kids(xml.child(doc, "BLOCKS"), "BLOCK")) {
    const n = xml.text(b, "NAME");
    m.blocks[n] = { name: n, el: element(b), attrs: attrsOf(b), aggs: aggsOf(b) };
  }
  for (const p of xml.kids(xml.child(doc, "PARAMETERS"), "PARAMETER")) {
    const t = (tag) => xml.text(p, tag);
    m.params.push({
      name: t("NAME"), el: element(p), type: t("PARAMETER_DATATYPE"), length: t("LENGTH"), def: t("DEFAULT_VALUE"),
      label: xml.codeGen(p).LABEL_TEXT || "", mandatory: t("IS_MANDATORY") === "1", single: t("IS_SINGLE") === "1",
      between: t("ALLOW_BETWEEN") === "1", wildcards: t("ALLOW_WILDCARDS") === "1",
    });
  }
  for (const x of xml.kids(xml.child(doc, "TEXTS"), "TEXT")) {
    m.texts.push({ name: xml.text(x, "NAME"), el: element(x), value: xml.text(x, "VALUE") });
  }
  return m;
}

// The data tree under the report element. Each node: { path (element names
// from the report element down), block, attrs, depth }. An array aggregate
// is a container element holding the block's element (ORDER_LINES/ORDER_LINE);
// a single one is the aggregate's element alone.
function tree(m, rootEl) {
  const out = [];
  const used = new Set();
  // steps: how many path elements the aggregate added (2 for an array, 1 for a single).
  const walk = (path, blockName, attrs, aggs, depth, seen, steps) => {
    out.push({ path, block: blockName, attrs, depth, steps });
    if (depth > 14) return;
    for (const g of aggs) {
      const b = m.blocks[g.block];
      if (!b) { out.push({ path: path.concat(g.el), block: g.block, attrs: [], depth: depth + 1, steps: 1, missing: true }); continue; }
      used.add(b.name);
      if (seen.has(b.name)) { out.push({ path: path.concat(g.array ? [g.el, b.el] : [g.el]), block: b.name, attrs: [], depth: depth + 1, steps: g.array ? 2 : 1, loop: true }); continue; }
      const next = new Set(seen); next.add(b.name);
      walk(path.concat(g.array ? [g.el, b.el] : [g.el]), b.name, b.attrs, b.aggs, depth + 1, next, g.array ? 2 : 1);
    }
  };
  walk([rootEl], "", m.attrs, m.aggs, 0, new Set(), 1);
  const unused = Object.keys(m.blocks).filter((n) => !used.has(n));
  return { nodes: out, unused };
}

// Every element name the model would put in its schema, for checking the
// naming rule against a real .xsd.
function elementNames(m, rootEl) {
  const s = new Set([rootEl]);
  for (const n of tree(m, rootEl).nodes) { for (const e of n.path) s.add(e); for (const a of n.attrs) s.add(a.el); }
  for (const p of m.params) s.add(p.el);
  for (const t of m.texts) s.add(t.el);
  return s;
}

// ---------------------------------------------------------------- RDF

// DEFINE NAME = value, as SQL*Plus reads them (the value may be quoted).
function rdfDefines(text) {
  const defs = {};
  const re = /^DEFINE\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/gim;
  let m;
  while ((m = re.exec(text))) {
    let v = m[2];
    if (/^".*"$/.test(v)) v = v.slice(1, -1);
    defs[m[1].toUpperCase()] = v;
  }
  return defs;
}

// SQL*Plus substitution: &NAME, where one period right after the name is
// consumed (&PKG..&METHOD -> PKG.METHOD). Only DEFINEd names are replaced,
// and lines keep their numbers.
function rdfSubst(text, defs) {
  return text.replace(/&([A-Za-z_][A-Za-z0-9_]*)(\.?)/g, (all, n, dot) => {
    const v = defs[n.toUpperCase()];
    return v === undefined ? all : v;
  });
}

function sqlStrings(s, max) {
  const out = [];
  const re = /'((?:[^']|'')*)'|NULL\b/gi;
  let m;
  while ((m = re.exec(s)) && out.length < max) out.push(m[1] === undefined ? null : m[1].replace(/''/g, "'"));
  return out;
}

// What an RDF says about its report, with &DEFINEs substituted.
function parseRdf(raw) {
  const defs = rdfDefines(raw);
  const text = rdfSubst(raw, defs);
  const r = {
    defs, pkg: defs.PKG || "", view: defs.VIEW || "", method: defs.METHOD || "", lu: defs.LU || "",
    module: defs.MODULE || "", reptab: defs.REPTAB || "", title: "", custom: [], layouts: [],
  };
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trimStart();
    if (t.startsWith("--")) continue;
    if (/Report_SYS\.Define_Report_\s*\(/i.test(t)) {
      const s = sqlStrings(lines.slice(i, i + 4).join(" ").replace(/^.*?Define_Report_\s*\(/i, ""), 6);
      if (!r.view && s[0]) r.view = s[0];
      if (!r.module && s[1]) r.module = s[1];
      if (!r.lu && s[2]) r.lu = s[2];
      if (s[3]) r.title = s[3];
      if (!r.reptab && s[4]) r.reptab = s[4];
      if (s[5]) r.entry = s[5];
      r.defineLine = i + 1;
    } else if (/Enable_Custom_Fields_for_Lu\s*\(/i.test(t)) {
      const s = sqlStrings(t.replace(/^.*?Enable_Custom_Fields_for_Lu\s*\(/i, ""), 3);
      if (s[1]) r.custom.push({ lu: s[1], path: s[2] || "" });
    } else if (/Report_SYS\.Define_Report_Layout_\s*\(/i.test(t)) {
      const s = sqlStrings(lines.slice(i, i + 3).join(" ").replace(/^.*?Define_Report_Layout_\s*\(/i, ""), 3);
      if (s[1]) r.layouts.push({ file: s[1], title: s[2] || "" });
    }
  }
  return r;
}

// ---------------------------------------------------------------- layout and schema

function tagText(s, tag) {
  const m = new RegExp("<" + tag + ">([^<]*)</" + tag + ">").exec(s);
  return m ? xml.decode(m[1]).trim() : "";
}

// The layout's own <properties>: the first block of the file.
function layoutHead(text) {
  const end = text.indexOf("</properties>");
  const head = end > 0 ? text.slice(0, end) : text.slice(0, 6000);
  return {
    id: tagText(head, "report-id"), title: tagText(head, "report-title"), schema: tagText(head, "schema"),
    width: tagText(head, "width"), height: tagText(head, "height"), orientation: tagText(head, "combined"),
    margins: ["margin-top", "margin-right", "margin-bottom", "margin-left"].map((t) => tagText(head, t)),
  };
}

// <?report module="ORDER" package="CUSTOMER_ORDER_CONF_REP" ?> and the namespace.
function xsdHead(text) {
  const head = text.slice(0, 3000);
  const pi = /<\?report\b([^?]*)\?>/.exec(head);
  const attr = (n) => { const m = pi && new RegExp(n + '="([^"]*)"').exec(pi[1]); return m ? m[1] : ""; };
  const ns = /targetNamespace="([^"]*)"/.exec(head);
  return { id: attr("package"), module: attr("module"), ns: ns ? ns[1] : "" };
}

function xsdElements(text) {
  const s = new Set();
  const re = /<xs:element\s+name="([^"]+)"/g;
  let m;
  while ((m = re.exec(text))) s.add(m[1]);
  return s;
}

module.exports = { parseModel, tree, elementNames, rdfDefines, rdfSubst, parseRdf, layoutHead, xsdHead, xsdElements };
