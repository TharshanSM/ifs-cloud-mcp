"use strict";
// Which IFS Cloud environments this server may sign in to. Two places, both
// optional; the environment variable wins for a name both give:
//
//   config.json - the file IFS_CLOUD_MCP_CONFIG names, else the first of
//   config.json next to server.js and .ifs-cloud-mcp/config.json in the user's
//   home folder (where it survives an update of a plugin or extension):
//     { "environments": { "CFG": { "host": "<customer>-cfg.ifs.cloud" } } }
//     Optional per environment: clientId, port, scope, realm, read_only
//     (true: its writes stay dry runs, whatever apply says), browser ("none",
//     or [program, arguments...]: which browser a sign-in opens; at the top of
//     the file, for every environment), and allow_prod (true: a PROD host -
//     <customer>.ifs.cloud - may be read; nothing that changes IFS runs there).
//
//   IFS_ENVIRONMENTS, for an MCP client's settings without a file: hosts,
//   comma-separated, each named by its suffix (acme-cfg.ifs.cloud is CFG,
//   acme-dev1.ifs.cloud DEV1) or as NAME=host:
//     <customer>-cfg.ifs.cloud,<customer>-uat.ifs.cloud
//
//   IFS_READ_ONLY: names of environments whose writes stay dry runs
//   (UAT,CFG), or * for all of them.
//
//   IFS_ALLOW_PROD: names of PROD environments that may be read (PROD), or *
//   - the same as allow_prod.
//
// Also in config.json, all optional:
//   "tools": the groups of tools to offer - "live" (the default), "admin"
//     (ACPs, workflows, permissions, page configurations), "source" (the IFS
//     source tools; on by itself when "releases" is set), or "all". Or
//     IFS_TOOLS=live,admin.
//   "releases": { "25.1.3": { "Core": "<folder>", "Cust": "<folder>" } } - an
//     IFS source checkout per release, for the source tools; "default" names
//     the release they use when none is asked for; "indexDir" is where
//     scripts/build-index.js writes their index (default: index, next to
//     config.json).
//   "add_ons": [".../my-tools.js"] - more tools, from files on this PC (see
//     lib/addons.js); the rest of the file is theirs to read.
//
// PROD is refused later, before anything is sent (hosts.js), unless allowed.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { envFromHost } = require("./hosts");

const HOME = path.resolve(__dirname, "..");

// A value an MCP client left unfilled, such as Claude Desktop's
// ${user_config.read_only} for an optional setting, counts as empty.
const unset = (text) => /^\s*\$\{[^}]*\}\s*$/.test(String(text || ""));

function parseEnvVar(text) {
  const out = {};
  if (unset(text)) return out;
  for (const part of String(text || "").split(/[;,\s]+/)) {
    if (!part) continue;
    const m = /^(?:([A-Za-z][A-Za-z0-9_-]{0,31})=)?([A-Za-z0-9.-]+)$/.exec(part);
    if (!m) throw new Error("IFS_ENVIRONMENTS: \"" + part + "\" is not a host such as acme-cfg.ifs.cloud (or NAME=host).");
    const e = envFromHost(m[2]);
    const name = m[1] || (e ? e.label : m[2]);
    if (out[name]) throw new Error("IFS_ENVIRONMENTS: two hosts would both be " + name + " - name them, e.g. ACME_" + name + "=" + m[2] + ".");
    out[name] = { host: m[2] };
  }
  return out;
}

// { environments, file, browser, tools, releases, default, indexDir, addOns,
// raw } - throws on a config.json that is not JSON, or a tools setting that
// names no group.
// opts.home (tests): the user's home folder.
function loadConfig(env, opts) {
  env = env || process.env;
  const home = (opts && opts.home) || os.homedir();
  const named = env.IFS_CLOUD_MCP_CONFIG && !unset(env.IFS_CLOUD_MCP_CONFIG);
  const file = named ? path.resolve(env.IFS_CLOUD_MCP_CONFIG)
    : [path.join(HOME, "config.json"), path.join(home, ".ifs-cloud-mcp", "config.json")].find((p) => fs.existsSync(p)) || path.join(HOME, "config.json");
  let environments = {};
  let used = null, raw = {};
  if (fs.existsSync(file)) {
    let cfg;
    try { cfg = JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, "")); }
    catch (e) { throw new Error(file + " is not valid JSON: " + e.message); }
    environments = Object.assign({}, cfg.environments || {});
    raw = cfg && typeof cfg === "object" ? cfg : {};
    used = file;
  } else if (named) {
    throw new Error("IFS_CLOUD_MCP_CONFIG names " + file + ", which does not exist.");
  }
  Object.assign(environments, parseEnvVar(env.IFS_ENVIRONMENTS));
  for (const name of parseReadOnly(env.IFS_READ_ONLY, Object.keys(environments))) environments[name] = Object.assign({}, environments[name], { read_only: true });
  for (const name of parseNames("IFS_ALLOW_PROD", env.IFS_ALLOW_PROD, Object.keys(environments))) environments[name] = Object.assign({}, environments[name], { allow_prod: true });
  const releases = raw.releases && typeof raw.releases === "object" && Object.keys(raw.releases).length ? raw.releases : null;
  const toolsSet = env.IFS_TOOLS && !unset(env.IFS_TOOLS) ? env.IFS_TOOLS : raw.tools;
  return {
    environments, file: used, browser: raw.browser,
    tools: parseTools(toolsSet, !!releases),
    releases, default: releases ? raw.default || Object.keys(releases)[0] : null,
    indexDir: path.resolve(used ? path.dirname(used) : path.join(home, ".ifs-cloud-mcp"), raw.indexDir || "index"),
    addOns: Array.isArray(raw.add_ons) ? raw.add_ons : raw.add_ons ? [raw.add_ons] : [],
    raw,
  };
}

// The groups of tools to offer. Left out: live, and source when releases are
// set. "all": every group.
const GROUPS = ["live", "admin", "source"];
function parseTools(value, hasSource) {
  if (value == null || value === "") return hasSource ? ["live", "source"] : ["live"];
  const list = (Array.isArray(value) ? value : String(value).split(/[;,\s]+/)).map((x) => String(x).trim().toLowerCase()).filter(Boolean);
  if (list.indexOf("all") >= 0) return GROUPS.slice();
  const bad = list.filter((x) => GROUPS.indexOf(x) < 0);
  if (bad.length || !list.length) throw new Error("tools: " + (bad.join(", ") || "nothing") + " is not a group of tools - name some of " + GROUPS.join(", ") + ", or all.");
  return GROUPS.filter((g) => list.indexOf(g) >= 0);
}

// IFS_READ_ONLY (IFS_ALLOW_PROD): configured names (any case), or * for every
// environment.
function parseReadOnly(text, names) { return parseNames("IFS_READ_ONLY", text, names); }
function parseNames(setting, text, names) {
  const out = [];
  if (unset(text)) return out;
  for (const part of String(text || "").split(/[;,\s]+/)) {
    if (!part) continue;
    if (part === "*") { out.push(...names); continue; }
    const hit = names.find((n) => n.toLowerCase() === part.toLowerCase());
    if (!hit) throw new Error(setting + " names " + part + ", which is not a configured environment" + (names.length ? " (configured: " + names.join(", ") + ")" : "") + ".");
    out.push(hit);
  }
  return out;
}

const USER_CONFIG = path.join("~", ".ifs-cloud-mcp", "config.json");
module.exports = { loadConfig, parseEnvVar, parseReadOnly, parseTools, GROUPS, HOME, USER_CONFIG };
