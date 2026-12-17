"use strict";
// IFS Marble client files: a .client, or the CLIENT FRAGMENTS part of a
// .fragment. A statement scanner, not a full grammar: a statement ends at a
// ";" or opens a block at a "{" (outside brackets and strings); "@…" lines
// are annotations on the next statement. Comments are "--", "//" and
// "/* … */"; strings are "…" with backslash escapes and may span lines.
//
// What it gives: the header, included fragments, navigator entries, and each
// top-level definition (page, list, group, selector, command, card,
// assistant, dialog, …) with what it shows (fields and the attributes they
// name), what it places (lists, groups, commands … by name), and what its
// commands run (call, assistant, dialog).

const HEADER = new Set(["client", "fragment", "component", "layer", "projection", "description", "include", "warningsenabled", "category"]);

// Fields: the first argument names an attribute of the definition's entity
// (Attr, or Ref.Attr through a reference); lov/multilov name a reference.
// (addressfield, computedfield and daterangefield name a field, not an attribute.)
const FIELD_KINDS = new Set(["field", "lov", "multilov", "static", "badge", "measure", "currency", "radiogroup", "imagefield", "itempicker", "tracker", "progressfield", "multiselectfield", "stateindicatorfield"]);
// Comma lists of attributes.
const LIST_KINDS = new Set(["fieldranking", "fieldorder", "defaultsearchfields"]);

// Comments out, string contents blanked (quotes kept), newlines and offsets kept.
function clean(text) {
  let out = "";
  const n = text.length;
  let i = 0;
  while (i < n) {
    const c = text[i], d = text[i + 1];
    if (c === '"') {
      out += '"'; i++;
      while (i < n) {
        if (text[i] === "\\" && i + 1 < n) { out += text[i + 1] === "\n" ? " \n" : "  "; i += 2; continue; }
        if (text[i] === '"') { out += '"'; i++; break; }
        out += text[i] === "\n" ? "\n" : " ";
        i++;
      }
      continue;
    }
    if ((c === "-" && d === "-") || (c === "/" && d === "/")) { while (i < n && text[i] !== "\n") { out += " "; i++; } continue; }
    if (c === "/" && d === "*") {
      const j = text.indexOf("*/", i + 2);
      const e = j < 0 ? n : j + 2;
      out += text.slice(i, e).replace(/[^\n]/g, " ");
      i = e;
      continue;
    }
    out += c; i++;
  }
  return out;
}

// The statement tree: { head, line, ann: [], kids: [] | null, end }.
function tree(code, firstLine, lastLine) {
  const root = { head: "", line: 0, ann: [], kids: [] };
  const stack = [root];
  let cur = "", curLine = 0, ann = [], paren = 0, bracket = 0, line = 1;
  const flush = (kids) => {
    const head = cur.replace(/\s+/g, " ").trim();
    const node = { head, line: curLine || line, ann, kids };
    cur = ""; curLine = 0; ann = []; paren = 0; bracket = 0;
    return node;
  };
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (ch === "\n") { line++; if (cur) cur += " "; continue; }
    if (line < firstLine) continue;
    if (lastLine && line > lastLine) break;
    if (!cur.trim() && ch === "@") {
      let j = code.indexOf("\n", i);
      if (j < 0) j = code.length;
      ann.push(code.slice(i, j).replace(/\s+/g, " ").trim());
      i = j - 1;
      continue;
    }
    if (ch === "(") paren++;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    else if (ch === "[") bracket++;
    else if (ch === "]") bracket = Math.max(0, bracket - 1);
    if (!paren && !bracket) {
      if (ch === ";") { const nd = flush(null); if (nd.head) stack[stack.length - 1].kids.push(nd); continue; }
      if (ch === "{") { const nd = flush([]); stack[stack.length - 1].kids.push(nd); stack.push(nd); continue; }
      if (ch === "}") {
        if (cur.trim()) stack[stack.length - 1].kids.push(flush(null));
        cur = ""; ann = [];
        if (stack.length > 1) stack.pop().end = line;
        continue;
      }
    }
    if (!cur.trim() && /\S/.test(ch)) curLine = line;
    cur += ch;
  }
  return root;
}

// "list Name(Arg) for Entity using Set(args) bind Selector with Other clone Source"
function parseHead(head) {
  const h = { kind: "", name: "", args: null };
  const m = /^([A-Za-z][A-Za-z0-9_]*)\s*(.*)$/.exec(head);
  if (!m) return h;
  h.kind = m[1].toLowerCase();
  let rest = m[2];
  const nm = /^([A-Za-z_][A-Za-z0-9_.]*)\s*/.exec(rest);
  if (nm && !/^(for|using|bind|with|clone)$/.test(nm[1])) {
    h.name = nm[1];
    rest = rest.slice(nm[0].length);
    if (rest[0] === "(") {
      const close = matching(rest, 0);
      h.args = splitArgs(rest.slice(1, close < 0 ? rest.length : close));
      rest = close < 0 ? "" : rest.slice(close + 1);
    }
  }
  const word = (w) => { const r = new RegExp("\\b" + w + "\\s+([A-Za-z_][A-Za-z0-9_.]*)\\s*(\\(([^)]*)\\))?").exec(rest); return r ? { name: r[1], args: r[2] !== undefined ? splitArgs(r[3]) : null } : null; };
  const f = word("for"); if (f) h.entity = f.name;
  const u = word("using"); if (u) { h.using = u.name; h.usingArgs = u.args; }
  const b = word("bind"); if (b) h.bind = b.name;
  const w = word("with"); if (w) h.with = w.name;
  const c = word("clone"); if (c) h.clone = c.name;
  const p = /\bparent\s+([A-Za-z0-9_.]+)(\s+at\s+index\s+(\d+))?/.exec(rest);
  if (p) { h.parent = p[1]; if (p[3]) h.index = +p[3]; }
  h.rest = rest.trim();
  return h;
}

function matching(s, open) {
  let d = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === "(") d++;
    else if (s[i] === ")") { d--; if (!d) return i; }
  }
  return -1;
}

function splitArgs(s) {
  const out = [];
  let d = 0, cur = "";
  for (const ch of String(s || "")) {
    if (ch === "(" || ch === "[") d++;
    if (ch === ")" || ch === "]") d--;
    if (ch === "," && !d) { out.push(cur.trim()); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim() || out.length) out.push(cur.trim());
  return out;
}

function parseClient(text, isFragment) {
  const code = clean(text);
  const lines = text.split(/\r?\n/);
  let last = 0;
  if (isFragment) {
    const i = lines.findIndex((l) => /^-+\s*PROJECTION FRAGMENTS\s*-+/.test(l));
    if (i >= 0) last = i; // 1-based: the marker line itself is not read
  }
  const root = tree(code, 1, last);
  const res = { header: {}, includes: [], defs: [], navigator: [], warnings: [] };
  for (const nd of root.kids) {
    const h = parseHead(nd.head);
    if (HEADER.has(h.kind)) {
      if (h.kind === "include") {
        const m = /^include\s+fragment\s+([A-Za-z0-9_]+)/.exec(nd.head);
        if (m) res.includes.push({ name: m[1], ann: nd.ann, line: nd.line });
      } else if (h.kind === "warningsenabled") {
        res.warnings.push(...nd.head.replace(/^warningsenabled\s*=\s*/, "").split(/\s*,\s*/).filter(Boolean));
      } else if (h.kind === "description") {
        res.header.description = (/"([^"]*)"/.exec(text.split(/\r?\n/)[nd.line - 1] || "") || [])[1] || "";
      } else if (h.name) res.header[h.kind] = h.name;
      continue;
    }
    if (h.kind === "navigator") {
      for (const e of nd.kids || []) {
        const eh = parseHead(e.head);
        if (eh.kind !== "entry") continue;
        const entry = { name: eh.name, parent: eh.parent || "", index: eh.index, line: e.line, ann: e.ann, label: "", target: null };
        for (const k of e.kids || []) {
          const kh = parseHead(k.head);
          if (kh.kind === "label") entry.label = labelText(lines, k.line);
          else if (/^(page|assistant|tree|list|lobby)$/.test(kh.kind) && kh.name) entry.target = { kind: kh.kind, name: kh.name, line: k.line };
        }
        res.navigator.push(entry);
      }
      continue;
    }
    if (!h.name) continue;
    const def = { kind: h.kind, name: h.name, entity: h.entity || "", using: h.using || "", usingArgs: h.usingArgs || null, clone: h.clone || "", ann: nd.ann, line: nd.line, end: nd.end || nd.line, node: nd, label: "" };
    for (const k of nd.kids || []) if (/^label\s*=/.test(k.head)) { def.label = labelText(lines, k.line); break; }
    res.defs.push(def);
  }
  return res;
}

function labelText(lines, line) {
  const m = /"((?:[^"\\]|\\.)*)"/.exec(lines[line - 1] || "");
  return m ? m[1] : "";
}

// What a definition refers to, walked through every nested block.
//   fields: { kind, path, line, ctx }   path "Attr" or "Ref.Attr"; ctx the
//           entity the field belongs to ("" = the definition's)
//   places: { kind, name, args, bind, using, usingArgs, line, ann }
//   withs:  { name, field, line }        lov … with Selector / List
//   calls:  { op, args, line }
//   opens:  { kind: assistant|dialog, name, line }
function refsOf(def) {
  const out = { fields: [], places: [], withs: [], calls: [], opens: [], nested: [] };
  const visit = (nd, ctx) => {
    for (const k of nd.kids || []) {
      const h = parseHead(k.head);
      if (!h.kind) continue;
      if (FIELD_KINDS.has(h.kind) && h.name) {
        out.fields.push({ kind: h.kind, path: h.name, line: k.line, ctx, ann: k.ann });
        if ((h.kind === "measure" || h.kind === "currency") && h.args && h.args[0] && /^[A-Za-z][\w.]*$/.test(h.args[0])) out.fields.push({ kind: h.kind + " unit", path: h.args[0], line: k.line, ctx, ann: k.ann });
        if (h.with) out.withs.push({ name: h.with, field: h.name, kind: h.kind, line: k.line, ann: k.ann });
      } else if (LIST_KINDS.has(h.kind)) {
        const list = k.head.replace(/^\w+\s*(=\s*)?/, "").split(/\s*,\s*/).map((x) => x.trim().split(/\s+/)[0]).filter((x) => /^[A-Za-z][\w.]*$/.test(x));
        for (const p of list) out.fields.push({ kind: h.kind, path: p, line: k.line, ctx, ann: k.ann });
      } else if (h.kind === "call") {
        const m = /^call\s+([A-Za-z][A-Za-z0-9_.]*)\s*(\(([\s\S]*)\))?/.exec(k.head);
        if (m) out.calls.push({ op: m[1], args: m[2] ? splitArgs(m[3].replace(/\)\s*(into\b[\s\S]*)?$/, "")) : [], line: k.line, ann: k.ann });
      } else if ((h.kind === "assistant" || h.kind === "dialog") && h.name && /^\w+\s+\w+\s*(\(|$|into\b)/.test(k.head) && nd !== def.node) {
        out.opens.push({ kind: h.kind, name: h.name, line: k.line, ann: k.ann });
      } else if (h.name && k.kids && (h.entity || (h.using && !PLACEABLE.has(h.kind)))) {
        // A definition inside a definition (a tree's node, a ganttchart's
        // item, a map's pin): its fields are its own entity's. "@Set" is an
        // entity set (or a function) the checker resolves.
        const ctx2 = h.entity || "@" + h.using;
        out.nested.push({ kind: h.kind, name: h.name, entity: ctx2, line: k.line });
        visit(k, ctx2);
        continue;
      } else if (h.name && !h.entity && PLACEABLE.has(h.kind) && h.name.indexOf(".") < 0) { // Client.Tree: another client's
        out.places.push({ kind: h.kind, name: h.name, args: h.args, bind: h.bind || "", using: h.using || "", usingArgs: h.usingArgs || null, line: k.line, ann: k.ann, ctx });
      }
      if (k.kids) visit(k, ctx);
    }
  };
  visit(def.node, "");
  return out;
}

// Kinds that are defined at the top level and placed by name elsewhere.
const PLACEABLE = new Set(["list", "group", "selector", "card", "singleton", "command", "fieldset", "stateindicator", "tree", "sheet", "imageviewer",
  "searchcontext", "stackedchart", "barchart", "piechart", "linechart", "funnelchart", "radarchart", "calendar", "timeline", "ganttchart", "chart",
  "groupingfieldset", "markdowntext", "diagram", "processviewer", "box", "plugin", "pinstyle", "ganttchartitemstyle", "ganttchartrowicon", "initcontext"]);

module.exports = { clean, tree, parseHead, parseClient, refsOf, splitArgs, FIELD_KINDS, PLACEABLE };
