"use strict";
// A Marble client (or a fragment's client part) against what it can use:
// its projection with every fragment it includes (entity sets, entities and
// their attributes and references, actions and functions), the entity
// models behind them, and the client parts of the fragments the client
// includes - for a customer-layer client also Core's client.
//
// The workspace being checked is newer than the index, so a file of it (a
// -Cust.projection, a new fragment, a -Cust.entity) is read as well: ws(key
// + ext) gives its path, wsList() the paths of all its files.

const fs = require("fs");
const path = require("path");
const names = require("./names");
const marble = require("./marble");
const xml = require("./xml");
const C = require("./client");

const key = (s) => names.key(String(s || ""));
// Attributes every entity has in a projection, whatever its model says.
const IMPLICIT = new Set(["objid", "objversion", "objkey", "objstate", "objevents", "objgrants", "luname", "keyref", "parentobjkey", "objcreatedby", "objcreated", "objchangedby", "objchanged"]);

// Actions the framework generates for every virtual / entity.
const GENERATED_ACTIONS = new Set(["cleanupvirtualentity"]);
const BUILTIN_COMMANDS = new Set(["ok", "cancel", "yes", "no", "close", "abort", "retry", "ignore"]);

// A command the framework generates for an entity: one per state event and,
// with <VALIDITY>, SetActive / SetHidden / SetBlocked - each also as Bulk<Name>.
function generatedCommand(M, name) {
  return BUILTIN_COMMANDS.has(key(name)) || generatedAction(M, name);
}

function generatedAction(M, name) {
  let k = key(name);
  if (!M) return false;
  if (k.startsWith("bulk")) k = k.slice(4);
  if (M.events.has(k)) return true;
  return M.validity && (k === "setactive" || k === "sethidden" || k === "setblocked");
}

function includesOf(text) {
  const out = [];
  const re = /^[ \t]*include\s+fragment\s+([A-Za-z0-9_]+)\s*;/gm;
  let m;
  while ((m = re.exec(text))) out.push(m[1]);
  return out;
}

class World {
  constructor(store, ws, wsList) {
    this.store = store;
    this.idx = store.idx;
    this.ws = ws || (() => null);
    this.wsList = wsList || (() => []);
    this._proj = new Map();
    this._model = new Map();
    this._client = new Map();
  }

  read(r) { try { return this.store.read(r.f); } catch (e) { return null; } }
  readWs(p) { try { return fs.readFileSync(p, "utf8"); } catch (e) { return null; } }

  // Every text of a model file: the index's (Core, Cust) and the workspace's.
  texts(map, name, ext) {
    const k = key(name);
    const out = [];
    for (const r of this.store.recs(map, k)) { const t = this.read(r); if (t !== null) out.push({ text: t, layer: r.l, where: this.store.where(r.f) }); }
    const w = this.ws(k + ext);
    if (w) { const t = this.readWs(w); if (t !== null) out.push({ text: t, layer: "workspace", where: w }); }
    return out;
  }

  // What a projection (map "projections") or a fragment publishes, with the
  // fragments it includes.
  projection(name, map) {
    map = map || "projections";
    const ck = map + ":" + key(name);
    if (this._proj.has(ck)) return this._proj.get(ck);
    const P = { name, found: false, sets: new Map(), blocks: new Map(), ops: new Map(), entities: new Set(), fragments: [] };
    this._proj.set(ck, P);
    const queue = [{ map, name }];
    const seen = new Set();
    while (queue.length && seen.size < 400) {
      const q = queue.shift();
      const qk = q.map + ":" + key(q.name);
      if (seen.has(qk)) continue;
      seen.add(qk);
      const texts = this.texts(q.map, q.name, q.map === "projections" ? ".projection" : ".fragment");
      if (q.map !== map || key(q.name) !== key(name)) { if (texts.length) P.fragments.push(q.name); }
      else if (texts.length) P.found = true;
      for (const t of texts) {
        let p;
        try { p = marble.parseProjection(t.text, q.map === "fragments"); } catch (e) { continue; }
        for (const s of p.entitysets) { P.sets.set(key(s.name), { name: s.name, entity: s.entity }); P.entities.add(key(s.entity)); }
        for (const b of p.blocks) {
          const bk = key(b.name);
          if (!P.blocks.has(bk)) P.blocks.set(bk, { kind: b.kind, name: b.name, attrs: new Set(), refs: new Map(), ops: new Map(), using: "" });
          const B = P.blocks.get(bk);
          if (b.kind !== "entity" && B.kind === "entity") B.kind = b.kind;
          if (b.using && !B.using) B.using = b.using;
          for (const a of b.attrNames) B.attrs.add(key(a));
          for (const r of b.refList) { B.refs.set(key(r.name), { name: r.name, target: r.target, kind: r.kind }); if (r.target) P.entities.add(key(r.target)); }
          for (const o of b.actions.concat(b.functions)) B.ops.set(key(o.name), o);
          P.entities.add(bk);
        }
        for (const o of p.actions.concat(p.functions)) P.ops.set(key(o.name), o);
        for (const n of includesOf(t.text)) queue.push({ map: "fragments", name: n });
      }
    }
    return P;
  }

  // An entity's model: attribute keys, references (name -> target) and
  // whether it has states. Core, its Cust overlay and the workspace's.
  model(name) {
    const k = key(name);
    if (this._model.has(k)) return this._model.get(k);
    const M = { found: false, attrs: new Set(), refs: new Map(), states: false, events: new Set(), validity: false };
    this._model.set(k, M);
    for (const t of this.texts("entities", name, ".entity")) {
      let doc;
      try { doc = xml.parse(t.text); } catch (e) { continue; }
      M.found = true;
      for (const a of xml.kids(xml.child(doc, "ATTRIBUTES"), "ATTRIBUTE")) M.attrs.add(key(xml.text(a, "NAME")));
      for (const s of xml.kids(xml.child(doc, "ASSOCIATIONS"), "ASSOCIATION")) {
        const n = xml.text(s, "NAME");
        if (n) M.refs.set(key(n), { name: n, target: xml.text(s, "TO_ENTITY") });
      }
      for (const st of xml.kids(xml.child(doc, "STATES"), "STATE")) {
        M.states = true;
        for (const tr of xml.kids(xml.child(st, "TRANSITIONS"), "TRANSITION")) { const ev = xml.text(tr, "EVENT"); if (ev) M.events.add(key(ev)); }
      }
      const based = xml.text(doc, "BASED_ON");
      if (based) M.based = based;
      if (xml.text(doc, "VALIDITY")) M.validity = true; // ActiveHiddenBlocked: SetActive, SetHidden, SetBlocked
    }
    // <BASED_ON>WorkTask</BASED_ON>: the base entity's attributes and references are this one's too.
    if (M.based && key(M.based) !== k) {
      const B = this.model(M.based);
      B.attrs.forEach((a) => M.attrs.add(a));
      B.refs.forEach((v, rk) => { if (!M.refs.has(rk)) M.refs.set(rk, v); });
      if (B.states) M.states = true;
      B.events.forEach((e) => M.events.add(e));
      if (B.validity) M.validity = true;
    }
    return M;
  }

  // The attributes and references an entity, query, virtual … has in a projection.
  shape(P, name) {
    const k = key(name);
    const B = P.blocks.get(k);
    const M = this.model(name);
    const attrs = new Set(IMPLICIT);
    const refs = new Map();
    if (M.found && (!B || B.kind === "entity")) { M.attrs.forEach((a) => attrs.add(a)); M.refs.forEach((v, rk) => refs.set(rk, v)); }
    // "entity CompanyReadOnly using Company": the model is Company's.
    if (B && B.using) {
      const U = this.model(B.using);
      U.attrs.forEach((a) => attrs.add(a)); U.refs.forEach((v, rk) => refs.set(rk, v));
      const UB = key(B.using) !== k && P.blocks.get(key(B.using));
      if (UB) { UB.attrs.forEach((a) => attrs.add(a)); UB.refs.forEach((v, rk) => refs.set(rk, v)); }
    }
    if (B) { B.attrs.forEach((a) => attrs.add(a)); B.refs.forEach((v, rk) => refs.set(rk, v)); }
    return { known: !!B || M.found, kind: B ? B.kind : M.found ? "entity" : "", attrs, refs, ops: B ? B.ops : new Map(), model: M };
  }

  // Definitions a client file can place: its own, its fragments' client
  // parts (recursively) and, given, another client's (Core's for a Cust one).
  clientDefs(parsed, extraClient) {
    const defs = new Map(); // kind:key -> [{ def, where }]
    const add = (p, where) => { for (const d of p.defs) { const dk = d.kind + ":" + key(d.name); if (!defs.has(dk)) defs.set(dk, []); defs.get(dk).push({ def: d, where }); } };
    add(parsed, "");
    const queue = parsed.includes.map((i) => i.name);
    if (extraClient) {
      for (const t of this.texts("clients", extraClient, ".client")) {
        if (t.layer !== "Core") continue;
        const p = this.parse(t.text, false, t.where);
        add(p, t.where);
        queue.push(...p.includes.map((i) => i.name));
      }
    }
    const seen = new Set();
    while (queue.length && seen.size < 400) {
      const n = queue.shift();
      if (seen.has(key(n))) continue;
      seen.add(key(n));
      for (const t of this.texts("fragments", n, ".fragment")) {
        const p = this.parse(t.text, true, t.where);
        add(p, t.where);
        queue.push(...p.includes.map((i) => i.name));
      }
    }
    return defs;
  }

  // The clients that include a fragment, directly or through other
  // fragments: [{ text, where, layer }], at most max of them read - the
  // workspace's first, as they are newer than the index. Needs an index that
  // records includes (built by 0.6.0 or later).
  includers(name, max) {
    max = max || 6;
    if (!this._rev) {
      this._rev = new Map();
      const add = (n, x) => { const fk = key(n); if (!this._rev.has(fk)) this._rev.set(fk, []); this._rev.get(fk).push(x); };
      for (const p of this.wsList()) {
        const ext = path.extname(p).toLowerCase();
        if (ext !== ".client" && ext !== ".fragment") continue;
        const text = this.readWs(p);
        if (text === null) continue;
        const n = path.basename(p).replace(/\.[^.]+$/, "").replace(/-Cust$/i, "");
        for (const i of includesOf(text)) add(i, { map: ext === ".client" ? "clients" : "fragments", r: { n }, text, where: p });
      }
      for (const map of ["clients", "fragments"]) {
        for (const k of Object.keys(this.idx[map] || {})) for (const r of this.idx[map][k]) for (const n of r.i || []) add(n, { map, r });
      }
    }
    const out = [];
    const seen = new Set([key(name)]);
    const queue = [key(name)];
    while (queue.length && out.length < max) {
      const fk = queue.shift();
      for (const x of this._rev.get(fk) || []) {
        if (out.length >= max) break;
        if (x.map === "clients") {
          const text = x.text !== undefined ? x.text : this.read(x.r);
          if (text !== null) out.push({ text, where: x.where || this.store.where(x.r.f), layer: x.where ? "workspace" : x.r.l });
        } else {
          const k2 = key(x.r.n);
          if (!seen.has(k2)) { seen.add(k2); queue.push(k2); }
        }
      }
    }
    return out;
  }

  parse(text, isFragment, where) {
    const ck = (isFragment ? "f:" : "c:") + where;
    if (where && this._client.has(ck)) return this._client.get(ck);
    const p = C.parseClient(text, isFragment);
    if (where) this._client.set(ck, p);
    return p;
  }
}

// ------------------------------------------------------------------ the checks
// items: { sev, code, text }; code names the rule (for tests and tuning).
//
// A client is checked against its projection (with the projection parts of
// the fragments it includes) and the definitions it can place. A fragment's
// client part is compiled inside each client that includes it and may use
// that client's projection and definitions, so it is checked in its own
// context and in its includers' (up to MAX_CONTEXTS): a finding stands only
// when every context has it.
const MAX_CONTEXTS = 6;
const EMPTY = () => ({ found: false, sets: new Map(), blocks: new Map(), ops: new Map(), entities: new Set(), fragments: [] });

function checkClient(world, text, opts) {
  opts = opts || {};
  const isFrag = !!opts.fragment;
  const parsed = C.parseClient(text, isFrag);
  const h = parsed.header;
  const name = h.client || h.fragment || opts.name || "";
  const isCust = /^cust$/i.test(h.layer || "") || !!opts.cust;
  const what = (isFrag ? "fragment " : "client ") + name;
  const items = [];
  for (const i of parsed.includes) {
    if (!world.projection(i.name, "fragments").found) items.push({ sev: "PROBLEM", code: "include", text: "include fragment " + i.name + " :" + i.line + " - no such fragment in the release or this workspace" });
  }
  let ctxs, includers = [];
  if (!isFrag) {
    const cx = clientContext(world, parsed, isCust ? name : "");
    // A client without a projection is a navigator or an analysis client.
    if (h.projection && !cx.P.found) items.push({ sev: "PROBLEM", code: "projection", text: what + " uses projection " + h.projection + ", which is in neither the release nor this workspace" });
    ctxs = [cx];
  } else {
    const own = { P: world.projection(name, "fragments"), defs: world.clientDefs(parsed, ""), coreDefs: null };
    ctxs = [own];
    includers = world.includers(name, MAX_CONTEXTS);
    for (const c of includers) {
      const pc = world.parse(c.text, false, c.where);
      const cx = clientContext(world, pc, "");
      for (const d of parsed.defs) { const dk = d.kind + ":" + key(d.name); if (!cx.defs.has(dk)) cx.defs.set(dk, [{ def: d, where: "" }]); }
      ctxs.push(cx);
    }
  }
  let found = null, counts = null;
  for (const cx of ctxs) {
    const r = checkDefs(world, parsed, cx, name);
    if (!counts) counts = r.counts;
    const texts = new Set(r.items.map((x) => x.text));
    found = found === null ? r.items : found.filter((x) => texts.has(x.text));
  }
  items.push(...(found || []));
  // Navigator entries open a page or an assistant of this client (of an
  // including client, for a fragment).
  for (const e of parsed.navigator) {
    if (!e.target || /\./.test(e.target.name)) continue; // Client.Page: another client's
    if (!ctxs.some((cx) => cx.defs.has(e.target.kind + ":" + key(e.target.name)))) items.push({ sev: "PROBLEM", code: "navigator", text: "navigator entry " + e.name + " :" + e.line + " opens " + e.target.kind + " " + e.target.name + ", which this client does not define" });
  }
  return { items, counts: counts || {}, parsed, P: ctxs[0].P, includers: includers.map((c) => c.where) };
}

// A client's projection (with its included fragments' projection parts) and
// the definitions it can place; for a customer-layer client also Core's.
function clientContext(world, parsed, coreName) {
  const h = parsed.header;
  // Without a projection line a client uses the projection of its own name.
  const pn = h.projection || (h.client && world.projection(h.client, "projections").found ? h.client : "");
  let P = pn ? world.projection(pn, "projections") : EMPTY();
  if (parsed.includes.length) P = copy(P); // the cached projection is shared
  for (const i of parsed.includes) { const IP = world.projection(i.name, "fragments"); if (IP.found) merge(P, IP); }
  return { P, defs: world.clientDefs(parsed, coreName), coreDefs: coreName ? world.clientDefs({ defs: [], includes: [] }, coreName) : null };
}

function checkDefs(world, parsed, cx, name) {
  const items = [];
  const P = cx.P, defs = cx.defs, coreDefs = cx.coreDefs;
  const has = (kind, n) => defs.has(kind + ":" + key(n));
  const projOk = P.found;

  let counts = { defs: 0, fields: 0, places: 0, calls: 0, overrides: 0 };
  const sets = (n) => P.sets.get(key(n));
  const entityKnown = (n) => P.entities.has(key(n)) || P.blocks.has(key(n));
  // Selectors and lov lists are generated for the projection's entities:
  // <Entity>Selector, Reference<Entity>Selector, <Entity>List, <Entity>LovList …
  // <Entity>StateIndicator is generated for an entity with states.
  const generatedIndicator = (n) => { const g = /^(\w+)StateIndicator$/.exec(n); if (!g) return false; const PB = P.blocks.get(key(g[1])); const M = world.model(PB && PB.using ? PB.using : g[1]); return M.states || entityKnown(g[1]); };
  const generatedSelector = (n) => {
    const base = String(n).replace(/^Reference/, "");
    for (const suf of ["LovSelector", "Selector", "LovList", "List"]) {
      if (!base.endsWith(suf) || base.length === suf.length) continue;
      const e = base.slice(0, -suf.length);
      if (entityKnown(e) || world.model(e).found) return true;
    }
    return false;
  };
  for (const d of parsed.defs) {
    counts.defs++;
    const label = d.kind + " " + d.name + " :" + d.line;
    const ov = d.ann.find((a) => /^@(Override|Overtake)\b/.test(a));
    if (ov) {
      // What it lays over: Core's client or a fragment it includes, or a
      // selector the framework generates (Reference<Entity>Selector …).
      const dk = d.kind + ":" + key(d.name);
      const elsewhere = (defs.get(dk) || []).some((x) => x.def !== d && x.where);
      const entM = () => { const e = d.entity || ""; const PB = e && P.blocks.get(key(e)); return e ? world.model(PB && PB.using ? PB.using : e) : null; };
      const target = (coreDefs && coreDefs.has(dk)) || elsewhere || ((d.kind === "selector" || d.kind === "list") && generatedSelector(d.name)) ||
        (d.kind === "command" && generatedCommand(entM(), d.name)) || (d.kind === "stateindicator" && generatedIndicator(d.name));
      // Checked for a customer-layer overlay of a Core client only: a client
      // of its own may lay over anything the framework generates for it.
      if (target && coreDefs && coreDefs.size) counts.overrides++;
      if (!target && coreDefs && coreDefs.size) items.push({ sev: "PROBLEM", code: "override", text: label + " " + ov.split(/\s/)[0] + " - " + (coreDefs && coreDefs.size ? "Core's client " + name + ", " : "") + "the fragments it includes" + (d.kind === "selector" ? " and the generated selectors" : "") + " have no " + d.kind + " " + d.name + " to lay over" });
    }
    // The entity it is for.
    let ent = d.entity;
    if (!ent && d.using) { const s = sets(d.using); if (s) ent = s.entity; }
    if (!ent && ov && coreDefs) { const t = coreDefs.get(d.kind + ":" + key(d.name)); if (t) ent = t[0].def.entity || (t[0].def.using && sets(t[0].def.using) ? sets(t[0].def.using).entity : ""); }
    if (projOk && d.entity && !entityKnown(d.entity) && !world.model(d.entity).found && !sets(d.entity)) {
      items.push({ sev: "PROBLEM", code: "for", text: label + " - for " + d.entity + ": no entity, query, virtual or structure of that name in the projection, its fragments or the model" });
    }
    if (projOk && d.using && /^(page|assistant|tree)$/.test(d.kind) && !sets(d.using) && !P.ops.has(key(d.using))) {
      items.push({ sev: "PROBLEM", code: "using", text: label + " - using " + d.using + ": the projection has no entity set (or function) of that name" });
    }
    const cloneOk = () => {
      if (d.kind === "selector" && generatedSelector(d.clone)) return true;
      if (d.kind !== "command") return false;
      const PB = ent && P.blocks.get(key(ent));
      return generatedCommand(ent ? world.model(PB && PB.using ? PB.using : ent) : null, d.clone);
    };
    if (d.clone && !has(d.kind, d.clone) && !cloneOk()) items.push({ sev: "PROBLEM", code: "clone", text: label + " - clone of " + d.clone + ", which is not a " + d.kind + " here or in the included fragments" });

    const r = C.refsOf(d);
    // Placed by name.
    for (const p of r.places) {
      counts.places++;
      if (p.kind === "command" && !has("command", p.name)) {
        let pe = p.ctx || ent;
        if (/^@/.test(pe || "")) { const s = sets(pe.slice(1)); pe = s ? s.entity : ""; }
        const PB = pe && P.blocks.get(key(pe));
        const M = pe ? world.model(PB && PB.using ? PB.using : pe) : null;
        if (generatedCommand(M, p.name)) continue;
      }
      if (p.kind === "selector" && !has("selector", p.name) && generatedSelector(p.name)) continue;
      if (p.kind === "stateindicator" && !has("stateindicator", p.name) && generatedIndicator(p.name)) continue;
      if (!has(p.kind, p.name)) items.push({ sev: "PROBLEM", code: "place", text: label + " places " + p.kind + " " + p.name + " :" + p.line + " - no " + p.kind + " of that name in this file, the fragments it includes" + (coreDefs ? " or Core's client" : "") });
    }
    for (const w of r.withs) {
      if (!projOk) break;
      if (has("selector", w.name) || has("list", w.name) || has("card", w.name)) continue;
      if (generatedSelector(w.name)) continue;
      items.push({ sev: "PROBLEM", code: "with", text: label + " - " + w.kind + " " + w.field + " :" + w.line + " uses " + w.name + ", which is not a selector or list here or in the included fragments (nor a generated Reference<Entity>Selector)" });
    }
    for (const o of r.opens) {
      if (!has(o.kind, o.name)) items.push({ sev: "PROBLEM", code: "open", text: label + " opens " + o.kind + " " + o.name + " :" + o.line + " - no " + o.kind + " of that name here or in the included fragments" });
    }
    if (!projOk) continue;
    const S = ent ? world.shape(P, ent) : null;
    for (const c of r.calls) {
      counts.calls++;
      const ck = key(c.op);
      if (/\./.test(c.op)) continue; // a call through a reference: not followed
      const op = (S && S.ops.get(ck)) || P.ops.get(ck);
      if (!op && GENERATED_ACTIONS.has(ck)) continue;
      if (!op && ent) {
        // A state event (Release, Approve …) or SetActive / SetHidden /
        // SetBlocked is a generated action bound to the entity.
        const PB = P.blocks.get(key(ent));
        const M = world.model(PB && PB.using ? PB.using : ent);
        if (generatedAction(M, c.op)) continue;
      }
      if (!op) {
        items.push({ sev: "PROBLEM", code: "call", text: label + " calls " + c.op + " :" + c.line + " - the projection has no action or function " + c.op + (ent ? " (unbound, or bound to " + ent + ")" : "") });
        continue;
      }
      // Argument counts are not checked: a call in a dialog's "when OK" takes
      // the dialog's values, so Core has calls with fewer arguments than parameters.
    }
    // Fields: an attribute of the entity (or Ref.Attr through a reference).
    for (const f of r.fields) {
      // fieldranking / fieldorder / defaultsearchfields name fields (and a
      // state indicator's states), not only attributes: not checked.
      if (!C.FIELD_KINDS.has(f.kind.split(" ")[0])) continue;
      counts.fields++;
      let ctxName = f.ctx || ent;
      if (/^@/.test(ctxName)) { const s = sets(ctxName.slice(1)); ctxName = s ? s.entity : ""; }
      if (!ctxName) continue;
      const SH = f.ctx ? world.shape(P, ctxName) : S;
      if (!SH || !SH.known) continue;
      const parts = f.path.split(".");
      if (/^(parent|main|global|record|this)$/i.test(parts[0]) && parts.length > 1) continue; // another context's attribute
      if (parts.length === 1) {
        const pk = key(parts[0]);
        if (SH.attrs.has(pk) || SH.refs.has(pk)) continue;
        if (f.kind === "lov" || f.kind === "multilov") items.push({ sev: "PROBLEM", code: "field-ref", text: label + " - " + f.kind + " " + f.path + " :" + f.line + " - " + ctxName + " has no reference " + f.path + " in the projection or its model" });
        else items.push({ sev: "PROBLEM", code: "field", text: label + " - " + f.kind + " " + f.path + " :" + f.line + " - " + ctxName + " has no attribute " + f.path + " in the projection or its model" });
        continue;
      }
      const ref = SH.refs.get(key(parts[0]));
      if (!ref) { items.push({ sev: "PROBLEM", code: "field-path", text: label + " - " + f.kind + " " + f.path + " :" + f.line + " - " + ctxName + " has no reference " + parts[0] }); continue; }
      if (parts.length === 2) {
        const T = world.shape(P, ref.target);
        if (T.known && !T.attrs.has(key(parts[1])) && !T.refs.has(key(parts[1]))) items.push({ sev: "PROBLEM", code: "field-path", text: label + " - " + f.kind + " " + f.path + " :" + f.line + " - " + ref.target + " (through " + parts[0] + ") has no attribute " + parts[1] });
      }
    }
  }
  return { items, counts };
}

function copy(P) {
  const blocks = new Map();
  P.blocks.forEach((B, k) => blocks.set(k, { kind: B.kind, name: B.name, attrs: new Set(B.attrs), refs: new Map(B.refs), ops: new Map(B.ops), using: B.using }));
  return { name: P.name, found: P.found, sets: new Map(P.sets), blocks, ops: new Map(P.ops), entities: new Set(P.entities), fragments: P.fragments.slice() };
}

function merge(P, IP) {
  if (P === IP) return;
  IP.sets.forEach((v, k) => { if (!P.sets.has(k)) P.sets.set(k, v); });
  IP.ops.forEach((v, k) => { if (!P.ops.has(k)) P.ops.set(k, v); });
  IP.entities.forEach((k) => P.entities.add(k));
  IP.blocks.forEach((v, k) => {
    if (!P.blocks.has(k)) { P.blocks.set(k, v); return; }
    const B = P.blocks.get(k);
    if (v.using && !B.using) B.using = v.using;
    v.attrs.forEach((a) => B.attrs.add(a));
    v.refs.forEach((x, rk) => B.refs.set(rk, x));
    v.ops.forEach((x, ok) => B.ops.set(ok, x));
  });
}

const plural = (n, w) => n + " " + w + (n === 1 ? "" : "s");

module.exports = { World, checkClient, includesOf, IMPLICIT };
