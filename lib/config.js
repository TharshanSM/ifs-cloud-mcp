"use strict";
// Which IFS Cloud environments this server may sign in to. Two places, both
// optional; the environment variable wins for a name both give:
//
//   config.json next to server.js (or the file IFS_CLOUD_MCP_CONFIG names):
//     { "environments": { "CFG": { "host": "<customer>-cfg.ifs.cloud" } } }
//     Optional per environment: clientId, port, scope, realm.
//
//   IFS_ENVIRONMENTS, for an MCP client's settings without a file: hosts,
//   comma-separated, each named by its suffix (acme-cfg.ifs.cloud is CFG,
//   acme-dev1.ifs.cloud DEV1) or as NAME=host:
//     <customer>-cfg.ifs.cloud,<customer>-uat.ifs.cloud
//
// PROD is refused later, before anything is sent (hosts.js).

const fs = require("fs");
const path = require("path");
const { envFromHost } = require("./hosts");

const HOME = path.resolve(__dirname, "..");

function parseEnvVar(text) {
  const out = {};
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
function loadConfig(env) {
  env = env || process.env;
  const file = env.IFS_CLOUD_MCP_CONFIG ? path.resolve(env.IFS_CLOUD_MCP_CONFIG) : path.join(HOME, "config.json");
  let environments = {};
  let used = null;
  if (fs.existsSync(file)) {
    let cfg;
    try { cfg = JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, "")); }
    catch (e) { throw new Error(file + " is not valid JSON: " + e.message); }
    environments = Object.assign({}, cfg.environments || {});
    used = file;
  } else if (env.IFS_CLOUD_MCP_CONFIG) {
    throw new Error("IFS_CLOUD_MCP_CONFIG names " + file + ", which does not exist.");
  }
  Object.assign(environments, parseEnvVar(env.IFS_ENVIRONMENTS));
  return { environments, file: used };
}

module.exports = { loadConfig, parseEnvVar, HOME };
