"use strict";
// Which IFS Cloud environments this server may sign in to. Two places, both
// optional; the environment variable wins for a name both give:
//
//   config.json - the file IFS_CLOUD_MCP_CONFIG names, else the first of
//   config.json next to server.js and .ifs-cloud-mcp/config.json in the user's
//   home folder (where it survives an update of a plugin or extension):
//     { "environments": { "CFG": { "host": "<customer>-cfg.ifs.cloud" } } }
//     Optional per environment: clientId, port, scope, realm, and read_only
//     (true: its writes stay dry runs, whatever apply says).
//
//   IFS_ENVIRONMENTS, for an MCP client's settings without a file: hosts,
//   comma-separated, each named by its suffix (acme-cfg.ifs.cloud is CFG,
//   acme-dev1.ifs.cloud DEV1) or as NAME=host:
//     <customer>-cfg.ifs.cloud,<customer>-uat.ifs.cloud
//
//   IFS_READ_ONLY: names of environments whose writes stay dry runs
//   (UAT,CFG), or * for all of them.
//
// PROD is refused later, before anything is sent (hosts.js).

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

// { environments, file } - throws on a config.json that is not JSON.
// opts.home (tests): the user's home folder.
function loadConfig(env, opts) {
  env = env || process.env;
  const home = (opts && opts.home) || os.homedir();
  const named = env.IFS_CLOUD_MCP_CONFIG && !unset(env.IFS_CLOUD_MCP_CONFIG);
  const file = named ? path.resolve(env.IFS_CLOUD_MCP_CONFIG)
    : [path.join(HOME, "config.json"), path.join(home, ".ifs-cloud-mcp", "config.json")].find((p) => fs.existsSync(p)) || path.join(HOME, "config.json");
  let environments = {};
  let used = null;
  if (fs.existsSync(file)) {
    let cfg;
    try { cfg = JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, "")); }
    catch (e) { throw new Error(file + " is not valid JSON: " + e.message); }
    environments = Object.assign({}, cfg.environments || {});
    used = file;
  } else if (named) {
    throw new Error("IFS_CLOUD_MCP_CONFIG names " + file + ", which does not exist.");
  }
  Object.assign(environments, parseEnvVar(env.IFS_ENVIRONMENTS));
  for (const name of parseReadOnly(env.IFS_READ_ONLY, Object.keys(environments))) environments[name] = Object.assign({}, environments[name], { read_only: true });
  return { environments, file: used };
}

// IFS_READ_ONLY: configured names (any case), or * for every environment.
function parseReadOnly(text, names) {
  const out = [];
  if (unset(text)) return out;
  for (const part of String(text || "").split(/[;,\s]+/)) {
    if (!part) continue;
    if (part === "*") { out.push(...names); continue; }
    const hit = names.find((n) => n.toLowerCase() === part.toLowerCase());
    if (!hit) throw new Error("IFS_READ_ONLY names " + part + ", which is not a configured environment" + (names.length ? " (configured: " + names.join(", ") + ")" : "") + ".");
    out.push(hit);
  }
  return out;
}

const USER_CONFIG = path.join("~", ".ifs-cloud-mcp", "config.json");
module.exports = { loadConfig, parseEnvVar, parseReadOnly, HOME, USER_CONFIG };
