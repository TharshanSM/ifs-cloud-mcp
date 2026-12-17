"use strict";
// Which IFS Cloud environment a host is, and whether ifs-cloud-mcp may talk
// to it:
// <customer>-<env>.ifs.cloud, with a known suffix (a number after it stays in
// the label: dev1 is DEV1); a bare <customer>.ifs.cloud is PROD; a multi-level
// host (<customer>-<env>.build.ifs.cloud) is the build platform, never PROD.
//
// PROD (and a host it cannot identify, which counts as PROD) is refused unless
// its environment allows it (allow_prod in config.json, or IFS_ALLOW_PROD) -
// and then it is only read: every tool that changes IFS refuses it, and
// client.js sends it nothing but reads (and the saves of the user's own
// scratch Quick Report that queries run through).

const ENV_LABELS = {
  cfg: "CFG", uat: "UAT", dev: "DEV", acc: "ACC", fix: "FIX",
  test: "TEST", demo: "DEMO", trn: "TRN", sandbox: "SANDBOX",
};

function envFromHost(host) {
  host = String(host || "").toLowerCase();
  if (!/\.ifs\.cloud$/.test(host)) return null;
  const labels = host.slice(0, -".ifs.cloud".length).split(".");
  const sub = labels[0];
  const isBuild = labels.length > 1;
  const dash = sub.lastIndexOf("-");
  if (dash !== -1) {
    const suffix = sub.slice(dash + 1);
    const base = suffix.replace(/\d+$/, "");
    if (ENV_LABELS[base]) return { id: base, label: suffix.toUpperCase() };
  }
  return isBuild ? { id: "dev", label: "DEV" } : { id: "prod", label: "PROD" };
}

// { env } when it may connect, { error } when it may not. opts.allowProd: the
// environment allows PROD, to read.
function checkHost(host, opts) {
  const h = String(host || "").trim().toLowerCase();
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(h)) {
    return { error: "\"" + host + "\" is not a host name. Give it as <customer>-<env>.ifs.cloud, without https:// or a path." };
  }
  const env = envFromHost(h);
  if (!env) return { error: h + " is not an IFS Cloud host (*.ifs.cloud)." };
  if (env.id === "prod" && !(opts && opts.allowProd)) return { error: h + " is PRODUCTION. ifs-cloud-mcp connects to PROD only if you allow it in config.json (\"allow_prod\": true on that environment), and then only reads it - ifs_env_setup says how." };
  return { host: h, env };
}

module.exports = { envFromHost, checkHost, ENV_LABELS };
