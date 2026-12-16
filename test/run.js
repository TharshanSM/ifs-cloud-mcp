#!/usr/bin/env node
"use strict";
// node test/run.js - the config, every tool against a stub IFS Cloud on
// 127.0.0.1 (test/live.js, test/describe.js), then MCP over stdio to
// server.js. Every name and value in the tests is made up; nothing reaches a
// real environment.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const HOME = path.resolve(__dirname, "..");
let pass = 0, fail = 0;
function ok(cond, what, got) {
  if (cond) { pass++; return; }
  fail++;
  console.log("FAIL " + what + (got !== undefined ? "\n     got: " + String(got).slice(0, 600).replace(/\n/g, "\n          ") : ""));
}
const has = (text, s, what) => ok(String(text).indexOf(s) >= 0, what + " - expected " + JSON.stringify(s), text);
const lacks = (text, s, what) => ok(String(text).indexOf(s) < 0, what + " - did not expect " + JSON.stringify(s), text);

// ---------------------------------------------------------------- config
const { loadConfig, parseEnvVar, parseReadOnly } = require(path.join(HOME, "lib/config"));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ifs-cloud-mcp-test-"));
const cfgFile = path.join(tmp, "config.json");
fs.writeFileSync(cfgFile, JSON.stringify({ environments: { CFG: { host: "acme-cfg.ifs.cloud", port: 47900 }, LIVE: { host: "acme.ifs.cloud" } } }));
let c = loadConfig({ IFS_CLOUD_MCP_CONFIG: cfgFile, IFS_ENVIRONMENTS: "acme-uat.ifs.cloud,CFG=acme-cfg2.ifs.cloud" });
ok(c.file === cfgFile && Object.keys(c.environments).join() === "CFG,LIVE,UAT", "config: the file and the variable together", JSON.stringify(c));
ok(c.environments.CFG.host === "acme-cfg2.ifs.cloud" && c.environments.UAT.host === "acme-uat.ifs.cloud", "config: the variable wins for a name both give");
ok(JSON.stringify(parseEnvVar("a-dev1.ifs.cloud; TEST=a-test.ifs.cloud")) === '{"DEV1":{"host":"a-dev1.ifs.cloud"},"TEST":{"host":"a-test.ifs.cloud"}}', "config: a bare host is named by its suffix; ; and spaces separate too");
let dup = "";
try { parseEnvVar("a-cfg.ifs.cloud,b-cfg.ifs.cloud"); } catch (e) { dup = e.message; }
has(dup, "two hosts would both be CFG - name them, e.g. ACME_CFG=b-cfg.ifs.cloud", "config: two hosts with one name are refused");
let err = "";
try { parseEnvVar("CFG=https://a-cfg.ifs.cloud/main"); } catch (e) { err = e.message; }
has(err, "is not a host such as acme-cfg.ifs.cloud", "config: a URL in the variable is refused");
err = "";
try { loadConfig({ IFS_CLOUD_MCP_CONFIG: path.join(tmp, "nope.json") }); } catch (e) { err = e.message; }
has(err, "which does not exist", "config: a named file that is missing");
fs.writeFileSync(path.join(tmp, "bad.json"), "{ not json");
err = "";
try { loadConfig({ IFS_CLOUD_MCP_CONFIG: path.join(tmp, "bad.json") }); } catch (e) { err = e.message; }
has(err, "is not valid JSON", "config: a broken file");
ok(Object.keys(loadConfig({ IFS_CLOUD_MCP_CONFIG: "", IFS_ENVIRONMENTS: "a-cfg.ifs.cloud" }).environments).indexOf("CFG") >= 0, "config: the variable alone is enough");
// the home folder's .ifs-cloud-mcp/config.json, when no other file is named or next to server.js
const homeDir = path.join(tmp, "home");
fs.mkdirSync(path.join(homeDir, ".ifs-cloud-mcp"), { recursive: true });
fs.writeFileSync(path.join(homeDir, ".ifs-cloud-mcp", "config.json"), JSON.stringify({ environments: { UAT: { host: "acme-uat.ifs.cloud", read_only: true } } }));
if (!fs.existsSync(path.join(HOME, "config.json"))) {
  c = loadConfig({}, { home: homeDir });
  ok(c.file === path.join(homeDir, ".ifs-cloud-mcp", "config.json") && c.environments.UAT.read_only === true, "config: the home folder's .ifs-cloud-mcp/config.json is read", JSON.stringify(c));
}
c = loadConfig({ IFS_ENVIRONMENTS: "${user_config.environments}", IFS_READ_ONLY: "${user_config.read_only}", IFS_CLOUD_MCP_CONFIG: "${user_config.config}" }, { home: path.join(tmp, "nobody") });
ok(Object.keys(c.environments).length === 0 || c.file === path.join(HOME, "config.json"), "config: settings an MCP client left unfilled count as empty", JSON.stringify(c));
// read-only environments: IFS_READ_ONLY names them (any case), or * for all
c = loadConfig({ IFS_CLOUD_MCP_CONFIG: cfgFile, IFS_ENVIRONMENTS: "acme-uat.ifs.cloud", IFS_READ_ONLY: "uat" });
ok(c.environments.UAT.read_only === true && !c.environments.CFG.read_only, "config: IFS_READ_ONLY marks the named environment only", JSON.stringify(c.environments));
ok(parseReadOnly("*", ["CFG", "UAT"]).join() === "CFG,UAT" && parseReadOnly("", ["CFG"]).length === 0, "config: * is every environment, nothing is none");
err = "";
try { loadConfig({ IFS_CLOUD_MCP_CONFIG: cfgFile, IFS_ENVIRONMENTS: "", IFS_READ_ONLY: "PRD" }); } catch (e) { err = e.message; }
has(err, "IFS_READ_ONLY names PRD, which is not a configured environment (configured: CFG, LIVE)", "config: an unknown read-only name is refused, not ignored");

// ---------------------------------------------------------------- MCP over stdio
function mcp(lines, env) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(HOME, "server.js")], { env: Object.assign({}, process.env, env) });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.on("close", () => resolve(out.split("\n").filter(Boolean).map((l) => JSON.parse(l))));
    for (const l of lines) p.stdin.write((typeof l === "string" ? l : JSON.stringify(l)) + "\n");
    p.stdin.end();
  });
}

require("./live")(ok, has, lacks).then(() => mcp([
  { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } },
  { jsonrpc: "2.0", method: "notifications/initialized" },
  { jsonrpc: "2.0", id: 2, method: "tools/list" },
  { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "ifs_env_status", arguments: {} } },
  { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "ifs_env_get", arguments: { env: "live", path: "X.svc/Y" } } },
  { jsonrpc: "2.0", id: 5, method: "ping" },
  { jsonrpc: "2.0", id: 6, method: "resources/list" },
  "not json",
  { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "ifs_entity", arguments: {} } },
  { jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "ifs_env_setup", arguments: { env: "CFG" } } },
  { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "ifs_env_describe", arguments: { env: "CFG", name: "x'" } } },
], { IFS_CLOUD_MCP_CONFIG: cfgFile, IFS_ENVIRONMENTS: "" })).then((msgs) => {
  const byId = {};
  for (const m of msgs) byId[m.id] = m;
  ok(msgs.length === 10, "one reply per request, none for the notification", msgs.length);
  ok(byId[1] && byId[1].result.protocolVersion === "2025-06-18" && byId[1].result.serverInfo.name === "ifs-cloud-mcp", "initialize", JSON.stringify(byId[1]));
  const ins = byId[1].result.instructions;
  has(ins, "(CFG, LIVE)", "instructions name the environments");
  has(ins, "look every LU, view, table and column name up with ifs_env_describe", "instructions send names to the dictionary");
  has(ins, "Writes are dry runs unless apply is true", "instructions: dry runs first");
  has(ins, "run ifs_env_check: it says which tools work with that environment's IFS release", "instructions: check an environment first");
  const tl = byId[2].result.tools;
  ok(tl.map((t) => t.name).join() === "ifs_env_status,ifs_env_setup,ifs_env_login,ifs_env_check,ifs_env_get,ifs_env_sql,ifs_env_export_csv,ifs_env_describe,ifs_env_navigator,ifs_env_events,ifs_env_custom_fields," +
    "ifs_env_create_event,ifs_env_set_action,ifs_env_remove_event,ifs_env_create_custom_field,ifs_env_publish_custom_fields,ifs_env_remove_custom_field,ifs_env_quick_report,ifs_env_lobby", "tools/list: only this server's tools", tl.map((t) => t.name).join());
  const ifsWrites = tl.filter((t) => t.annotations.readOnlyHint === false && t.name !== "ifs_env_export_csv");
  ok(ifsWrites.map((t) => t.name).join() === "ifs_env_create_event,ifs_env_set_action,ifs_env_remove_event,ifs_env_create_custom_field,ifs_env_publish_custom_fields,ifs_env_remove_custom_field,ifs_env_quick_report,ifs_env_lobby", "the eight writes to IFS are marked as writes");
  ok(ifsWrites.every((t) => t.inputSchema.properties.apply), "every write to IFS takes apply");
  const exp = tl.find((t) => t.name === "ifs_env_export_csv");
  ok(exp && exp.annotations.readOnlyHint === false && exp.annotations.destructiveHint === true && exp.inputSchema.required.join() === "sql,csv_file", "the CSV export is marked as writing (a file on this PC, which overwrite can replace)", JSON.stringify(exp && exp.annotations));
  ok(tl.filter((t) => t.annotations.destructiveHint === true).map((t) => t.name).join() === "ifs_env_export_csv,ifs_env_remove_event,ifs_env_remove_custom_field,ifs_env_quick_report,ifs_env_lobby", "only the export and the tools that can delete are destructive");
  ok(tl.find((t) => t.name === "ifs_env_navigator").annotations.readOnlyHint === true, "the navigator search is read-only");
  // the packages: Claude Desktop's manifest and the Claude Code plugin say what the server is
  const pkg = JSON.parse(fs.readFileSync(path.join(HOME, "package.json"), "utf8"));
  const man = JSON.parse(fs.readFileSync(path.join(HOME, "manifest.json"), "utf8"));
  const plug = JSON.parse(fs.readFileSync(path.join(HOME, ".claude-plugin", "plugin.json"), "utf8"));
  const market = JSON.parse(fs.readFileSync(path.join(HOME, ".claude-plugin", "marketplace.json"), "utf8"));
  ok(byId[1].result.serverInfo.version === pkg.version && man.version === pkg.version && plug.version === pkg.version, "one version everywhere: server, package.json, manifest.json, plugin.json", [byId[1].result.serverInfo.version, pkg.version, man.version, plug.version].join(" "));
  ok(man.tools.map((x) => x.name).join() === tl.map((x) => x.name).join(), "manifest.json lists the server's tools, in order", man.tools.map((x) => x.name).join());
  ok(man.server.entry_point === "server.js" && man.server.mcp_config.args.join() === "${__dirname}/server.js" && man.server.mcp_config.env.IFS_ENVIRONMENTS === "${user_config.environments}" && man.user_config.environments.required === true, "manifest.json starts server.js with the environments setting");
  // a path, not the servers themselves: plugin uploads accept only that form
  const plugServers = typeof plug.mcpServers === "string" ? JSON.parse(fs.readFileSync(path.join(HOME, plug.mcpServers), "utf8")).mcpServers : null;
  ok(plugServers && plugServers["ifs-cloud"].args.join() === "${CLAUDE_PLUGIN_ROOT}/server.js" && market.plugins[0].name === plug.name && market.plugins[0].source === "./", "the plugin names its server file (.mcp.json), which starts server.js, and the marketplace offers it", JSON.stringify(plug.mcpServers));
  ok(tl.every((t) => t.inputSchema && t.inputSchema.type === "object" && t.description && t.inputSchema.properties.env !== undefined || t.name === "ifs_env_status"), "every tool has a schema, a description and env");
  ok(tl.every((t) => !/ifs_entity|ifs_projection|ifs_method/.test(t.description)), "no tool points at the source tools this server lacks");
  has(byId[3].result.content[0].text, "LIVE  LIVE: acme.ifs.cloud is PRODUCTION", "status over stdio shows the PROD refusal");
  ok(byId[4].result.isError === true && /PRODUCTION/.test(byId[4].result.content[0].text), "a call on PROD is a tool error", JSON.stringify(byId[4]));
  ok(byId[5] && JSON.stringify(byId[5].result) === "{}", "ping");
  ok(byId[6] && byId[6].error.code === -32601, "unknown method");
  ok(byId[null] && byId[null].error.code === -32700, "parse error");
  ok(byId[7] && byId[7].error.code === -32602, "a source tool is not here");
  const setup = byId[8].result.content[0].text;
  has(setup, "Solution Manager > Access Control > Identity and Access Manager > IAM Clients > New", "setup: the IAM Clients page");
  has(setup, "Redirect URIs: http://127.0.0.1:47900/callback", "setup: the configured port in the redirect");
  has(setup, "IFS_ENVIRONMENTS=acme-cfg.ifs.cloud (several: comma-separated", "setup: the variable form");
  lacks(setup, "REST tab", "setup needs no other tool");
  has(byId[9].result.content[0].text, "name is an LU", "describe checks its name before signing in");
  return mcp([{ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "1999-01-01" } }, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "ifs_env_status", arguments: {} } }],
    { IFS_CLOUD_MCP_CONFIG: path.join(tmp, "none.json"), IFS_ENVIRONMENTS: "" }).then((m2) => {
    ok(m2[0].result.protocolVersion === "2025-11-25", "unknown protocol version gets the newest", JSON.stringify(m2[0]));
    has(m2[1].result.content[0].text, "No IFS environments are configured", "a missing config file still starts the server, and says what to do");
  });
}).then(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
}, (e) => { console.log("CRASH " + (e && e.stack || e)); process.exit(1); });
