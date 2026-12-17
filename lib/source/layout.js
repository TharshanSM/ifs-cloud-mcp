"use strict";
// Report Designer layouts (.rdl): an outline instead of the file. A
// standard layout runs to 17,000 lines; what a change needs is the page,
// the static areas, the tables with their column widths and what each one
// loops over and prints, with line numbers to jump to - and the geometry
// that is wrong. These are IFS Report Designer <report-layout> files, not
// SSRS RDL.

const xml = require("./xml");

// "1.5cm" -> 1.5; mm, in, pt and px too; "-0cm" -> 0; anything else null.
function cm(v) {
  const m = /^\s*(-?[\d.]+)\s*(cm|mm|in|pt|px)?\s*$/i.exec(v || "");
  if (!m) return null;
  let n = parseFloat(m[1]);
  const u = (m[2] || "cm").toLowerCase();
  if (u === "mm") n /= 10; else if (u === "in") n *= 2.54; else if (u === "pt") n *= 2.54 / 72; else if (u === "px") n *= 2.54 / 96;
  return Math.max(0, n);
}
const num = (n) => (n == null ? "?" : String(Math.round(n * 100) / 100));

function props(node) {
  const p = xml.child(node, "properties");
  const o = {};
  if (p) for (const c of p.children) o[c.tag] = c.text.trim();
  return o;
}
const visible = (node) => { const c = xml.child(node, "conditions"); return c ? xml.text(c, "visible") : ""; };

// Element names a data expression prints: the last step of each path.
function leaves(expr) {
  const out = [];
  const re = /(?:\/?(?:\.\.\/)*tns:[A-Za-z0-9_]+)+/g;
  let m;
  while ((m = re.exec(expr || ""))) {
    const steps = m[0].split("/").filter((s) => s.startsWith("tns:"));
    if (steps.length) out.push(steps[steps.length - 1].slice(4));
  }
  return out;
}

function formatText(node) {
  const bits = [];
  const nf = xml.child(node, "number-format");
  if (nf) {
    const lo = xml.text(nf, "min-frac"), hi = xml.text(nf, "max-frac");
    bits.push("number " + (lo === hi ? lo : lo + "-" + hi) + " decimals" + (xml.text(nf, "group-size") ? ", grouped" : "") +
      (xml.text(nf, "neg-num-format") ? ", negative " + xml.text(nf, "neg-num-format") : ""));
  }
  if (xml.text(node, "currency")) bits.push("currency");
  const dt = xml.child(node, "datetime-format");
  if (dt) bits.push("date " + (xml.text(dt, "date-format") || "-") + (xml.text(dt, "time-format") && xml.text(dt, "time-format") !== "none" ? " time " + xml.text(dt, "time-format") : ""));
  return bits.join("; ");
}

function outline(text, opt) {
  opt = opt || {};
  const nl = [];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) nl.push(i);
  const lineOf = (node) => {
    let lo = 0, hi = nl.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (nl[mid] < node.pos) lo = mid + 1; else hi = mid; }
    return lo + 1;
  };
  const doc = xml.parse(text);
  if (doc.tag !== "report-layout") throw new Error("Not a Report Designer layout: the root element is <" + doc.tag + ">, not <report-layout>.");
  const P = props(doc);
  const W = cm(P.width), H = cm(P.height);
  const ml = cm(P["margin-left"]) || 0, mr = cm(P["margin-right"]) || 0;
  const usable = W != null ? W - ml - mr : null;
  const filter = opt.filter ? String(opt.filter).toLowerCase() : "";
  const lines = [], warn = [], hits = [];
  const tol = 0.011;

  const head = {
    id: P["report-id"] || "", title: P["report-title"] || "", schema: P.schema || "",
    page: num(W) + " x " + num(H) + " cm" + (P.combined ? " " + P.combined : ""),
    margins: ["margin-top", "margin-right", "margin-bottom", "margin-left"].map((k) => num(cm(P[k]) || 0)).join(" / "),
    usable,
  };

  // Something with data: check it against the filter.
  const consider = (where, node, extra) => {
    if (!filter) return;
    const data = xml.text(node, "data");
    const vis = visible(node);
    const src = node.tag === "external-graphic" ? (props(node).src || xml.text(node, "src")) : "";
    const hay = (data + "\n" + vis + "\n" + src).toLowerCase();
    if (hay.indexOf(filter) < 0) return;
    const f = formatText(node);
    hits.push(where + "  :" + lineOf(node) + (extra ? "  (" + extra + ")" : "") +
      (data ? "\n      data: " + data : "") + (src ? "\n      image: " + src : "") + (vis ? "\n      visible if: " + vis : "") + (f ? "\n      format: " + f : ""));
  };

  // Paths and conditions as the outline shows them: no tns:, the request
  // and report element prefix as "/", long conditions cut.
  const rootRe = head.id ? new RegExp("\\/tns:" + head.id + "_REQUEST\\/tns:" + head.id + "(?=\\/|\\b)", "g") : null;
  const short = (e, max) => {
    let s = String(e || "");
    if (rootRe) s = s.replace(rootRe, "…");
    s = s.replace(/tns:/g, "").replace(/\s+/g, " ").trim();
    return max && s.length > max ? s.slice(0, max) + " …" : s;
  };

  const tableLabel = (parent, i) => (parent ? parent + "." : "T") + (i + 1);

  let hidden = 0;
  function table(node, label, avail, indent, at) {
    const level = (label.match(/T[\d.]+$/) || ["T"])[0].split(".").length;
    const show = !filter && (!opt.depth || level <= opt.depth);
    if (!filter && !show) hidden++;
    const cols = xml.kids(node, "table-column").map((c) => cm(props(c).width) || 0);
    const sum = cols.reduce((s, x) => s + x, 0);
    const prints = [];
    const parts = [];
    const notes = [];
    let condRows = 0, keepRows = 0;
    const sub = [];
    for (const sec of ["table-header", "table-body", "table-footer"]) {
      for (const s of xml.kids(node, sec)) {
        const rows = xml.kids(s, "table-row");
        const over = xml.text(s, "data");
        const secName = sec.slice(6);
        parts.push(secName + (over ? " over " + short(over, 90) : "") + " " + rows.length + (rows.length === 1 ? " row" : " rows"));
        if (over) consider(label + " " + secName, s, "loops over");
        rows.forEach((row, ri) => {
          const rp = props(row);
          const rv = visible(row);
          if (rv) condRows++;
          const rowName = secName + " row " + (ri + 1);
          if (rv) consider(label + " " + rowName, row, "row condition");
          // A page break is listed row by row (where it sits matters); keeps are counted.
          if (rp["break-after"]) notes.push(rowName + " " + rp["break-after"] + (rp["keep-together"] ? " (keep-together)" : "") + " :" + lineOf(row));
          else if (rp["keep-together"] || rp["keep-with-next"] || rp["keep-with-previous"]) keepRows++;
          let ci = 0;
          xml.kids(row, "table-cell").forEach((cell, k) => {
            const span = Math.max(1, parseInt(props(cell)["number-columns-spanned"], 10) || 1);
            const width = cols.slice(ci, ci + span).reduce((s, x) => s + x, 0);
            ci += span;
            const where = label + " " + rowName + " cell " + (k + 1);
            // A cell prints its OWN <data>, not its text field's; a field whose data
            // differs is reported, since that difference misleads anyone editing it.
            const cellData = xml.text(cell, "data");
            for (const n of leaves(cellData)) prints.push(n);
            consider(where, cell, num(width) + "cm");
            for (const c of cell.children) {
              if (c.tag === "text-field") {
                const fd = xml.text(c, "data");
                if (!cellData) { for (const n of leaves(fd)) prints.push(n); consider(where + " field", c, num(width) + "cm"); }
                else if (fd && fd !== cellData) consider(where + " field", c, "its own data differs from the cell's, and the cell's is what prints");
              }
              else if (c.tag === "external-graphic") consider(where + " image", c, "");
              else if (c.tag === "table") sub.push([c, width, where]);
              else if (c.tag === "container") container(c, where, width, indent + 2, sub);
            }
          });
          if (cols.length && ci !== cols.length) warn.push(label + " " + rowName + ": cells span " + ci + " of " + cols.length + " columns  :" + lineOf(row));
        });
      }
    }
    const tv = visible(node);
    if (tv) consider(label, node, "table condition");
    if (avail != null && sum > avail + tol) warn.push(label + ": columns " + num(sum) + "cm, wider than the " + num(avail) + "cm it sits in  :" + lineOf(node));
    if (show) {
      const uniq = [...new Set(prints)];
      lines.push(" ".repeat(indent) + label + (at ? " (in " + at + ")" : "") + " · " + cols.length + " col" + (cols.length === 1 ? "" : "s") + " = " + num(sum) + "cm" +
        (avail != null ? " of " + num(avail) : "") + (tv ? " · visible if " + short(tv, 110) : "") +
        " · " + parts.join(", ") + (condRows ? " · " + condRows + " rows with conditions" : "") + (keepRows ? " · " + keepRows + " rows keep-with" : "") + "  :" + lineOf(node));
      if (opt.columns && cols.length > 1) lines.push(" ".repeat(indent + 2) + "widths: " + cols.map(num).join(" "));
      if (uniq.length) lines.push(" ".repeat(indent + 2) + "prints: " + uniq.slice(0, 18).join(", ") + (uniq.length > 18 ? " … +" + (uniq.length - 18) : ""));
      if (notes.length) lines.push(" ".repeat(indent + 2) + "breaks: " + notes.join("; "));
    }
    sub.forEach(([c, width, where], i) => table(c, tableLabel(label, i), width, indent + 2, where.slice(label.length + 1)));
  }

  function container(node, where, avail, indent, tables) {
    const p = props(node);
    const left = cm(p.left) || 0, width = cm(p.width);
    if (avail != null && width != null && left + width > avail + tol) warn.push(where + " container: left " + num(left) + " + width " + num(width) + " = " + num(left + width) + "cm, past the " + num(avail) + "cm available  :" + lineOf(node));
    const prints = [];
    let fields = 0;
    for (const c of node.children) {
      if (c.tag === "text-field") { fields++; prints.push(...leaves(xml.text(c, "data"))); consider(where + " container field", c, ""); }
      else if (c.tag === "external-graphic") consider(where + " container image", c, "");
      else if (c.tag === "table") tables.push([c, width, where + " container"]);
      else if (c.tag === "container") container(c, where + " container", width, indent + 2, tables);
    }
    if (!filter) {
      const uniq = [...new Set(prints)];
      lines.push(" ".repeat(indent) + "container at " + num(left) + "," + num(cm(p.top) || 0) + "cm, " + num(width) + " x " + num(cm(p.height)) + "cm · " + fields + " fields" +
        (uniq.length ? " · prints " + uniq.slice(0, 12).join(", ") + (uniq.length > 12 ? " … +" + (uniq.length - 12) : "") : "") + "  :" + lineOf(node));
    }
  }

  function area(node, name, avail) {
    const p = props(node);
    const counts = { "text-field": 0, container: 0, "external-graphic": 0, "line-horizontal": 0, table: 0 };
    for (const c of node.children) if (counts[c.tag] != null) counts[c.tag]++;
    const prints = [];
    if (!filter) {
      for (const c of node.children) if (c.tag === "text-field") prints.push(...leaves(xml.text(c, "data")));
      const uniq = [...new Set(prints)];
      lines.push(name + (p.id ? " " + p.id : "") + (p.height ? " · height " + num(cm(p.height)) + "cm" : "") + " · " +
        counts["text-field"] + " fields, " + counts.container + " containers, " + counts["external-graphic"] + " images, " + counts.table + " tables  :" + lineOf(node));
      if (uniq.length) lines.push("  prints: " + uniq.slice(0, 18).join(", ") + (uniq.length > 18 ? " … +" + (uniq.length - 18) : ""));
    }
    const tables = [];
    for (const c of node.children) {
      const where = (p.id || name);
      if (c.tag === "text-field") {
        const fp = props(c);
        const l = cm(fp.left) || 0, w = cm(fp.width);
        if (avail != null && w != null && l + w > avail + tol) warn.push(where + " field at " + num(l) + "cm, width " + num(w) + ": ends at " + num(l + w) + "cm, past the " + num(avail) + "cm usable width  :" + lineOf(c));
        consider(where + " field", c, "");
      } else if (c.tag === "external-graphic") consider(where + " image", c, "");
      else if (c.tag === "container") container(c, where, avail, 2, tables);
      else if (c.tag === "table") tables.push([c, avail, where]);
    }
    tables.forEach(([c, width, where], i) => table(c, (p.id ? p.id + " " : "") + "T" + (i + 1), width, 2, where === (p.id || name) ? "" : where));
  }

  const pages = [];
  for (const c of doc.children) {
    if (c.tag === "static-area") area(c, "static-area", usable);
    else if (c.tag === "page-body") area(c, "page-body", usable);
    else if (c.tag === "page") {
      const refs = xml.kids(c, "reference").map((r) => props(r).id).filter(Boolean);
      pages.push((props(c)["page-type"] || "page") + " = " + refs.join(", "));
    }
  }
  return { head, lines, warn, hits, pages, hidden };
}

module.exports = { outline, cm, leaves };
