"use strict";
// IFS Marble model files: .projection, .fragment (its PROJECTION FRAGMENTS
// part) and .client (header only). A line scanner that tracks braces and
// string literals; enough to list what a projection publishes, not a full
// grammar.

function header(text) {
  const h = {};
  // The header follows a change history that can run to hundreds of lines,
  // so take the first code lines rather than the first N characters.
  const code = [];
  let pos = 0;
  while (pos < text.length && code.length < 80) {
    let nl = text.indexOf("\n", pos);
    if (nl < 0) nl = text.length;
    const line = text.slice(pos, nl);
    pos = nl + 1;
    const t = line.trim();
    if (t && !t.startsWith("--")) code.push(line);
  }
  const head = code.join("\n");
  let m;
  if ((m = /^\s*(projection|fragment|client)\s+([A-Za-z0-9_]+)\s*;/m.exec(head))) { h.kind = m[1]; h.name = m[2]; }
  if ((m = /^\s*component\s+([A-Za-z0-9_]+)\s*;/m.exec(head))) h.component = m[1];
  if ((m = /^\s*layer\s+([A-Za-z0-9_]+)\s*;/m.exec(head))) h.layer = m[1];
  if ((m = /^\s*description\s+"([^"]*)"\s*;/m.exec(head))) h.description = m[1];
  if ((m = /^\s*category\s+([^;]+);/m.exec(head))) h.category = m[1].trim();
  if (h.kind === "client" && (m = /^\s*projection\s+([A-Za-z0-9_]+)\s*;/m.exec(head))) h.projection = m[1];
  return h;
}

// Splits a line into code (strings blanked, comments removed) while carrying
// string and block-comment state across lines. Comments are --, // and
// /* … */; strings have backslash escapes. Returns { code, inString, inComment }.
function cleanLine(line, inString, inComment) {
  let out = "";
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inComment) {
      if (ch === "*" && line[i + 1] === "/") { inComment = false; i++; }
      continue;
    }
    if (inString) {
      if (ch === "\\") { out += "  "; i++; continue; }
      if (ch === '"') { inString = false; out += '"'; } else out += " ";
      continue;
    }
    if (ch === '"') { inString = true; out += '"'; continue; }
    if ((ch === "-" && line[i + 1] === "-") || (ch === "/" && line[i + 1] === "/")) break;
    if (ch === "/" && line[i + 1] === "*") { inComment = true; i++; continue; }
    out += ch;
  }
  return { code: out, inString, inComment: !!inComment };
}

const BLOCK_KINDS = ["entity", "query", "virtual", "structure", "summary", "singleton", "enumeration"];

function parseProjection(text, isFragment) {
  const lines = text.split(/\r?\n/);
  let start = 0;
  if (isFragment) {
    const i = lines.findIndex((l) => /^-+\s*PROJECTION FRAGMENTS\s*-+/.test(l));
    start = i < 0 ? lines.length : i + 1;
  }
  const res = { includes: [], entitysets: [], blocks: [], actions: [], functions: [] };
  let depth = 0;
  let inString = false, inComment = false;
  let pending = []; // annotations waiting for the next statement
  const stack = []; // { depth, target } for blocks and operations
  let opener = null; // a header whose "{" is on a later line
  const open = (code, entry) => {
    if (code.indexOf("{") >= 0) stack.push(entry);
    else if (code.indexOf(";") < 0) opener = entry;
  };
  for (let n = start; n < lines.length; n++) {
    const raw = lines[n];
    const r = cleanLine(raw, inString, inComment);
    inString = r.inString;
    inComment = r.inComment;
    const code = r.code.trim();
    if (opener && code && !code.startsWith("@")) {
      if (code.startsWith("{")) stack.push(opener);
      opener = null;
    }
    const top = stack.length ? stack[stack.length - 1] : null;
    if (code.startsWith("@")) {
      if (depth === 0 || (top && depth === top.depth + 1)) pending.push(code.replace(/\s+/g, " "));
    } else if (code) {
      const words = code.split(/[\s{;(]+/).filter(Boolean);
      let m;
      if (depth === 0) {
        if ((m = /^include\s+fragment\s+([A-Za-z0-9_]+)/.exec(code))) {
          res.includes.push({ name: m[1], ann: pending });
        } else if ((m = /^entityset\s+([A-Za-z0-9_]+)\s+for\s+([A-Za-z0-9_]+)/.exec(code))) {
          res.entitysets.push({ name: m[1], entity: m[2], ann: pending, line: n + 1 });
        } else if (BLOCK_KINDS.indexOf(words[0]) >= 0 && words[1]) {
          const b = { kind: words[0], name: words[1], ann: pending, line: n + 1, actions: [], functions: [], refs: [], attrs: 0, attrNames: [], refList: [] };
          const um = /\busing\s+([A-Za-z0-9_]+)/.exec(code); // entity CompanyReadOnly using Company
          if (um) b.using = um[1];
          res.blocks.push(b);
          open(code, { depth, target: b, type: "block" });
        } else if ((m = /^(action|function)\s+([A-Za-z0-9_]+)\s*([^{;]*)/.exec(code))) {
          const op = { kind: m[1], name: m[2], returns: m[3].trim(), params: [], notes: [], ann: pending, line: n + 1 };
          (m[1] === "action" ? res.actions : res.functions).push(op);
          open(code, { depth, target: op, type: "op" });
        }
        pending = [];
      } else if (top && depth === top.depth + 1) {
        if (top.type === "block") {
          if ((m = /^(action|function)\s+([A-Za-z0-9_]+)\s*([^{;]*)/.exec(code))) {
            const op = { kind: m[1], name: m[2], returns: m[3].trim(), params: [], notes: [], ann: pending, line: n + 1 };
            (m[1] === "action" ? top.target.actions : top.target.functions).push(op);
            open(code, { depth, target: op, type: "op" });
          } else if ((m = /^(reference|array)\s+([A-Za-z0-9_]+)\s*(\([^)]*\))?\s*to\s+([A-Za-z0-9_]+)/.exec(code))) {
            top.target.refs.push(m[1] + " " + m[2] + " -> " + m[4]);
            top.target.refList.push({ kind: m[1], name: m[2], target: m[4] });
          } else if ((m = /^(reference|array)\s+([A-Za-z0-9_]+)\s*(\([^)]*\))?\s*dynamic\b/.exec(code))) {
            top.target.refs.push(m[1] + " " + m[2] + " -> (dynamic)");
            top.target.refList.push({ kind: m[1], name: m[2], target: "" });
          } else if ((m = /^attribute\s+([A-Za-z0-9_]+)/.exec(code))) {
            top.target.attrs++;
            top.target.attrNames.push(m[1]);
          } else if ((m = /^computed\s+([A-Za-z0-9_]+)/.exec(code))) {
            top.target.attrNames.push(m[1]);
          }
        } else if (top.type === "op") {
          if ((m = /^parameter\s+([A-Za-z0-9_]+)\s+([^;{]+)/.exec(code))) {
            top.target.params.push(m[1] + " " + m[2].trim().replace(/\s+/g, " "));
          } else if ((m = /^(initialcheck|implementation|supportwarnings)\b\s*=?\s*([^;]*)/.exec(code))) {
            top.target.notes.push(m[1] + (m[2] ? " " + m[2].trim() : ""));
          }
        }
        pending = [];
      }
    }
    // Braces after the statement on this line.
    for (const ch of r.code) {
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        while (stack.length && stack[stack.length - 1].depth >= depth) stack.pop();
      }
    }
  }
  return res;
}

function opText(op) {
  let s = op.name + "(" + op.params.join(", ") + ")";
  if (op.returns) s += " -> " + op.returns;
  const extra = op.ann.filter((a) => !/^@Override$/.test(a));
  if (op.ann.indexOf("@Override") >= 0) s = "@Override " + s;
  if (extra.length) s += "  [" + extra.join(" ") + "]";
  if (op.notes.length) s += "  {" + op.notes.join("; ") + "}";
  return s;
}

module.exports = { header, parseProjection, opText };
