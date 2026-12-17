"use strict";
// Methods in IFS .plsql / .plsvc source. Every top-level method starts in
// column 0 with PROCEDURE or FUNCTION (nested ones are indented), so a line
// scan finds them without parsing PL/SQL.

const HEAD = /^(PROCEDURE|FUNCTION)\s+([A-Za-z][A-Za-z0-9_$#]*)/i;

function visibility(name) {
  if (/___$/.test(name)) return "implementation";
  if (/__$/.test(name)) return "private";
  return "public";
}

function stripComment(line) {
  // A "--" inside a string literal is rare in a signature; accept the risk.
  const i = line.indexOf("--");
  return i < 0 ? line : line.slice(0, i);
}

// Reads the signature that starts at lines[i]. Returns the signature lines,
// the index of its last line, and whether it was only a declaration (ended
// with ";" before any IS/AS).
function readSignature(lines, i) {
  const sig = [];
  for (let k = i; k < lines.length && k < i + 120; k++) {
    const raw = lines[k];
    const code = stripComment(raw).trimEnd();
    if (k > i && /^\s*(IS|AS)\b/i.test(code)) return { sig, end: k, decl: false };
    sig.push(raw.replace(/\s+$/, ""));
    if (/;\s*$/.test(code)) return { sig, end: k, decl: true };
    if (/\)\s*(RETURN\s+[\w.%$#]+\s*)?(IS|AS)\s*$/i.test(code) ||
        /^\s*(PROCEDURE|FUNCTION)\s+\S+\s+(RETURN\s+[\w.%$#]+\s+)?(IS|AS)\s*$/i.test(code) ||
        /\bRETURN\s+[\w.%$#]+\s+(IS|AS)\s*$/i.test(code)) {
      // "... ) IS" on the same line: drop the trailing IS from the signature.
      sig[sig.length - 1] = sig[sig.length - 1].replace(/\s+(IS|AS)\s*$/i, "");
      return { sig, end: k, decl: false };
    }
  }
  return { sig, end: i, decl: false };
}

// All top-level method bodies: [{ name, type: "P"|"F", line (1-based) }].
function scanMethods(text) {
  const lines = text.split(/\r?\n/);
  const out = [];
  let inBlock = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (inBlock) { if (l.indexOf("*/") >= 0) inBlock = false; continue; }
    if (/^\s*\/\*/.test(l) && l.indexOf("*/") < 0) { inBlock = true; continue; }
    const m = HEAD.exec(l);
    if (!m) continue;
    const { end, decl } = readSignature(lines, i);
    if (decl) { i = end; continue; }
    out.push({ name: m[2], type: m[1][0].toUpperCase(), line: i + 1 });
    i = end;
  }
  return out;
}

// The method at `line` (1-based): annotations and comment above it, its
// signature, and optionally its body up to the matching END <name>;.
function readMethod(text, line, withBody, maxBody) {
  const lines = text.split(/\r?\n/);
  const i = line - 1;
  const head = HEAD.exec(lines[i] || "");
  if (!head) return null;
  const name = head[2];
  const { sig, end } = readSignature(lines, i);
  const annotations = [];
  const comment = [];
  for (let k = i - 1; k >= 0 && k >= i - 30; k--) {
    const t = lines[k].trim();
    if (t.startsWith("@")) { annotations.unshift(t); continue; }
    if (t.startsWith("--")) {
      const c = t.replace(/^--\s?/, "");
      if (/^-{5,}/.test(c) || /^-+\s*[A-Z ]+-+$/.test(c)) break; // section rule
      comment.unshift(c);
      continue;
    }
    break;
  }
  const res = { name, type: head[1].toUpperCase(), signature: sig, annotations, comment, endSig: end + 1 };
  if (withBody) {
    const endRe = new RegExp("^END\\s+" + name.replace(/[$#]/g, "\\$&") + "\\s*;", "i");
    const body = [];
    let k = end;
    for (; k < lines.length; k++) {
      body.push(lines[k].replace(/\s+$/, ""));
      if (endRe.test(lines[k])) break;
      if (k > end && HEAD.test(lines[k])) { body.pop(); break; } // next method; END not found
    }
    res.bodyStart = end + 1;
    res.truncated = body.length > maxBody;
    res.body = res.truncated ? body.slice(0, maxBody) : body;
    res.bodyLines = body.length;
  }
  return res;
}

module.exports = { scanMethods, readMethod, visibility };
