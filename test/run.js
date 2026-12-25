#!/usr/bin/env node
"use strict";
// node test/run.js - the config, every live and admin tool against a stub IFS
// Cloud on 127.0.0.1 (test/live.js, describe.js, access.js, secrets.js), the
// source tools against made-up source (test/source.js, check.js, client.js),
// then MCP over stdio to server.js - with the default tools, and with every
// group and two add-ons. Every name and value in the tests is made up; nothing
// reaches a real environment.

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
const { loadConfig, parseEnvVar, parseReadOnly, parseTools } = require(path.join(HOME, "lib/config"));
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
// PROD to read: allow_prod in config.json, or IFS_ALLOW_PROD naming it
c = loadConfig({ IFS_CLOUD_MCP_CONFIG: cfgFile, IFS_ENVIRONMENTS: "acme.ifs.cloud", IFS_ALLOW_PROD: "prod" });
ok(c.environments.PROD.allow_prod === true && !c.environments.CFG.allow_prod, "config: IFS_ALLOW_PROD marks the named environment only", JSON.stringify(c.environments));
err = "";
try { loadConfig({ IFS_CLOUD_MCP_CONFIG: cfgFile, IFS_ENVIRONMENTS: "", IFS_ALLOW_PROD: "PRD" }); } catch (e) { err = e.message; }
has(err, "IFS_ALLOW_PROD names PRD, which is not a configured environment", "config: an unknown IFS_ALLOW_PROD name is refused");
c = loadConfig({ IFS_ENVIRONMENTS: "${user_config.environments}", IFS_ALLOW_PROD: "${user_config.allow_prod}", IFS_CLOUD_MCP_CONFIG: "${user_config.config}" }, { home: path.join(tmp, "nobody") });
ok(!Object.values(c.environments).some((e) => e.allow_prod), "config: an unfilled allow_prod setting allows nothing");
// the groups of tools
ok(parseTools(undefined, false).join() === "live" && parseTools("", true).join() === "live,source", "tools: live by default, and source too when releases are set");
ok(parseTools("all").join() === "live,admin,source" && parseTools(["Admin", "live"]).join() === "live,admin" && parseTools("source").join() === "source", "tools: all, a list in any case and order, or one group", parseTools(["Admin", "live"]).join());
err = "";
try { parseTools("live,reports"); } catch (e) { err = e.message; }
has(err, "tools: reports is not a group of tools - name some of live, admin, source, or all.", "tools: an unknown group is refused, not ignored");
c = loadConfig({ IFS_CLOUD_MCP_CONFIG: cfgFile, IFS_TOOLS: "live, admin" });
ok(c.tools.join() === "live,admin" && c.releases === null && c.addOns.length === 0, "tools: IFS_TOOLS names the groups", JSON.stringify(c.tools));

// ---------------------------------------------------------------- MCP over stdio
function mcp(lines, env) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(HOME, "server.js")], { env: Object.assign({}, process.env, env) });
    let out = "", errOut = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (errOut += d));
    p.on("close", () => resolve(Object.assign(out.split("\n").filter(Boolean).map((l) => JSON.parse(l)), { stderr: errOut })));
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
  // CHANGELOG.md: its newest section is this version (dated once it is released - the release workflow checks that)
  const firstSection = (/^## (\S+) — /m.exec(fs.readFileSync(path.join(HOME, "CHANGELOG.md"), "utf8")) || [])[1];
  ok(firstSection === pkg.version, "CHANGELOG.md starts with this version's changes", firstSection + " vs " + pkg.version);
  ok(man.tools.map((x) => x.name).join() === tl.map((x) => x.name).join(), "manifest.json lists the server's tools, in order", man.tools.map((x) => x.name).join());
  // every module server.js loads, followed through its requires, is packed into the extension
  const packed = new Set(require(path.join(HOME, "scripts/pack-mcpb.js")).FILES);
  const needed = new Set(), todo = ["server.js"];
  while (todo.length) {
    const f = todo.pop();
    if (needed.has(f)) continue;
    needed.add(f);
    const text = fs.readFileSync(path.join(HOME, f), "utf8");
    for (const mm of text.matchAll(/require\("(\.{1,2}\/[^"]+)"\)/g)) todo.push(path.posix.normalize(path.posix.join(path.posix.dirname(f), mm[1] + (mm[1].endsWith(".js") || mm[1].endsWith(".json") ? "" : ".js"))));
  }
  const missing = [...needed].filter((f) => !packed.has(f));
  ok(needed.size > 20 && !missing.length, "the extension packs every module the server loads", needed.size + " modules; missing: " + missing.join(", "));
  ok(man.server.entry_point === "server.js" && man.server.mcp_config.args.join() === "${__dirname}/server.js" && man.server.mcp_config.env.IFS_ENVIRONMENTS === "${user_config.environments}" && man.user_config.environments.required === true, "manifest.json starts server.js with the environments setting");
  ok(man.server.mcp_config.env.IFS_ALLOW_PROD === "${user_config.allow_prod}" && man.user_config.allow_prod && man.user_config.allow_prod.required === false, "manifest.json passes the optional production-to-read setting");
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
}).then(async () => {
  // ---- the source tools, then every group and two add-ons over stdio
  const S = require("./source")(ok, has, lacks);
  await require("./check")(ok, has, lacks, S.s);
  require("./client")(ok, has, lacks, S.s, S.FIX);
  fs.writeFileSync(path.join(S.tmp, "addon-good.js"), [
    "module.exports = { instructions: \"ifs_test_echo answers with what it is given.\", tools: [",
    "  { name: \"ifs_test_echo\", description: \"Echo\", inputSchema: { type: \"object\", properties: { text: { type: \"string\" } } }, annotations: { readOnlyHint: true },",
    "    run: (ctx, a) => \"echo \" + a.text + \" / \" + ctx.config.my_setting + \" / \" + ctx.hub.names().join() + \" / \" + typeof ctx.lib.client.call },",
    "  { name: \"ifs_env_sql\", description: \"taken\", inputSchema: { type: \"object\" }, run: () => \"no\" },",
    "  { name: \"Bad Name\", description: \"x\", inputSchema: { type: \"object\" }, run: () => \"no\" },",
    "  { name: \"ifs_test_fail\", description: \"Fails\", inputSchema: { type: \"object\", properties: {} }, run: async () => { throw new Error(\"failed on purpose\"); } },",
    "] };",
  ].join("\n"));
  fs.writeFileSync(path.join(S.tmp, "addon-broken.js"), "throw new Error(\"broken on purpose\");");
  const allCfg = path.join(S.tmp, "all.json");
  fs.writeFileSync(allCfg, JSON.stringify({ default: "test", indexDir: path.join(S.tmp, "index"), releases: { test: { Core: path.join(S.FIX, "core"), Cust: path.join(S.FIX, "cust") } },
    environments: { CFG: { host: "acme-cfg.ifs.cloud" } }, tools: "all", add_ons: ["addon-good.js", "addon-broken.js"], my_setting: "from config.json" }));
  const m = await mcp([
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "ifs_method", arguments: { name: "Widget_Order_API.Set_Released" } } },
    { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "ifs_entity", arguments: { name: "WidgetOrder", release: "nope" } } },
    { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "ifs_check", arguments: {} } },
    { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "ifs_test_echo", arguments: { text: "hi" } } },
    { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "ifs_test_fail", arguments: {} } },
    { jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "ifs_env_permissions", arguments: { env: "CFG", projection: "x" } } },
  ], { IFS_CLOUD_MCP_CONFIG: allCfg, IFS_ENVIRONMENTS: "", IFS_TOOLS: "" });
  const by = {};
  for (const x of m) by[x.id] = x;
  const all = by[2].result.tools;
  ok(all.map((x) => x.name).join() === "ifs_env_status,ifs_env_setup,ifs_env_login,ifs_env_check,ifs_env_get,ifs_env_sql,ifs_env_export_csv,ifs_env_describe,ifs_env_navigator,ifs_env_events,ifs_env_custom_fields," +
    "ifs_env_create_event,ifs_env_set_action,ifs_env_remove_event,ifs_env_create_custom_field,ifs_env_publish_custom_fields,ifs_env_remove_custom_field,ifs_env_quick_report,ifs_env_lobby," +
    "ifs_env_acp,ifs_env_workflows,ifs_env_permissions,ifs_env_page_config," +
    "ifs_search,ifs_entity,ifs_method,ifs_package,ifs_enumeration,ifs_projection,ifs_callers,ifs_report,ifs_client,ifs_layout,ifs_grep,ifs_check," +
    "ifs_test_echo,ifs_test_fail", "every group: live, admin, source, then the add-ons' tools", all.map((x) => x.name).join());
  const ann = (n) => (all.find((x) => x.name === n) || {}).annotations || {};
  ok(ann("ifs_env_permissions").destructiveHint === true && all.find((x) => x.name === "ifs_env_permissions").inputSchema.properties.apply && ann("ifs_env_page_config").readOnlyHint === true && ann("ifs_env_acp").readOnlyHint === true,
    "admin: permissions is a write that can revoke, and takes apply; the others read");
  ok(all.filter((x) => x.name.indexOf("ifs_env_") !== 0 && x.name.indexOf("ifs_test_") !== 0).every((x) => x.annotations.readOnlyHint === true) && ann("ifs_entity").openWorldHint === false && ann("ifs_check").openWorldHint === true,
    "source: every tool reads; only ifs_check reaches an environment");
  const ins2 = by[1].result.instructions;
  has(ins2, "Exact facts from the IFS Cloud source checkout (release test)", "instructions describe the source tools and name the release");
  has(ins2, "What the environment itself has (custom fields, the customer's own objects) is in ifs_env_describe", "with the source, describe is for what the environment adds");
  lacks(ins2, "There is no IFS source here", "and no longer says there is no source");
  has(ins2, "ifs_env_permissions says who can use what", "instructions describe the admin tools");
  has(ins2, "ifs_test_echo answers with what it is given.", "an add-on's instructions are included");
  ok(by[3].result.isError === false && by[3].result.content[0].text.indexOf("PROCEDURE Set_Released") >= 0, "a source tool answers from the index", JSON.stringify(by[3]).slice(0, 300));
  ok(by[4].result.isError === true && /Unknown release nope/.test(by[4].result.content[0].text), "an unknown release is a tool error");
  ok(by[5].result.isError === true && /path is required/.test(by[5].result.content[0].text), "ifs_check without a path is a tool error", JSON.stringify(by[5]));
  ok(by[6].result.content[0].text === "echo hi / from config.json / CFG / function", "an add-on's tool runs with the config, the environments and the server's modules", by[6].result.content[0].text);
  ok(by[7].result.isError === true && by[7].result.content[0].text === "Error: failed on purpose", "an add-on's error is a tool error", JSON.stringify(by[7]));
  ok(by[8].result.isError === true && !/Unknown tool/.test(JSON.stringify(by[8])), "an admin tool is offered (it tries to sign in)", JSON.stringify(by[8]).slice(0, 200));
  has(m.stderr, "addon-broken.js not loaded: broken on purpose", "an add-on that cannot load is reported, and the rest still load");
  has(m.stderr, "tool ifs_env_sql left out: that name is taken", "an add-on cannot take a name that is in use");
  has(m.stderr, "tool Bad Name left out: a name is lowercase letters, digits and _.", "an add-on's tool needs a plain name");
  const src0 = await mcp([{ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ifs_entity", arguments: { name: "X" } } }], { IFS_CLOUD_MCP_CONFIG: cfgFile, IFS_ENVIRONMENTS: "", IFS_TOOLS: "source" });
  has(src0[0].result.content[0].text, "No IFS source is configured: name a release's folders in config.json \"releases\"", "the source tools without releases say what to set");
  fs.rmSync(S.tmp, { recursive: true, force: true });

  // ---- node setup.js: Claude Desktop set up without editing JSON by hand (only made-up files here)
  {
    const { execFileSync } = require("child_process");
    const sd = fs.mkdtempSync(path.join(os.tmpdir(), "ifs-cloud-mcp-setup-"));
    const desk = path.join(sd, "claude_desktop_config.json"), cfg = path.join(sd, "home", ".ifs-cloud-mcp", "config.json");
    const setup = (...a) => {
      try { return { code: 0, out: execFileSync(process.execPath, [path.join(HOME, "setup.js"), "--desktop-config", desk, "--config", cfg, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) }; }
      catch (e) { return { code: e.status, out: (e.stdout || "") + (e.stderr || "") }; }
    };
    const json = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
    const backups = () => fs.readdirSync(sd).concat(fs.existsSync(path.dirname(cfg)) ? fs.readdirSync(path.dirname(cfg)) : []).filter((f) => /\.before-setup-/.test(f));
    fs.writeFileSync(desk, "\uFEFF" + JSON.stringify({ preferences: { sidebar: true }, mcpServers: { other: { command: "x", args: ["y"] } } }));
    let s = setup("--hosts", "acme-cfg.ifs.cloud, acme-uat.ifs.cloud", "--yes");
    ok(s.code === 0, "setup: runs with --hosts and --yes", s.out);
    let d = json(desk), c = json(cfg);
    ok(d.preferences.sidebar === true && d.mcpServers.other.command === "x", "setup: Claude Desktop's other settings and servers stay", JSON.stringify(d));
    ok(d.mcpServers["ifs-cloud"].command === process.execPath && d.mcpServers["ifs-cloud"].args.join() === path.join(HOME, "server.js"), "setup: Claude Desktop runs this folder's server.js with this Node", JSON.stringify(d.mcpServers["ifs-cloud"]));
    ok(c.environments.CFG.host === "acme-cfg.ifs.cloud" && c.environments.UAT.host === "acme-uat.ifs.cloud", "setup: the environments are named by their suffix", JSON.stringify(c));
    ok(backups().length === 1, "setup: Claude Desktop's file as it was is kept", backups().join());
    has(s.out, "Which IFS environments can you reach?", "setup: says what to do next");
    // again: keeps what config.json has, adds, and leaves PROD out unless allowed
    c.tools = ["live"]; c.environments.UAT.read_only = true; fs.writeFileSync(cfg, JSON.stringify(c));
    s = setup("--hosts", "acme-dev1.ifs.cloud,acme.ifs.cloud", "--yes");
    c = json(cfg);
    ok(s.code === 0 && c.environments.DEV1.host === "acme-dev1.ifs.cloud" && c.environments.UAT.read_only === true && c.tools.join() === "live" && !c.environments.PROD,
      "setup: run again, it adds environments, keeps the rest, and leaves production out", JSON.stringify(c));
    has(s.out, "Left out: PROD (acme.ifs.cloud, production - left out; to read it: --allow-prod PROD)", "setup: says production was left out, and how to allow it");
    s = setup("--hosts", "acme.ifs.cloud", "--allow-prod", "prod", "--yes");
    c = json(cfg);
    ok(s.code === 0 && c.environments.PROD.allow_prod === true && c.environments.CFG, "setup: --allow-prod adds production, to read", JSON.stringify(c));
    // refusals change nothing
    const snap = () => fs.readFileSync(desk, "utf8") + fs.readFileSync(cfg, "utf8") + backups().length;
    let was = snap();
    s = setup("--hosts", "example.com", "--yes");
    ok(s.code === 1 && /example\.com is not an IFS Cloud host/.test(s.out) && snap() === was, "setup: a host that is not IFS Cloud changes nothing", s.out);
    fs.writeFileSync(desk, "{ \"mcpServers\": { ");
    was = snap();
    s = setup("--hosts", "acme-cfg.ifs.cloud", "--yes");
    ok(s.code === 1 && /is not valid JSON/.test(s.out) && /nothing was changed/.test(s.out) && snap() === was, "setup: a broken Claude Desktop file is reported, and nothing is changed", s.out);
    s = setup("--hosts", "acme-cfg.ifs.cloud");
    ok(s.code === 1 && /Run node setup\.js in a terminal to be asked/.test(s.out) && snap() === was, "setup: without a terminal it asks for --yes instead of waiting", s.out);
    fs.rmSync(sd, { recursive: true, force: true });
  }
}).then(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
}, (e) => { console.log("CRASH " + (e && e.stack || e)); process.exit(1); });
