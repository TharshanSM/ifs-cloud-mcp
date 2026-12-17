"use strict";
// Page Designer configurations in a live environment, read only: which pages
// are configured and in which contexts, whether each is published, whether it
// is BEHIND the code, what it changes, what its commands run, how two
// contexts or environments differ, and who can use the page. The calls are
// the ones IFS's Page Designer and its configured-pages list make; the meaning
// is from the 25.1.3 source (ConfigurationHandling.projection,
// ProjectionConfigUtil.views, AurenaPageDesigner.plsvc, ModelDesign.plsql):
// - fnd_model_design_data_tab holds one row per model, context (scope),
//   artifact (data id, e.g. list:CustomerOrdersList) and layer: 1 the code,
//   2 published, 90 the draft. A configured artifact is a whole snapshot of
//   it, so it hides every later code change to that artifact.
// - IFS marks a draft artifact Behind (ConfigModelData.BaselineStatus) when
//   what it was based on is no longer what it would be based on now: for
//   global, the code changed; for another context, the published global
//   configuration changed (or the code, when global has none); or the draft
//   was rebased (Mark as resolved) and the published copy still has the old
//   base. A page is Behind (QueryConfiguredPages.BaselineStatus) when one of
//   its artifacts is.
// - GetBaselineMetadata builds the model from each artifact's base, so the
//   base set against what it would be based on now shows what changed
//   underneath a configuration.
// - GetPublishedMetadata answers 204 for a context never published; the page
//   then runs on the code (GetOriginalMetadata).

const { call, errText, q, key, filter } = require("./client");
const { rowsOf, one, table, cap, head } = require("./tools").helpers;
const perms = require("./permissions");

const CH = "ConfigurationHandling.svc/";
const PD = "AurenaPageDesigner.svc/";
const PAGE_SEL = "ModelId,ScopeId,Name,Status,PageType,ProjectionName,Description,BaselineStatus";
const ART_SEL = "ModelId,ScopeId,DataId,LayerNo,Status,BaselineStatus,Artifact,ValidationInfo";
const TOO_LARGE = /^--\s*Metadata content is too large/;
const lc = (v) => String(v == null ? "" : v).toLowerCase();
const behind = (r) => r && r.BaselineStatus === "Behind";

// The page as a model id: a client name, a model id, or an Aurena route/URL.
function modelOf(page) {
  let t = String(page || "").trim();
  if (!t) return null;
  const m = /(?:^|\/)page\/([^/?#;]+)/.exec(t);
  if (m) t = decodeURIComponent(m[1]);
  t = t.replace(/^ClientMetadata\.client:/i, "");
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(t)) return null;
  return { id: "ClientMetadata.client:" + t, client: t };
}

const scopeArgs = (m, scope) => "ModelId='" + key(m.id) + "',ScopeId='" + key(scope) + "'";

// A model read: { model } | { none: true } (204: never published) | { error }.
async function readModel(s, m, kind, scope, withProjection) {
  const ex = ",ExcludeProjection=" + (withProjection ? "false" : "true");
  const p = kind === "original" ? PD + "GetOriginalMetadata(ModelId='" + key(m.id) + "'" + ex + ")"
    : kind === "baseline" ? PD + "GetBaselineMetadata(" + scopeArgs(m, scope) + ",ExcludeProjection=true)"
    : PD + "GetPublishedMetadata(" + scopeArgs(m, scope) + ex + ")";
  const r = await call(s, { method: "GET", path: p });
  if (r.status === 204) return { none: true };
  if (!r.ok) return { error: errText(r) };
  let v = r.body && r.body.value !== undefined ? r.body.value : r.body;
  if (v == null || v === "") return { none: true };
  if (typeof v === "string") { try { v = JSON.parse(v); } catch (e) { return { error: "IFS answered with a model that is not JSON." }; } }
  return { model: v };
}

// What a context's configuration is laid over: the code for global; for any
// other context the published global configuration, or the code without one.
async function referenceOf(s, m, scope) {
  if (scope !== "global") {
    const g = await readModel(s, m, "published", "global");
    if (g.model) return { model: g.model, label: "the published global configuration" };
    if (g.error) return { error: g.error };
  }
  const o = await readModel(s, m, "original");
  return o.model ? { model: o.model, label: "the code" } : { error: o.error || "IFS has no code model for " + m.client + "." };
}

// An artifact in a model by its data id (list:X is layout.lists.X).
function findArtifact(model, dataId) {
  if (!model || typeof model !== "object") return undefined;
  const i = String(dataId).indexOf(":");
  if (i < 0) return undefined;
  const type = dataId.slice(0, i), name = dataId.slice(i + 1);
  const L = model.layout && typeof model.layout === "object" ? model.layout : model;
  for (const k of Object.keys(L)) {
    if (k !== type && k !== type + "s" && k !== type + "es" && k.replace(/(es|s)$/, "") !== type) continue;
    const sec = L[k];
    if (Array.isArray(sec)) { const hit = sec.find((x) => x && x.name === name); if (hit) return hit; }
    else if (sec && typeof sec === "object" && sec[name] !== undefined) return sec[name];
  }
  return undefined;
}

// ------------------------------------------------------------------ comparing JSON
// [], {} and null all mean "not set"; a translation marker compares by its text.
const unset = (v) => v == null || (Array.isArray(v) && !v.length) || (typeof v === "object" && !Array.isArray(v) && !Object.keys(v).length);
const normT = (v) => (typeof v === "string" ? v.replace(/\[#\[([\s\S]*?)\]#\]/g, (all, inner) => inner.slice(inner.lastIndexOf(":") + 1)) : v);
const keysOf = (x, y) => { const k = Object.keys(x); for (const n of Object.keys(y)) if (k.indexOf(n) < 0) k.push(n); return k; };
function byName(arr) {
  if (!arr.length || !arr.every((x) => x && typeof x === "object" && !Array.isArray(x) && typeof x.name === "string")) return null;
  const o = {};
  for (const x of arr) { if (o[x.name]) return null; o[x.name] = x; }
  return o;
}
function jdiff(a, b, max) {
  const out = [];
  let more = false;
  const walk = (x, y, p) => {
    if (unset(x) && unset(y)) return;
    x = normT(x); y = normT(y);
    if (x && y && typeof x === "object" && typeof y === "object") {
      if (Array.isArray(x) && Array.isArray(y)) {
        const nx = byName(x), ny = byName(y);
        if (nx && ny) { for (const k of keysOf(nx, ny)) walk(nx[k], ny[k], p + "[" + k + "]"); return; }
        if (x.length === y.length) { x.forEach((v, i) => walk(v, y[i], p + "[" + i + "]")); return; }
      } else if (!Array.isArray(x) && !Array.isArray(y)) {
        for (const k of keysOf(x, y)) walk(x[k], y[k], p ? p + "." + k : k);
        return;
      }
    }
    if (JSON.stringify(x) === JSON.stringify(y)) return;
    if (out.length >= max) { more = true; return; }
    out.push({ path: p || "(all of it)", a: x, b: y });
  };
  walk(a, b, "");
  return { list: out, more };
}
const shown = (v) => (unset(v) ? "(not set)" : one(typeof v === "string" ? JSON.stringify(v) : JSON.stringify(v), 110));
function diffLines(d, indent) {
  const out = d.list.map((x) => indent + x.path + ": " + shown(x.a) + " -> " + shown(x.b));
  if (d.more) out.push(indent + "… and more");
  return out;
}

// ------------------------------------------------------------------ reads
async function configuredRows(s, m) {
  const r = await call(s, { method: "GET", path: CH + "QueryConfiguredPagesSet?$select=" + PAGE_SEL + "&" + filter("ModelId eq " + q(m.id)) + "&$top=200" });
  if (r.ok) return { rows: rowsOf(r).filter((x) => x.ModelId === m.id) };
  const all = await call(s, { method: "GET", path: CH + "QueryConfiguredPagesSet?$select=" + PAGE_SEL + "&$top=2000" });
  return all.ok ? { rows: rowsOf(all).filter((x) => x.ModelId === m.id) } : { error: errText(r) };
}

async function artifactRows(s, m, scope, dataId, withContent) {
  let f = "ModelId eq " + q(m.id);
  if (scope) f += " and ScopeId eq " + q(scope);
  if (dataId) f += " and DataId eq " + q(dataId);
  const r = await call(s, { method: "GET", path: CH + "ConfigModelData?$select=" + ART_SEL + (withContent ? ",Content" : "") + "&" + filter(f) + "&$top=2000" });
  if (!r.ok) return { error: errText(r) };
  return { rows: rowsOf(r).filter((x) => x.ModelId === m.id && (!scope || x.ScopeId === scope) && (!dataId || x.DataId === dataId)) };
}

async function publishStatus(s, m, scope) {
  const r = await call(s, { method: "GET", path: PD + "GetPublishStatus(" + scopeArgs(m, scope) + ")" });
  return r.ok && r.body ? r.body : null;
}

const pageState = (r) => (r.Status || "?") + (behind(r) ? ", BEHIND" : r.BaselineStatus ? ", up to date" : "");
const artState = (r) => (r.Status || "?") + (behind(r) ? ", BEHIND" : "") + (r.ValidationInfo ? " - " + one(r.ValidationInfo, 120) : "");

// ------------------------------------------------------------------ the list of configured pages
async function listPages(s, a) {
  const t = a.search ? lc(a.search) : "";
  let r = await call(s, { method: "GET", path: CH + "QueryConfiguredPagesSet?$select=" + PAGE_SEL + (t ? "&" + filter("contains(tolower(ModelId)," + q(t) + ")") : "") + "&$top=2000" });
  if (!r.ok && t) r = await call(s, { method: "GET", path: CH + "QueryConfiguredPagesSet?$select=" + PAGE_SEL + "&$top=2000" });
  if (!r.ok) return head(s) + "\n" + errText(r);
  const all = rowsOf(r);
  const rows = all.filter((x) => (!t || lc(x.ModelId).indexOf(t) >= 0) && (!a.behind || behind(x)));
  const by = {};
  for (const x of rows) (by[x.ModelId] = by[x.ModelId] || []).push(x);
  const ids = Object.keys(by).sort();
  const out = [head(s) + " " + ids.length + " configured page" + (ids.length === 1 ? "" : "s") + (t ? " matching \"" + a.search + "\"" : "") + (a.behind ? " with a context BEHIND the code" : "") + ":"];
  if (all.length >= 2000) out.push("  (IFS's first 2000 rows - narrow with search)");
  for (const id of ids) {
    const x = by[id][0];
    out.push("- " + id.replace(/^ClientMetadata\.client:/, "") + " (" + [x.PageType, x.ProjectionName].filter(Boolean).join(", ") + "): " +
      by[id].sort((p, r2) => (p.ScopeId === "global" ? -1 : r2.ScopeId === "global" ? 1 : String(p.ScopeId).localeCompare(String(r2.ScopeId)))).map((c) => c.ScopeId + " " + pageState(c)).join("; "));
  }
  if (!ids.length) out.push("  none");
  else out.push("(pass page for its contexts and artifacts)");
  return cap(out.join("\n"));
}

// ------------------------------------------------------------------ one page: its contexts
async function pageView(s, m, a) {
  const c = await configuredRows(s, m);
  if (c.error) return head(s) + "\n" + c.error;
  const arts = await artifactRows(s, m);
  const used = await call(s, { method: "GET", path: PD + "GetUsedContexts(ModelId='" + key(m.id) + "')" });
  let usedList = [];
  if (used.ok) { try { usedList = JSON.parse(used.body && used.body.value || "[]"); } catch (e) { usedList = []; } }
  const out = [head(s) + " Page " + m.client + " (" + m.id + ")"];
  if (!c.rows.length && !(arts.rows || []).length) {
    out.push("Not configured in any context: it runs on the code.");
    if (used.ok && usedList.length) out.push("contexts IFS knows it in: " + usedList.join(", "));
    out.push("(commands: true shows what its commands run; access: true who can use it)");
    return out.join("\n");
  }
  const x = c.rows[0] || {};
  if (x.ProjectionName || x.PageType) out.push("  " + [x.PageType, x.ProjectionName && "projection " + x.ProjectionName, x.Description].filter(Boolean).join(", "));
  const scopes = [...new Set(c.rows.map((r) => r.ScopeId).concat((arts.rows || []).map((r) => r.ScopeId)))].sort((p, r2) => (p === "global" ? -1 : r2 === "global" ? 1 : String(p).localeCompare(String(r2))));
  out.push("configured in " + scopes.length + " context" + (scopes.length === 1 ? "" : "s") + ":");
  for (const sc of scopes) {
    const pr = c.rows.find((r) => r.ScopeId === sc);
    const ar = (arts.rows || []).filter((r) => r.ScopeId === sc);
    const ps = await publishStatus(s, m, sc);
    out.push("- " + sc + ": " + (pr ? pageState(pr) : "?") + " - " + ar.length + " artifact" + (ar.length === 1 ? "" : "s") +
      (ps ? (ps.HasUnpublishedNodes ? "; unpublished changes" : "") + (ps.HasPublishedNodes ? "" : "; never published") : ""));
    for (const r of ar.sort((p, r2) => String(p.DataId).localeCompare(String(r2.DataId)))) out.push("    " + r.DataId + "  " + artState(r));
  }
  if (arts.error) out.push("artifacts could not be read: " + arts.error);
  out.push("(context: for what each BEHIND artifact is behind; artifact: one in full; commands, access, compare_context, compare_env)");
  return cap(out.join("\n"));
}

// ------------------------------------------------------------------ one context: its artifacts, and what each is behind
async function contextView(s, m, a) {
  const sc = String(a.context);
  const arts = await artifactRows(s, m, sc);
  if (arts.error) return head(s) + "\n" + arts.error;
  const c = await configuredRows(s, m);
  const pr = (c.rows || []).find((r) => r.ScopeId === sc);
  const out = [head(s) + " Page " + m.client + ", context " + sc + (pr ? " - " + pageState(pr) : "")];
  if (!arts.rows.length) {
    out.push("Nothing is configured in context " + sc + ": " + (sc === "global" ? "the page runs on the code." : "the page runs on the global configuration, or the code."));
    return out.join("\n");
  }
  const ps = await publishStatus(s, m, sc);
  if (ps) out.push("  " + (ps.HasPublishedNodes ? "published" : "never published") + (ps.HasUnpublishedNodes ? "; has unpublished changes (Publish in Page Designer publishes every draft of this context at once)" : "; no unpublished changes"));
  const late = arts.rows.filter(behind);
  let base = null, ref = null;
  if (late.length) {
    base = await readModel(s, m, "baseline", sc);
    ref = await referenceOf(s, m, sc);
  }
  out.push(arts.rows.length + " artifact" + (arts.rows.length === 1 ? "" : "s") + ":");
  for (const r of arts.rows.sort((p, r2) => String(p.DataId).localeCompare(String(r2.DataId)))) {
    out.push("- " + r.DataId + "  " + artState(r));
    if (!behind(r)) continue;
    out.push(...behindLines(r.DataId, base, ref, 8, "    "));
  }
  if (late.length) out.push("", "BEHIND: the configuration is a snapshot, so these changes do not reach users of this context. Mark as resolved in Page Designer only moves the base; merge what is needed into the configuration first.");
  out.push("(artifact: one in full, with what the configuration changes)");
  return cap(out.join("\n"));
}

function behindLines(dataId, base, ref, max, ind) {
  if (base && base.error) return [ind + "its base could not be read: " + base.error];
  if (ref && ref.error) return [ind + "what it is based on now could not be read: " + ref.error];
  const was = findArtifact(base && base.model, dataId), now = findArtifact(ref && ref.model, dataId);
  if (was === undefined && now === undefined) return [ind + "not found in the models to show what changed (compare it in Page Designer)"];
  const d = jdiff(was, now, max);
  if (!d.list.length) return [ind + "its base is the same as " + ref.label + " now: the published copy still has the old base (the draft was rebased) - publishing clears it"];
  return [ind + "changed in " + ref.label + " since it was configured:"].concat(diffLines(d, ind + "  "));
}

// ------------------------------------------------------------------ one artifact in full
async function artifactView(s, m, a) {
  const sc = a.context ? String(a.context) : "global", id = String(a.artifact).trim();
  const arts = await artifactRows(s, m, sc, id, true);
  if (arts.error) return head(s) + "\n" + arts.error;
  const out = [head(s) + " Page " + m.client + ", context " + sc + ", artifact " + id];
  const r = arts.rows[0];
  if (!r) {
    const list = await artifactRows(s, m, sc);
    out.push("Not configured in context " + sc + "." + ((list.rows || []).length ? " Its configured artifacts: " + list.rows.map((x) => x.DataId).join(", ") + "." : ""));
    return out.join("\n");
  }
  out.push("  " + artState(r) + (r.Artifact ? " (" + r.Artifact + ")" : ""));
  const text = String(r.Content || "");
  if (TOO_LARGE.test(text)) { out.push("Its content is over 64,000 characters, which IFS does not return here - compare it in Page Designer."); return out.join("\n"); }
  let content;
  try { content = JSON.parse(text); } catch (e) { out.push("Its content is not JSON; first 2000 characters:", text.slice(0, 2000)); return out.join("\n"); }
  const ref = await referenceOf(s, m, sc);
  if (ref.error) out.push("what it is laid over could not be read: " + ref.error);
  else {
    const was = findArtifact(ref.model, id);
    if (was === undefined) out.push("It is not in " + ref.label + ": the configuration adds it.");
    else {
      const d = jdiff(was, content, 40);
      out.push(d.list.length ? "What the configuration changes, against " + ref.label + ":" : "It is the same as " + ref.label + " - the configuration changes nothing in it.");
      out.push(...diffLines(d, "  "));
    }
  }
  if (behind(r)) {
    const base = await readModel(s, m, "baseline", sc);
    out.push("BEHIND:", ...behindLines(id, base, ref, 40, "  "));
  }
  if (a.content) out.push("content:", JSON.stringify(content, null, 1));
  out.push("(Not yet proven live: matching an artifact to its place in the model - layout.<type>s.<name>.)");
  return cap(out.join("\n"));
}

// ------------------------------------------------------------------ commands: what each one runs
const short = (n) => { const t = String(n || ""); return t.slice(t.lastIndexOf(".") + 1); };
const label = (v) => { const t = String(normT(v) || "").replace(/\s+/g, " ").trim(); return /\$\{|translatesys|\[#\[/.test(t) ? "" : t; };
function stepsOf(exec, proj, out) {
  for (const item of exec || []) {
    if (!item || !item.call) continue;
    const m = item.call.method || "", ar = item.call.args || {};
    if (m === "action" || m === "bulkaction") {
      const rep = /REPORT_ID\u001f([^\u001e]*)/.exec(String((ar.params && ar.params.ReportAttr) || ""));
      out.push(m + " " + (ar.projection || proj ? (ar.projection || proj) + "." : "") + short(ar.name) + (ar.bound ? " (bound)" : "") + (rep ? " report " + rep[1] : ""));
    } else if (m === "function") out.push("function " + (ar.projection || proj ? (ar.projection || proj) + "." : "") + short(String(ar.name || "").split("(")[0]));
    else if (m === "navigate" || m === "bulknavigate") out.push(m + " " + String(ar.url || "").split("?")[0]);
    else if (m === "assistant" || m === "dialog") out.push(m + " " + (ar.name || "") + (ar.client ? " (client " + ar.client + ")" : ""));
    else if (m === "printdialog") out.push("print dialog");
    if (item.result && typeof item.result === "object") for (const k of Object.keys(item.result)) if (Array.isArray(item.result[k])) stepsOf(item.result[k], proj, out);
  }
  return out;
}

async function pageModel(s, m, sc) {
  const pub = await readModel(s, m, "published", sc, true);
  if (pub.model) return { model: pub.model, layer: "published" };
  if (pub.error) return { error: pub.error };
  const o = await readModel(s, m, "original", null, true);
  return o.model ? { model: o.model, layer: "the code (context " + sc + " was never published)" } : { error: o.error || "IFS has no model for " + m.client + "." };
}

function commandList(model) {
  const proj = (model.projection && model.projection.name) || "";
  const cmds = (model.layout && model.layout.commands) || {};
  return Object.keys(cmds).filter((n) => cmds[n] && typeof cmds[n] === "object").map((n) => {
    const c = cmds[n];
    return { name: n, label: label(c.label), entity: c.entity || "", runs: [...new Set(stepsOf(c.execute, proj, []))], enable: c.enableFunction ? short(String(c.enableFunction).split("(")[0]) : "" };
  }).sort((x, y) => x.name.localeCompare(y.name));
}

async function commandsView(s, m, a) {
  const sc = a.context ? String(a.context) : "global";
  const pm = await pageModel(s, m, sc);
  if (pm.error) return head(s) + "\n" + pm.error;
  const f = a.filter ? lc(a.filter) : "";
  const list = commandList(pm.model).filter((c) => !f || lc(c.name + " " + c.label + " " + c.entity + " " + c.runs.join(" ")).indexOf(f) >= 0);
  const proj = (pm.model.projection && pm.model.projection.name) || "";
  const out = [head(s) + " Commands of " + m.client + " in context " + sc + ", from " + pm.layer + (proj ? " (projection " + proj + ")" : "") + ": " + list.length + (f ? " containing \"" + a.filter + "\"" : "")];
  for (const c of list) {
    out.push("- " + c.name + (c.label && c.label !== c.name ? " \"" + c.label + "\"" : "") + (c.entity ? " on " + c.entity : "") + ": " + (c.runs.length ? c.runs.join("; ") : "client steps only"));
    if (c.enable) out.push("    enabled by function " + c.enable);
  }
  return cap(out.join("\n"));
}

// ------------------------------------------------------------------ who can use the page
async function accessView(s, m, a) {
  const sc = a.context ? String(a.context) : "global";
  const c = await configuredRows(s, m);
  let proj = ((c.rows || []).find((r) => r.ScopeId === sc) || (c.rows || [])[0] || {}).ProjectionName || "";
  let model = null;
  if (!proj || a.command) {
    const pm = await pageModel(s, m, sc);
    if (pm.error) return head(s) + "\n" + pm.error;
    model = pm.model;
    proj = proj || (model.projection && model.projection.name) || "";
  }
  if (!proj) return head(s) + "\nThe projection of " + m.client + " could not be told from IFS.";
  const lead = "Page " + m.client + " runs on projection " + proj + ".";
  if (!a.command) {
    const who = a.user || a.permission_set ? await perms.projectionAccess(s, { projection: proj, user: a.user, permission_set: a.permission_set, action: a.action }) : await perms.projectionView(s, { projection: proj, filter: a.filter });
    return lead + "\n" + who;
  }
  if (!a.user && !a.permission_set) return "command needs user or permission_set: whose access to check.";
  const cmd = commandList(model).find((x) => lc(x.name) === lc(a.command) || lc(x.label) === lc(a.command));
  if (!cmd) return head(s) + "\nNo command " + a.command + " on " + m.client + " in context " + sc + " (commands: true lists them).";
  const acts = cmd.runs.filter((x) => /^(bulk)?action /.test(x)).map((x) => { const t = x.replace(/^(bulk)?action /, "").split(" ")[0]; const i = t.lastIndexOf("."); return { projection: i > 0 ? t.slice(0, i) : proj, action: t.slice(i + 1) }; });
  const out = [lead, "Command " + cmd.name + (cmd.label ? " \"" + cmd.label + "\"" : "") + " runs: " + (cmd.runs.join("; ") || "client steps only")];
  if (!acts.length) out.push("It calls no action, so having the projection is enough.", await perms.projectionAccess(s, { projection: proj, user: a.user, permission_set: a.permission_set }));
  for (const x of acts) out.push("", await perms.projectionAccess(s, { projection: x.projection, user: a.user, permission_set: a.permission_set, action: x.action }));
  return cap(out.join("\n"));
}

// ------------------------------------------------------------------ two contexts or environments side by side
async function compareView(hub, s, m, a) {
  const sa = a.context ? String(a.context) : "global";
  const s2 = a.compare_env ? hub.session(a.compare_env) : s;
  const sb = a.compare_context ? String(a.compare_context) : sa;
  if (s2 === s && sb === sa) return "compare_context or compare_env must name another context or environment than " + s.env.name + " · " + sa + ".";
  const A = s.env.name + " · " + sa, B = s2.env.name + " · " + sb;
  const ra = await artifactRows(s, m, sa, a.artifact, true);
  if (ra.error) return head(s) + "\n" + A + ": " + ra.error;
  const rb = await artifactRows(s2, m, sb, a.artifact, true);
  if (rb.error) return head(s) + "\n" + B + ": " + rb.error;
  const ma = new Map(ra.rows.map((r) => [r.DataId, r])), mb = new Map(rb.rows.map((r) => [r.DataId, r]));
  const ids = [...new Set([...ma.keys(), ...mb.keys()])].sort();
  const out = [head(s) + " Page " + m.client + ": " + A + " compared with " + B + " - their configured artifacts" + (a.artifact ? " (" + a.artifact + ")" : "") + ":"];
  if (!ids.length) { out.push("Neither has a configured artifact: both run on " + (sa === "global" && sb === "global" ? "the code" : "the global configuration or the code") + "."); return out.join("\n"); }
  const parse = (r) => { const t = String(r.Content || ""); if (TOO_LARGE.test(t)) return { big: true }; try { return { v: JSON.parse(t) }; } catch (e) { return { bad: true }; } };
  let same = 0;
  for (const id of ids) {
    const x = ma.get(id), y = mb.get(id);
    if (!x || !y) { out.push("- " + id + ": only in " + (x ? A + " (" + artState(x) + ")" : B + " (" + artState(y) + ")") + " - the other runs it from its global configuration or the code"); continue; }
    const px = parse(x), py = parse(y);
    if (px.big || py.big) { out.push("- " + id + ": over 64,000 characters on " + (px.big ? A : B) + ", which IFS does not return here - compare it in Page Designer"); continue; }
    if (px.bad || py.bad) { out.push("- " + id + ": its content on " + (px.bad ? A : B) + " is not JSON"); continue; }
    const d = jdiff(px.v, py.v, a.artifact ? 60 : 6);
    if (!d.list.length) { same++; continue; }
    out.push("- " + id + ": differs (" + A + " " + artState(x) + "; " + B + " " + artState(y) + "):", ...diffLines(d, "    "));
  }
  out.push(same + " the same. Values read " + A + " -> " + B + "." + (a.artifact ? "" : " (artifact: one in full)"));
  return cap(out.join("\n"));
}

// ------------------------------------------------------------------ the tool
async function pageConfig(hub, a) {
  const s = hub.session(a.env);
  if (!a.page) {
    if (a.context || a.artifact || a.commands || a.access || a.compare_context || a.compare_env) return "Give page: the client name, e.g. CustomerOrder (search lists configured pages).";
    return listPages(s, a);
  }
  const m = modelOf(a.page);
  if (!m) return "page is a client name such as CustomerOrder, its model id ClientMetadata.client:CustomerOrder, or an Aurena page/<Client>/<Page> route.";
  if (a.compare_context || a.compare_env) return compareView(hub, s, m, a);
  if (a.commands) return commandsView(s, m, a);
  if (a.access || a.user || a.permission_set || a.command) return accessView(s, m, a);
  if (a.artifact) return artifactView(s, m, a);
  if (a.context) return contextView(s, m, a);
  return pageView(s, m, a);
}

module.exports = { pageConfig, jdiff, findArtifact, modelOf };
