"use strict";
// A small XML reader for IFS model files (.entity, .enumeration, .utility).
// They are plain element trees: no namespaces we need, no mixed content we
// care about. Each node is { tag, children, text }.

const ENTITIES = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

function decode(s) {
  if (s.indexOf("&") < 0) return s;
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e] != null ? ENTITIES[e] : m;
  });
}

function parse(src) {
  const root = { tag: "#root", children: [], text: "" };
  const stack = [root];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const lt = src.indexOf("<", i);
    if (lt < 0) break;
    if (lt > i) stack[stack.length - 1].text += decode(src.slice(i, lt));
    if (src.startsWith("<!--", lt)) {
      const e = src.indexOf("-->", lt + 4);
      i = e < 0 ? n : e + 3;
      continue;
    }
    if (src.startsWith("<![CDATA[", lt)) {
      const e = src.indexOf("]]>", lt + 9);
      stack[stack.length - 1].text += src.slice(lt + 9, e < 0 ? n : e);
      i = e < 0 ? n : e + 3;
      continue;
    }
    if (src[lt + 1] === "?" || src[lt + 1] === "!") {
      const e = src.indexOf(">", lt);
      i = e < 0 ? n : e + 1;
      continue;
    }
    const gt = src.indexOf(">", lt);
    if (gt < 0) break;
    const raw = src.slice(lt + 1, gt);
    i = gt + 1;
    if (raw[0] === "/") {
      const tag = raw.slice(1).trim();
      // Pop to the matching element; tolerate a stray close tag.
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].tag === tag) { stack.length = k; break; }
      }
      continue;
    }
    const self = raw.endsWith("/");
    const body = self ? raw.slice(0, -1) : raw;
    const sp = body.search(/\s/);
    const tag = sp < 0 ? body : body.slice(0, sp);
    const node = { tag, children: [], text: "", pos: lt }; // pos: offset of "<", for line numbers
    stack[stack.length - 1].children.push(node);
    if (!self) stack.push(node);
  }
  return root.children[0] || root;
}

function child(node, tag) {
  if (!node) return null;
  for (const c of node.children) if (c.tag === tag) return c;
  return null;
}

function kids(node, tag) {
  return node ? node.children.filter((c) => c.tag === tag) : [];
}

// Text of a direct child, trimmed; "" when absent.
function text(node, tag) {
  const c = child(node, tag);
  return c ? c.text.trim() : "";
}

// IFS nests the properties twice: <CODE_GENERATION_PROPERTIES><CODE_GENERATION_PROPERTIES>…
function codeGen(node) {
  const outer = child(node, "CODE_GENERATION_PROPERTIES");
  const inner = child(outer, "CODE_GENERATION_PROPERTIES") || outer;
  const out = {};
  if (inner) for (const c of inner.children) out[c.tag] = c.text.trim();
  return out;
}

module.exports = { parse, child, kids, text, codeGen, decode };
