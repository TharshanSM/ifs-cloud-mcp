"use strict";
// The lookups. Each returns plain text, kept short: the point of this server
// is that an answer costs a few hundred tokens instead of a source file.

const path = require("path");
const xml = require("./xml");
const names = require("./names");
const plsql = require("./plsql");
const marble = require("./marble");

const MAX_OUT = 14000;

function cap(s) {
  if (s.length <= MAX_OUT) return s;
  const cut = s.lastIndexOf("\n", MAX_OUT);
  return s.slice(0, cut > 0 ? cut : MAX_OUT) + "\n… cut at " + MAX_OUT + " characters - narrow it with filter.";
}

function pad(s, n) { s = String(s); return s.length >= n ? s + " " : s + " ".repeat(n - s.length); }

function oneLine(sig) {
  return sig.map((l) => l.trim()).join(" ").replace(/\s+/g, " ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")");
}

function visText(v) {
  return v === "public" ? "public" : v === "private" ? "private (__: framework use, callable)" : "implementation (___: only inside its own package)";
}

function suggest(store, query, kinds) {
  const hits = searchHits(store, query, kinds, 8);
  const lines = [];
  for (const [kind, list] of hits) if (list.length) lines.push("  " + kind + ": " + list.join(", "));
  return lines.length ? "Did you mean:\n" + lines.join("\n") : "Nothing similar either - try ifs_search with part of the name.";
}

// ---------------------------------------------------------------- search

function searchHits(store, query, kinds, limit) {
  const q = names.key(query);
  const idx = store.idx;
  const out = [];
  const rank = (k) => (k === q ? 0 : k.startsWith(q) ? 1 : 2);
  const pick = (keys, label) => keys.filter((k) => k.indexOf(q) >= 0)
    .sort((a, b) => rank(a) - rank(b) || a.length - b.length || (a < b ? -1 : 1))
    .slice(0, limit).map(label);
  for (const kind of kinds) {
    let list = [];
    if (kind === "entity") list = pick(Object.keys(idx.entities), (k) => { const r = store.recs("entities", k)[0]; return r.n + " (" + r.c + (r.l === "Cust" ? ", Cust" : "") + ")"; });
    else if (kind === "enumeration") list = pick(Object.keys(idx.enums), (k) => idx.enums[k][0].n);
    else if (kind === "utility") list = pick(Object.keys(idx.utils), (k) => { const r = idx.utils[k][0]; return (r.p || r.n) + " (" + r.c + ")"; });
    else if (kind === "package") list = pick(Object.keys(idx.packages), (k) => idx.packages[k].n);
    else if (kind === "projection") list = pick(Object.keys(idx.projections), (k) => idx.projections[k][0].n);
    else if (kind === "fragment") list = pick(Object.keys(idx.fragments), (k) => idx.fragments[k][0].n);
    else if (kind === "client") list = pick(Object.keys(idx.clients), (k) => { const r = idx.clients[k][0]; return r.n + (r.p ? " -> " + r.p : ""); });
    else if (kind === "view") list = pick(Object.keys(idx.views).concat(Object.keys(store.baseViews)), (k) => idx.views[k] ? idx.views[k][0].n.toUpperCase() : (store.luBase(store.recs("entities", store.baseViews[k])[0].n) + " (base view)"));
    else if (kind === "table") list = pick(Object.keys(store.tables), (k) => { const e = store.recs("entities", store.tables[k])[0]; return (e.t || store.luBase(e.n) + "_TAB") + " -> " + e.n; });
    else if (kind === "report") {
      // Reports match on their id, title and model name.
      for (const [rk, r] of Object.entries(idx.reports || {})) {
        const title = (r.rdfs[0] && r.rdfs[0].t) || "";
        const hay = [rk, names.key(title)].concat(r.models.map((m) => names.key(m.n))).join(" ");
        if (hay.indexOf(q) >= 0) list.push(r.id + (title ? " \"" + title + "\"" : "") + (r.models.some((m) => m.l === "Cust") || (r.rdfs.length && r.rdfs.every((x) => x.l === "Cust")) ? " [Cust]" : ""));
        if (list.length >= limit) break;
      }
    }
    else if (kind === "method") {
      // Method keys keep their underscores (X and X__ differ); match ignoring them.
      const keys = Object.keys(store.methods).filter((k) => names.key(k).indexOf(q) >= 0)
        .sort((a, b) => rank(names.key(a)) - rank(names.key(b)) || a.length - b.length);
      for (const k of keys) {
        for (const [pk, si, mi] of store.methods[k]) {
          const p = idx.packages[pk];
          const label = p.n + "." + p.src[si].m[mi][0] + (p.src[si].l === "Cust" ? " [Cust]" : "");
          if (list.indexOf(label) < 0) list.push(label);
          if (list.length >= limit) break;
        }
        if (list.length >= limit) break;
      }
    }
    out.push([kind, [...new Set(list)]]);
  }
  return out;
}

const ALL_KINDS = ["entity", "table", "view", "package", "utility", "enumeration", "projection", "fragment", "client", "report", "method"];

function search(store, a) {
  const q = names.key(a.query);
  if (q.length < 2) return "Give at least 2 characters.";
  const kinds = a.kind && a.kind !== "any" ? [a.kind] : ALL_KINDS;
  const limit = Math.min(Math.max(+a.limit || (kinds.length === 1 ? 40 : 10), 1), 200);
  const hits = searchHits(store, a.query, kinds, limit);
  const lines = [];
  for (const [kind, list] of hits) if (list.length) lines.push(kind + " (" + list.length + (list.length >= limit ? "+" : "") + "): " + list.join(" · "));
  return lines.length ? cap(lines.join("\n")) : "No name contains \"" + a.query + "\" in " + store.release + ".";
}

// ---------------------------------------------------------------- entity

function entityDocs(store, k) {
  return store.recs("entities", k).map((r) => ({ r, doc: xml.parse(store.read(r.f)) }));
}

function attrsOf(docs) {
  const attrs = [];
  for (const { r, doc } of docs) {
    for (const a of xml.kids(xml.child(doc, "ATTRIBUTES"), "ATTRIBUTE")) {
      const cg = xml.codeGen(a);
      const t = (tag) => xml.text(a, tag);
      const name = t("NAME");
      attrs.push({
        name, layer: r.l,
        column: cg.DB_COLUMN_NAME || names.upperSnake(name),
        type: t("DATATYPE"), length: t("LENGTH"), format: t("FORMAT"),
        enumeration: t("ENUMERATION_NAME"), lookup: t("LOOKUP_NAME"),
        boolTrue: t("BOOLEAN_TRUE_VALUE"), boolFalse: t("BOOLEAN_FALSE_VALUE"),
        key: t("IS_PRIMARY_KEY") === "1", parentKey: t("IS_PARENT_KEY") === "1",
        mandatory: t("IS_MANDATORY") === "1", update: t("IS_UPDATE_ALLOWED") === "1",
        updateIfNull: t("IS_UPDATE_ALLOWED_IF_NULL") === "1", pub: t("IS_PUBLIC") === "1",
        derived: t("IS_DERIVED") === "1", server: t("IS_SERVER_GENERATED") === "1",
        label: cg.LABEL_TEXT || "",
      });
    }
  }
  return attrs;
}

function typeText(a) {
  let s = a.type ? a.type[0] + a.type.slice(1).toLowerCase() : "?";
  if (a.length) s += "(" + a.length + ")";
  if (a.enumeration) s = "Enum(" + a.enumeration + ")";
  if (a.lookup) s += "(" + a.lookup + ")";
  if (a.type === "BOOLEAN" && (a.boolTrue || a.boolFalse)) s += "(" + (a.boolTrue || "TRUE") + "/" + (a.boolFalse || "FALSE") + ")";
  if (a.format) s += " " + a.format;
  return s;
}

function flags(a) {
  const f = [];
  if (a.key) f.push("K");
  if (a.parentKey) f.push("PK");
  if (a.mandatory) f.push("M");
  if (a.update) f.push("U"); else if (a.updateIfNull) f.push("u");
  if (a.pub) f.push("P");
  if (a.derived) f.push("D");
  if (a.server) f.push("S");
  return f.join(" ") || "-";
}

function entity(store, a) {
  const k = store.entity(a.name);
  if (!k) return "No entity, table, view or package named \"" + a.name + "\" in " + store.release + ".\n" + suggest(store, a.name, ["entity", "table", "view"]);
  const docs = entityDocs(store, k);
  const core = (docs.find((d) => d.r.l !== "Cust") || docs[0]);
  const e = core.r;
  const cg = xml.codeGen(core.doc);
  const pk = store.pkg(e.n);
  const out = [];
  out.push("Entity " + e.n + " - component " + e.c + ", layer " + e.l + (docs.length > 1 ? " + Cust overlay" : ""));
  out.push("  source: " + docs.map((d) => store.where(d.r.f)).join(" + "));
  out.push("  package " + (pk ? store.idx.packages[pk].n : names.luSnake(e.n) + "_API") +
    " · table " + (cg.DB_TABLE_NAME || store.luBase(e.n) + "_TAB") +
    " · base view " + (cg.DB_VIEW_NAME || store.luBase(e.n)));
  const based = xml.text(core.doc, "BASED_ON");
  if (based) out.push("  based on: " + based);

  const attrs = attrsOf(docs);
  const assocs = [];
  for (const d of docs) for (const s of xml.kids(xml.child(d.doc, "ASSOCIATIONS"), "ASSOCIATION")) {
    assocs.push({
      name: xml.text(s, "NAME"), to: xml.text(s, "TO_ENTITY"), parent: xml.text(s, "IS_PARENT") === "1",
      attrs: xml.kids(xml.child(s, "ATTRIBUTES"), "ASSOCIATION_ATTRIBUTE").map((x) => xml.text(x, "NAME")),
      layer: d.r.l,
    });
  }
  const byName = new Map(attrs.map((x) => [x.name.toLowerCase(), x]));
  const otherRefs = [];
  for (const s of assocs) {
    if (s.parent) { otherRefs.push("parent " + s.to + "(" + s.attrs.join(", ") + ")"); continue; }
    const owner = /Ref$/.test(s.name) && byName.get(s.name.slice(0, -3).toLowerCase());
    if (owner && !owner.ref) owner.ref = s.to + (s.attrs.length > 1 ? "(" + s.attrs.join(", ") + ")" : "");
    else otherRefs.push(s.name + " -> " + s.to + "(" + s.attrs.join(", ") + ")");
  }
  const keys = attrs.filter((x) => x.key);
  out.push("  keys: " + (keys.map((x) => x.name + " (" + x.column + ")").join(", ") || "none in model"));

  const f = a.filter ? String(a.filter).toLowerCase() : "";
  const shown = f ? attrs.filter((x) => x.name.toLowerCase().indexOf(f) >= 0 || x.column.toLowerCase().indexOf(f) >= 0 || (x.ref || "").toLowerCase().indexOf(f) >= 0) : attrs;
  out.push("attributes (" + (f ? shown.length + " of " + attrs.length + " matching \"" + a.filter + "\"" : attrs.length) +
    "; K key, PK parent key, M mandatory, U updatable, u updatable while empty, P public, D derived (view only), S server-generated):");
  const w = Math.min(32, Math.max(10, ...shown.map((x) => x.column.length + 1)));
  const wn = Math.min(30, Math.max(8, ...shown.map((x) => x.name.length + 1)));
  for (const x of shown) {
    out.push("  " + (x.layer === "Cust" ? "[Cust] " : "") + pad(x.column, w) + pad(x.name, wn) + pad(typeText(x), 22) + pad(flags(x), 9) + (x.ref ? "-> " + x.ref : ""));
  }
  if (!f && otherRefs.length) out.push("other references: " + otherRefs.join("; "));
  const hasStates = xml.kids(xml.child(core.doc, "STATES"), "STATE").length > 0;
  out.push("framework columns (not in the model): table ROWVERSION, ROWKEY" + (hasStates ? ", ROWSTATE" : "") +
    "; view OBJID, OBJVERSION, OBJKEY" + (hasStates ? ", OBJSTATE, OBJEVENTS, STATE" : ""));
  if (shown.some((x) => x.enumeration)) out.push("Enumeration attributes: the table stores the DB value; the view has <COLUMN> (client value) and <COLUMN>_DB.");

  if (!f) {
    const states = xml.kids(xml.child(core.doc, "STATES"), "STATE");
    if (states.length) {
      out.push("states (table ROWSTATE / view OBJSTATE hold the state name; OBJSTATE is the DB value):");
      for (const s of states) {
        const tr = xml.kids(xml.child(s, "TRANSITIONS"), "TRANSITION").map((t) => {
          const ev = xml.text(t, "EVENT"), cond = xml.text(t, "CONDITION"), act = xml.text(t, "DO_ACTION"), to = xml.text(t, "TO_STATE");
          let txt = ev || "(auto)";
          if (cond) txt += " [if " + cond + "]";
          if (to) txt += " -> " + to;
          if (act) txt += " (does " + act + ")";
          return txt;
        });
        out.push("  " + xml.text(s, "NAME") + ": " + (tr.join("; ") || "final"));
      }
    }
    const vs = (store.viewsByLu()[names.key(e.n)] || []).map((v) => v.n.toUpperCase());
    if (vs.length) out.push("other views (" + vs.length + "): " + vs.join(", "));
    out.push("Custom fields made in Aurena (CF$_...) are configuration, not source, and are not listed.");
  }
  return cap(out.join("\n"));
}

// ---------------------------------------------------------------- enumeration

function enumeration(store, a) {
  let k = names.key(a.name);
  if (!store.idx.enums[k]) {
    return "No enumeration named \"" + a.name + "\".\n" + suggest(store, a.name, ["enumeration"]);
  }
  const out = [];
  for (const r of store.recs("enums", k)) {
    const doc = xml.parse(store.read(r.f));
    out.push("Enumeration " + r.n + " - " + r.c + ", " + r.l + "  (" + store.where(r.f) + ")");
    const vals = xml.kids(xml.child(doc, "VALUES"), "VALUE");
    for (const v of vals) {
      const cg = xml.codeGen(v);
      out.push("  " + pad(xml.text(v, "NAME"), 28) + "db " + pad(cg.DB_VALUE != null && cg.DB_VALUE !== "" ? "'" + cg.DB_VALUE + "'" : "(not in model)", 22) +
        (cg.CLIENT_VALUE ? "client \"" + cg.CLIENT_VALUE + "\"" : ""));
    }
    if (!vals.length) out.push("  (no values in this file)");
  }
  out.push("Code compares the DB value (<COLUMN>_DB, or a _Db parameter); the client value is the translated text.");
  return cap(out.join("\n"));
}

// ---------------------------------------------------------------- methods

function splitName(s) {
  s = String(s || "").trim().replace(/\(.*$/s, "");
  const dot = s.lastIndexOf(".");
  return dot > 0 ? [s.slice(0, dot), s.slice(dot + 1)] : [null, s];
}

const TYPE_SQL = { TEXT: "VARCHAR2", NUMBER: "NUMBER", INTEGER: "NUMBER", DATE: "DATE", TIMESTAMP: "DATE", ENUMERATION: "VARCHAR2", BOOLEAN: "VARCHAR2", LOOKUP: "VARCHAR2" };
const GENERATED = {
  new__: "PROCEDURE New__ (info_ OUT VARCHAR2, objid_ OUT VARCHAR2, objversion_ OUT VARCHAR2, attr_ IN OUT VARCHAR2, action_ IN VARCHAR2)",
  modify__: "PROCEDURE Modify__ (info_ OUT VARCHAR2, objid_ IN VARCHAR2, objversion_ IN OUT VARCHAR2, attr_ IN OUT VARCHAR2, action_ IN VARCHAR2)",
  remove__: "PROCEDURE Remove__ (info_ OUT VARCHAR2, objid_ IN VARCHAR2, objversion_ IN VARCHAR2, action_ IN VARCHAR2)",
};

function generatedMethod(store, p, method) {
  const ek = names.key(p.lu);
  if (!store.idx.entities[ek]) return null;
  const mk = String(method).toLowerCase();
  const attrs = attrsOf(entityDocs(store, ek));
  const keys = attrs.filter((x) => x.key);
  const keyParams = keys.map((x) => names.paramName(x.name) + " IN " + (TYPE_SQL[x.type] || "VARCHAR2")).join(", ");
  const note = "Not in the source: the code generator makes it from the entity " + p.lu +
    ". The signature follows IFS's convention for generated methods, not a file - check ALL_ARGUMENTS in the database if it matters.";
  if (GENERATED[mk]) return p.n + "." + method + "\n  " + GENERATED[mk] + "\n" + note + "\n  action_ 'DO' saves; 'CHECK' only validates. Build attr_ with Client_SYS.Add_To_Attr.";
  const simple = {
    get: "FUNCTION Get (" + keyParams + ") RETURN Public_Rec",
    get_objstate: "FUNCTION Get_Objstate (" + keyParams + ") RETURN VARCHAR2  -- the DB state",
    exists: "FUNCTION Exists (" + keyParams + ") RETURN BOOLEAN",
    exist: "PROCEDURE Exist (" + keyParams + ")  -- raises an error when the row is missing",
  };
  if (simple[mk]) return p.n + "." + method + "\n  " + simple[mk] + "\n" + note;
  const m = /^get_(.+)$/.exec(mk);
  if (m) {
    let at = attrs.find((x) => names.key(x.name) === names.key(m[1]));
    let db = false;
    if (!at && /_db$/.test(m[1])) {
      at = attrs.find((x) => names.key(x.name) === names.key(m[1].slice(0, -3)) && x.enumeration);
      db = !!at;
    }
    if (at) {
      const ret = at.enumeration ? "VARCHAR2" + (db ? "  -- DB value" : "  -- client value; Get_" + names.snake(at.name) + "_Db gives the DB value") : (TYPE_SQL[at.type] || "VARCHAR2");
      return p.n + "." + method + "\n  FUNCTION Get_" + names.snake(at.name) + (db ? "_Db" : "") + " (" + keyParams + ") RETURN " + ret +
        "\n" + note + "\n  Attribute " + at.name + " (" + at.column + ") is " + (at.pub ? "public" : "not public - a generated getter may not exist; use Get(...).") ;
    }
  }
  return null;
}

function method(store, a) {
  const [pkgName, mname] = splitName(a.name);
  if (!mname) return "Give a method, e.g. Customer_Order_API.Set_Released.";
  const mk = mname.toLowerCase();
  const body = !!a.body;
  if (!pkgName) {
    const hits = store.methods[mk] || [];
    if (!hits.length) return "No method named " + mname + " in any package.\n" + suggest(store, mname, ["method"]);
    if (hits.length > 4) {
      const list = hits.slice(0, 60).map(([pk, si, mi]) => { const p = store.idx.packages[pk], s = p.src[si]; return "  " + p.n + "." + s.m[mi][0] + "  " + store.where(s.f, s.m[mi][1]); });
      return cap(hits.length + " packages have " + mname + " - name the package for the signature:\n" + list.join("\n"));
    }
    return cap(hits.map(([pk]) => method(store, { name: store.idx.packages[pk].n + "." + mname, body })).filter((v, i, arr) => arr.indexOf(v) === i).join("\n\n"));
  }
  const pk = store.pkg(pkgName);
  if (!pk) return "No package " + pkgName + ".\n" + suggest(store, pkgName, ["package"]);
  const p = store.idx.packages[pk];
  const out = [];
  const texts = new Map();
  let found = 0;
  let lastComment = "";
  p.src.forEach((s) => {
    for (const e of s.m) {
      if (e[0].toLowerCase() !== mk) continue;
      found++;
      if (!texts.has(s.f)) texts.set(s.f, store.code(s.f));
      const r = plsql.readMethod(texts.get(s.f), e[1], body, 400);
      if (!r) continue;
      out.push("[" + s.l + "] " + p.n + "." + r.name + " - " + visText(plsql.visibility(r.name)) + "  (" + store.where(s.f, e[1]) + ")");
      const comment = r.comment.slice(0, 10).join("\n");
      if (comment && comment !== lastComment) out.push(r.comment.slice(0, 10).map((c) => "  -- " + c).join("\n"));
      else if (comment) out.push("  -- (same comment as above)");
      lastComment = comment;
      if (r.annotations.length) out.push("  " + r.annotations.join("\n  "));
      out.push(r.signature.join("\n"));
      if (body) {
        out.push(r.body.join("\n") + (r.truncated ? "\n… body cut at 400 of " + r.bodyLines + " lines" : ""));
      }
      out.push("");
    }
  });
  if (!found) {
    const g = p.k === "entity" ? generatedMethod(store, p, mname) : null;
    if (g) return g;
    const near = [];
    for (const s of p.src) for (const e of s.m) if (names.key(e[0]).indexOf(names.key(mname).slice(0, Math.max(4, names.key(mname).length - 4))) >= 0) near.push(e[0]);
    return "No " + mname + " in " + p.n + " (" + p.src.map((s) => store.where(s.f)).join(", ") + ")." +
      (near.length ? "\nSimilar: " + [...new Set(near)].slice(0, 15).join(", ") : "") +
      (p.k === "entity" ? "\nGenerated methods (New__, Modify__, Remove__, Get, Get_<Attribute>, Exists, Get_Objstate) are not in the source; ask for one by name." : "");
  }
  return cap(out.join("\n").trim());
}

function pkgTool(store, a) {
  const pk = store.pkg(a.name);
  if (!pk) return "No package for \"" + a.name + "\".\n" + suggest(store, a.name, ["package", "entity", "utility"]);
  const p = store.idx.packages[pk];
  const inc = a.include || "public";
  const fRaw = a.filter ? String(a.filter).toLowerCase() : "";
  const f = fRaw.indexOf("_") >= 0 ? fRaw : names.key(fRaw); // an underscore in the filter counts
  const out = [p.n + " - " + ({ entity: "entity API", utility: "utility", svc: "projection implementation", "fragment-svc": "fragment implementation (part of every projection that includes it)", report: "report package (RDF; ifs_report has the rest)", other: "package" }[p.k] || p.k) + " of " + p.lu];
  for (const s of p.src) {
    const text = store.code(s.f);
    const counts = { public: 0, private: 0, implementation: 0 };
    for (const e of s.m) counts[plsql.visibility(e[0])]++;
    out.push("[" + s.l + "] " + store.where(s.f) + " - " + counts.public + " public, " + counts.private + " private, " + counts.implementation + " implementation");
    let shown = 0;
    for (const e of s.m) {
      const v = plsql.visibility(e[0]);
      if (inc === "public" && v !== "public") continue;
      if (inc === "private" && v === "implementation") continue;
      if (f && (fRaw.indexOf("_") >= 0 ? e[0].toLowerCase() : names.key(e[0])).indexOf(f) < 0) continue;
      const r = plsql.readMethod(text, e[1], false, 0);
      if (!r) continue;
      const ann = r.annotations.filter((x) => /^@(Override|Overtake|Final)/.test(x));
      out.push("  " + (ann.length ? ann.join(" ") + " " : "") + oneLine(r.signature) + "  :" + e[1]);
      shown++;
    }
    if (!shown) out.push("  (none " + (f ? "matching \"" + a.filter + "\"" : "of this kind") + ")");
  }
  if (p.k === "entity") out.push("Plus the generated API (New__, Modify__, Remove__, Get, Get_<Attribute>, Exists, Get_Objstate) - not in the source; ask ifs_method for one.");
  return cap(out.join("\n"));
}

// ---------------------------------------------------------------- projections

function projection(store, a) {
  const k = names.key(a.name);
  const map = store.idx.projections[k] ? "projections" : store.idx.fragments[k] ? "fragments" : null;
  if (!map && store.idx.clients[k]) {
    const c = store.idx.clients[k][0];
    if (c.p && store.idx.projections[names.key(c.p)]) {
      return "client " + c.n + " uses projection " + c.p + "\n" + projection(store, { name: c.p, filter: a.filter });
    }
  }
  if (!map) return "No projection or fragment named \"" + a.name + "\".\n" + suggest(store, a.name, ["projection", "fragment", "client"]);
  const recs = store.recs(map, k);
  const isFrag = map === "fragments";
  const filter = a.filter ? String(a.filter).toLowerCase() : "";
  const out = [];
  const parsed = recs.map((r) => {
    const text = store.read(r.f);
    return { r, h: marble.header(text), p: marble.parseProjection(text, isFrag) };
  });
  const first = parsed[0];
  out.push((isFrag ? "Fragment " : "Projection ") + first.r.n + " - " + first.r.c + ", " + first.r.l +
    (first.h.category ? ", category " + first.h.category : "") + (parsed.length > 1 ? " + Cust overlay" : ""));
  if (first.h.description) out.push("  \"" + first.h.description + "\"");
  out.push("  source: " + parsed.map((x) => store.where(x.r.f)).join(" + "));
  const svc = store.idx.packages[names.key(names.luSnake(first.r.n) + "_SVC")];
  if (svc) out.push("  implementation: " + svc.n + " (" + svc.src.map((s) => s.l + " " + s.m.length + " methods").join(", ") + ")");
  if (!isFrag) {
    const clients = store.clientsByProjection()[k] || [];
    if (clients.length) out.push("  clients: " + clients.join(", "));
  }

  if (filter) {
    // Search this file, its overlay and every fragment it includes.
    const seen = new Set();
    const queue = parsed.map((x) => ({ from: x.r.l === "Cust" ? "Cust overlay" : "", p: x.p }));
    let files = 0;
    const hits = [];
    while (queue.length && files < 400) {
      const { from, p } = queue.shift();
      files++;
      const tag = from ? "  (" + from + ")" : "";
      for (const s of p.entitysets) if (s.name.toLowerCase().indexOf(filter) >= 0 || s.entity.toLowerCase().indexOf(filter) >= 0) hits.push("entityset " + s.name + " -> " + s.entity + tag);
      for (const b of p.blocks) {
        if (b.name.toLowerCase().indexOf(filter) >= 0) hits.push((b.ann.indexOf("@Override") >= 0 ? "@Override " : "") + b.kind + " " + b.name + tag);
        for (const op of b.actions.concat(b.functions)) if (op.name.toLowerCase().indexOf(filter) >= 0) hits.push(op.kind + " " + b.name + "." + marble.opText(op) + "  (bound to " + b.kind + " " + b.name + ")" + tag);
      }
      for (const op of p.actions.concat(p.functions)) if (op.name.toLowerCase().indexOf(filter) >= 0) hits.push(op.kind + " " + marble.opText(op) + tag);
      for (const inc of p.includes) {
        const fk = names.key(inc.name);
        if (seen.has(fk)) continue;
        seen.add(fk);
        for (const r of store.recs("fragments", fk)) {
          try { queue.push({ from: "fragment " + inc.name + (r.l === "Cust" ? " Cust" : ""), p: marble.parseProjection(store.read(r.f), true) }); } catch (e) { /* unreadable */ }
        }
      }
    }
    out.push("matching \"" + a.filter + "\" (searched " + files + " files incl. fragments):");
    out.push(hits.length ? hits.map((h) => "  " + h).join("\n") : "  nothing");
    return cap(out.join("\n"));
  }

  for (const { r, p } of parsed) {
    if (r.l === "Cust" && parsed.length > 1) out.push("-- Cust overlay " + store.where(r.f));
    if (p.includes.length) out.push("fragments (" + p.includes.length + "): " + p.includes.map((i) => i.name).join(", "));
    if (p.entitysets.length) out.push("entity sets (" + p.entitysets.length + "): " + p.entitysets.map((s) => s.name + " -> " + s.entity).join(", "));
    // Entities, queries and virtuals carry operations and data: one line each.
    // Structures and enumerations are parameter shapes: one line per kind.
    const grouped = {};
    for (const b of p.blocks) {
      const ops = b.actions.concat(b.functions);
      if (!ops.length && (b.kind === "structure" || b.kind === "enumeration" || b.kind === "summary")) {
        (grouped[b.kind] = grouped[b.kind] || []).push(b.name);
        continue;
      }
      const bits = [];
      if (b.actions.length) bits.push("actions " + b.actions.map((o) => o.name).join(", "));
      if (b.functions.length) bits.push("functions " + b.functions.map((o) => o.name).join(", "));
      if (b.refs.length) bits.push(b.refs.length + " references");
      if (b.attrs) bits.push(b.attrs + " attributes");
      out.push((b.ann.indexOf("@Override") >= 0 ? "@Override " : "") + b.kind + " " + b.name + (bits.length ? ": " + bits.join("; ") : ""));
    }
    for (const [kind, list] of Object.entries(grouped)) out.push(kind + "s (" + list.length + "): " + list.join(", "));
    const ops = p.actions.concat(p.functions);
    const full = ops.length <= 30;
    const list = (arr) => full ? "\n" + arr.map((o) => "  " + marble.opText(o)).join("\n") : " " + arr.map((o) => o.name).join(", ");
    if (p.actions.length) out.push("actions (" + p.actions.length + "):" + list(p.actions));
    if (p.functions.length) out.push("functions (" + p.functions.length + "):" + list(p.functions));
    if (!full) out.push("(names only - pass filter for parameters)");
  }
  out.push("Fragments add their own entity sets and actions; pass filter to search through them.");
  return cap(out.join("\n"));
}

// ---------------------------------------------------------------- calls

function callers(store, a) {
  const [pkgName, mname] = splitName(a.name);
  if (!pkgName || !mname) return "Give Package.Method, e.g. Customer_Order_API.Set_Released.";
  const pk = store.pkg(pkgName) || names.key(pkgName);
  const calls = store.loadCalls();
  const arr = calls[pk + "." + mname.toLowerCase()] || [];
  const comp = a.component ? String(a.component).toUpperCase() : "";
  const layer = a.layer || "";
  const max = Math.min(Math.max(+a.max || 30, 1), 200);
  const sites = [];
  for (let i = 0; i < arr.length; i += 2) {
    const x = store.file(arr[i]);
    if (comp && x.rel.split("/")[0].toUpperCase() !== comp) continue;
    if (layer && x.layer !== layer) continue;
    sites.push([arr[i], arr[i + 1]]);
  }
  const pName = store.idx.packages[pk] ? store.idx.packages[pk].n : pkgName;
  if (!sites.length) return "No calls to " + pName + "." + mname + (comp ? " in " + comp : "") + " in the PL/SQL source (projections' generated code and Aurena configuration are not indexed).";
  const files = new Set(sites.map((s) => s[0]));
  const out = [sites.length + " call sites of " + pName + "." + mname + " in " + files.size + " files" + (sites.length > max ? " (first " + max + ")" : "") + ":"];
  const texts = new Map();
  for (const [f, line] of sites.slice(0, max)) {
    if (!texts.has(f)) { try { texts.set(f, store.read(f).split(/\r?\n/)); } catch (e) { texts.set(f, []); } }
    const lines = texts.get(f);
    const inside = store.methodAt(f, line);
    out.push("  " + store.where(f, line) + (inside ? "  in " + inside : "") + "\n      " + String(lines[line - 1] || "").trim().slice(0, 200));
  }
  return cap(out.join("\n"));
}

// ---------------------------------------------------------------- grep

const GREP_TYPES = ["plsql", "plsvc", "projection", "fragment", "client", "entity", "enumeration", "utility", "views", "rdf", "report", "rdl", "xsd"];

function grep(store, a) {
  if (!a.text || String(a.text).length < 3) return "Give at least 3 characters.";
  let re;
  try { re = a.regex ? new RegExp(a.text, "i") : new RegExp(String(a.text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"); } catch (e) { return "Bad regex: " + e.message; }
  const types = (a.in && a.in.length ? a.in : ["plsql", "plsvc"]).map((t) => "." + String(t).replace(/^\./, "").toLowerCase());
  const comp = a.component ? String(a.component).toUpperCase() : "";
  const max = Math.min(Math.max(+a.max || 40, 1), 300);
  const deadline = Date.now() + Math.min(Math.max(+a.seconds || 20, 2), 50) * 1000;
  const out = [];
  let scanned = 0, total = 0, timedOut = false;
  for (let f = 0; f < store.idx.files.length; f++) {
    const s = store.idx.files[f];
    const ext = path.extname(s).toLowerCase();
    if (types.indexOf(ext) < 0) continue;
    const x = store.file(f);
    if (comp && x.rel.split("/")[0].toUpperCase() !== comp) continue;
    if (a.layer && x.layer !== a.layer) continue;
    total++;
    if (out.length >= max) continue;
    if (Date.now() > deadline) { timedOut = true; continue; }
    scanned++;
    let text;
    try { text = store.read(f); } catch (e) { continue; }
    if (!re.test(text)) continue;
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length && out.length < max; i++) {
      if (re.test(lines[i])) out.push("  " + store.where(f, i + 1) + "  " + lines[i].trim().slice(0, 180));
    }
  }
  const head = out.length + " matches" + (out.length >= max ? " (stopped at " + max + ")" : "") + " - searched " + scanned + " of " + total + " files" +
    (timedOut ? " before the time limit; pass component to narrow it" : "") + ":";
  return cap(head + (out.length ? "\n" + out.join("\n") : ""));
}

const reportTools = require("./report-tools");

module.exports = { search, entity, enumeration, method, package: pkgTool, projection, callers, grep, report: reportTools.report, layout: reportTools.layout, GREP_TYPES, ALL_KINDS };
