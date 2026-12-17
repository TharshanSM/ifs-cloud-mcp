"use strict";
// Calls to an IFS Cloud environment's projections, as the signed-in person.
// Only paths under
// /main/ifsapplications/projection/v1/ on that environment's own host,
// Accept: application/json, If-Match: * on PATCH/PUT/DELETE, and one retry on
// IFS's MI_MODIFIED_ERROR ("Cached Service metadata is outdated").
// One other base is allowed, by name: Lobby Designer's calls on Aurena's web
// server (base "lobby"), which take the same bearer token (checked on DEV,
// 2026-12-12).

const { checkHost } = require("./hosts");
const { Session, PROJECTION_PATH, DEFAULT_CLIENT, DEFAULT_PORT } = require("./auth");

const TIMEOUT_MS = 90000;
const BASES = { projection: PROJECTION_PATH, lobby: "/main/ifsapplications/web/server/lobby/page/" };
const SHOWN = { projection: "", lobby: "web/server/lobby/page/" };

// config.json "environments": { "CFG": { "host": "<customer>-cfg.ifs.cloud" } }
// Optional per environment: clientId (default IFS_Cloud_MCP), port (default
// 47823), scope, realm, read_only (its writes stay dry runs), browser (also
// for every environment at the top of config.json; see browserSetting),
// allow_prod (a PROD host, to read). PROD is refused here, before anything is
// sent, unless allow_prod - and then call() sends it reads only.
class Hub {
  constructor(cfg, io) {
    this.cfg = (cfg && cfg.environments) || {};
    this.browser = cfg && cfg.browser;
    this.io = io || {};
    this.sessions = {};
  }

  names() { return Object.keys(this.cfg); }

  // Accepts the configured name in any case.
  resolve(name) {
    const names = this.names();
    if (!names.length) throw new Error("No IFS environments are configured. Add them to config.json, e.g. \"environments\": { \"CFG\": { \"host\": \"<customer>-cfg.ifs.cloud\" } }, or set IFS_ENVIRONMENTS=<customer>-cfg.ifs.cloud - ifs_env_setup says how.");
    if (!name) {
      if (names.length === 1) return names[0];
      throw new Error("Name the environment: " + names.join(", ") + ".");
    }
    const hit = names.find((n) => n.toLowerCase() === String(name).toLowerCase());
    if (!hit) throw new Error("No environment " + name + ". Configured: " + names.join(", ") + ".");
    return hit;
  }

  session(name) {
    const n = this.resolve(name);
    if (this.sessions[n]) return this.sessions[n];
    const e = this.cfg[n] || {};
    const chk = checkHost(e.host, { allowProd: e.allow_prod === true });
    if (chk.error) throw new Error(n + ": " + chk.error);
    const prod = chk.env.id === "prod";
    const env = {
      name: n,
      host: chk.host,
      label: chk.env.label,
      origin: this.io.originFor ? this.io.originFor(n) : "https://" + chk.host,
      clientId: e.clientId || DEFAULT_CLIENT,
      port: e.port != null ? e.port : DEFAULT_PORT,
      scope: e.scope,
      realm: e.realm,
      readOnly: prod || e.read_only === true || e.readOnly === true,
      prod,
      browser: browserSetting(n, e.browser !== undefined ? e.browser : this.browser),
    };
    this.sessions[n] = new Session(env, this.io);
    return this.sessions[n];
  }
}

// The browser a sign-in opens: left out or "default", the system's default
// browser (null); "none", none - the sign-in hands back its address at once;
// a program, or [program, its arguments...] - e.g. Chrome with the profile
// the person uses IFS in. The address is added after the arguments.
function browserSetting(n, b) {
  if (b == null || b === "" || b === "default") return null;
  if (b === "none" || b === false) return "none";
  if (typeof b === "string") return [b];
  if (Array.isArray(b) && b.length && b.every((x) => typeof x === "string" && x)) return b.slice();
  throw new Error(n + ": browser in config.json is \"none\", a program, or [program, its arguments...] - e.g. [\"C:/Program Files/Google/Chrome/Application/chrome.exe\", \"--profile-directory=Profile 1\"].");
}

// What PROD may be sent besides reads: the saves of the user's own scratch
// Quick Report, which queries run through (tools.js scratchId and saveSql) -
// creating it once (stage, save, clean up the staging row), and its SQL.
function prodAllows(session, method, base, path, req) {
  if (method === "GET") return true;
  if (!req.scratch || base !== "projection") return false;
  if (method === "POST" && path === "QuickReportHandling.svc/QuickReportVirtualSet") return !!req.body && /^IFS MCP Scratch\b/.test(String(req.body.Description || "")) && req.body.QrType === "SQLStatement";
  if (method === "POST") return /^QuickReportHandling\.svc\/(SaveNewAction|QuickReportVirtualSet\(Objkey='[^'\/]*'\)\/IfsApp\.QuickReportHandling\.QuickReportVirtual_CleanupVirtualEntity)$/.test(path);
  const id = /^QuickReportHandling\.svc\/QuickReportSet\(QuickReportId=(\d+)\)$/.exec(path);
  return method === "PATCH" && !!id && id[1] === String(session.scratch) && !!req.body && Object.keys(req.body).join() === "SqlExpression";
}

// One call. req: { method, path, body, headers, raw, base, scratch }
async function call(session, req) {
  const method = (req.method || "GET").toUpperCase();
  const baseName = req.base || "projection";
  if (!BASES[baseName]) throw new Error("No base " + JSON.stringify(req.base) + ".");
  const path = String(req.path || "").replace(/^\/+/, "");
  if (!path || /^[a-z]+:/i.test(path) || /(^|\/)\.\.(\/|$)/.test(path)) throw new Error("Give a projection path such as CustomerHandling.svc/CustomerSet, not " + JSON.stringify(req.path) + ".");
  if (session.env.prod && !prodAllows(session, method, baseName, path, req)) {
    throw new Error(session.env.name + " is production (PROD), which ifs-cloud-mcp only reads: it did not send " + method + " " + SHOWN[baseName] + path.split("?")[0] + ".");
  }
  const url = session.env.origin + BASES[baseName] + path;
  const once = async (retried) => {
    const token = await session.token();
    const headers = Object.assign({ Authorization: "Bearer " + token, Accept: "application/json" }, req.headers || {});
    if (/^(PATCH|PUT|DELETE)$/.test(method) && !Object.keys(headers).some((k) => k.toLowerCase() === "if-match")) headers["If-Match"] = "*";
    const opt = { method, headers, redirect: "manual" };
    if (req.body != null && method !== "GET") {
      opt.body = typeof req.body === "string" ? req.body : JSON.stringify(req.body);
      if (!headers["Content-Type"]) headers["Content-Type"] = "application/json";
    }
    if (typeof AbortSignal !== "undefined" && AbortSignal.timeout) opt.signal = AbortSignal.timeout(TIMEOUT_MS);
    const started = Date.now();
    let res;
    try { res = await session.io.fetch(url, opt); }
    catch (e) { throw new Error(method + " " + SHOWN[baseName] + path.split("?")[0] + " got no answer from " + session.env.host + ": " + (e.name === "TimeoutError" ? "timed out after " + TIMEOUT_MS / 1000 + " s" : (e.cause && e.cause.message) || e.message) + "."); }
    const text = await res.text();
    let body = text;
    if (!req.raw) { try { body = text ? JSON.parse(text) : null; } catch (e) { body = text; } }
    const out = { status: res.status, ok: res.ok, body, text, ms: Date.now() - started, method, path, base: baseName, headers: res.headers };
    if (!retried && !res.ok) {
      const code = body && body.error && body.error.code;
      if (code === "MI_MODIFIED_ERROR") return once(true);
      // A token the server no longer accepts: renew once, then give up.
      if (res.status === 401 && session.tok) { session.tok.exp = 0; return once(true); }
    }
    return out;
  };
  return once(false);
}

const projectionOf = (path) => (/^([A-Za-z0-9_]+)\.svc/.exec(path) || [])[1] || "";

// What went wrong, in words. A JSON OData error is IFS's own; a branded HTML
// page is the gateway in front of it, which no projection grant changes
// (an HTML body is the gateway's, so it never means a missing grant).
function errText(r) {
  const b = r.body;
  let msg = "";
  if (b && typeof b === "object" && b.error) {
    const e = b.error;
    msg = (e.message && (e.message.value || e.message)) || e.code || "";
    const det = Array.isArray(e.details) ? e.details.map((d) => d.message).filter(Boolean) : [];
    if (det.length) msg += " | " + det.join(" | ");
    if (e.code && msg.indexOf(e.code) < 0) msg = e.code + ": " + msg;
  } else if (/^\s*<(!doctype|html)/i.test(r.text || "")) {
    msg = "the gateway answered with an HTML page (not IFS's own error), so no projection grant changes it";
  } else msg = String(r.text || "").slice(0, 400);
  const lobby = r.base === "lobby";
  const p = lobby ? "" : projectionOf(r.path);
  const denied = (r.status === 401 || r.status === 403) && !/HTML page/.test(msg);
  const hint = denied && p ? " Your user needs projection " + p + " granted through a permission set."
    : denied && lobby ? " Designing lobbies needs Lobby Designer access; a data source also needs system privilege LOBBY DATASOURCE DESIGNER." : "";
  return "HTTP " + r.status + " on " + r.method + " " + (SHOWN[r.base] || "") + r.path.split("?")[0] + (msg ? ": " + msg : "") + "." + hint;
}

// OData literals.
const q = (v) => "'" + String(v == null ? "" : v).replace(/'/g, "''") + "'";
const key = (v) => encodeURIComponent(String(v == null ? "" : v).replace(/'/g, "''"));
const filter = (expr) => "$filter=" + encodeURIComponent(expr);

module.exports = { Hub, call, errText, q, key, filter, projectionOf, SHOWN };
