#!/usr/bin/env node
"use strict";
// node setup.js - sets ifs-cloud-mcp up for Claude Desktop's chats, so nobody
// has to edit a JSON file by hand. It asks for the IFS host names, writes them
// to .ifs-cloud-mcp/config.json in the home folder, and adds this server to
// Claude Desktop's own configuration (claude_desktop_config.json) - keeping
// everything else in both files, and a copy of each file as it was.
//
//   node setup.js                 asks for everything
//   node setup.js --hosts acme-cfg.ifs.cloud,acme-uat.ifs.cloud --yes
//
// Also: --allow-prod PROD (a production host may be read - only read),
// --desktop-config <file> and --config <file> (other places for the two files).
// Run it again any time: it adds new environments and points Claude Desktop at
// this folder again (after moving it, say).

const fs = require("fs");
const os = require("os");
const path = require("path");
const readline = require("readline");
const { parseEnvVar } = require("./lib/config");
const { envFromHost } = require("./lib/hosts");

const SERVER = path.join(__dirname, "server.js");
const NAME = "ifs-cloud";   // the server's name in Claude Desktop, as in the README

function options(argv) {
  const o = { yes: false, allowProd: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], next = () => { if (i + 1 >= argv.length) throw new Error(a + " needs a value."); return argv[++i]; };
    if (a === "--yes" || a === "-y") o.yes = true;
    else if (a === "--hosts") o.hosts = next();
    else if (a === "--allow-prod") o.allowProd = next().split(/[,;\s]+/).filter(Boolean).map((x) => x.toUpperCase());
    else if (a === "--desktop-config") o.desktop = path.resolve(next());
    else if (a === "--config") o.config = path.resolve(next());
    else if (a === "--help" || a === "-h") o.help = true;
    else throw new Error("Unknown option " + a + " - node setup.js --help lists them.");
  }
  return o;
}

// Where Claude Desktop keeps its configuration; null when it was never opened.
function desktopConfigPath(env, home) {
  if (process.platform === "win32") {
    const roaming = path.join(env.APPDATA || path.join(home, "AppData", "Roaming"), "Claude");
    if (fs.existsSync(roaming)) return path.join(roaming, "claude_desktop_config.json");
    // the Microsoft Store build keeps it in its package's folder
    const pk = path.join(env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "Packages");
    const hit = fs.existsSync(pk) && fs.readdirSync(pk).find((d) => /^Claude_/i.test(d) && fs.existsSync(path.join(pk, d, "LocalCache", "Roaming", "Claude")));
    return hit ? path.join(pk, hit, "LocalCache", "Roaming", "Claude", "claude_desktop_config.json") : null;
  }
  const dir = process.platform === "darwin" ? path.join(home, "Library", "Application Support", "Claude")
    : path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "Claude");
  return fs.existsSync(dir) ? path.join(dir, "claude_desktop_config.json") : null;
}

// A JSON file as an object ({} when it is not there); throws on one that is
// not valid JSON, naming it - nothing is changed then.
function readJson(file) {
  if (!fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  if (!text.trim()) return {};
  let v;
  try { v = JSON.parse(text); } catch (e) { throw new Error(file + " is not valid JSON (" + e.message + "). Fix it or move it away, then run node setup.js again - nothing was changed."); }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(file + " does not hold a JSON object - nothing was changed.");
  return v;
}

const stamp = () => new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);

// Writes the file, first keeping a copy of what was there. The copy's name.
function writeJson(file, value) {
  let copy = null;
  if (fs.existsSync(file)) { copy = file + ".before-setup-" + stamp(); fs.copyFileSync(file, copy); }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
  return copy;
}

async function main() {
  const o = options(process.argv.slice(2));
  if (o.help) {
    console.log(fs.readFileSync(__filename, "utf8").split("\n").slice(2, 16).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
    return;
  }
  const major = Number(process.versions.node.split(".")[0]);
  if (major < 20) throw new Error("Node.js 20 or later is needed (this is " + process.versions.node + "). Install it (on Windows: winget install OpenJS.NodeJS.LTS) and run node setup.js again.");

  let rl = null;
  const ask = async (q) => {
    if (!rl) rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    return new Promise((ok) => rl.question(q, (a) => ok(a.trim())));
  };
  const yes = async (q) => /^y(es)?$/i.test(await ask(q + " [y/N] "));
  const interactive = !o.yes;
  if (interactive && !process.stdin.isTTY) throw new Error("Run node setup.js in a terminal to be asked - or give everything: --hosts <host names> --yes.");

  try {
    console.log("Setting up ifs-cloud-mcp for Claude Desktop, from " + __dirname + "\n");
    const home = os.homedir();
    const desktop = o.desktop || desktopConfigPath(process.env, home);
    if (!desktop) throw new Error("Claude Desktop's settings folder is not there yet. Open Claude Desktop once, quit it (system tray > Quit), and run node setup.js again.");
    const cfgFile = o.config || path.join(home, ".ifs-cloud-mcp", "config.json");

    // read both first: a broken file stops everything before anything is written
    const desk = readJson(desktop);
    const cfg = readJson(cfgFile);

    // the environments
    let hostText = o.hosts;
    if (!hostText) {
      const have = Object.keys(cfg.environments || {});
      if (have.length) console.log("Already set up: " + have.map((n) => n + " (" + (cfg.environments[n].host || "?") + ")").join(", ") + ".");
      hostText = await ask("Your IFS host names, comma-separated (e.g. acme-cfg.ifs.cloud, acme-uat.ifs.cloud)" + (have.length ? ", or Enter to keep these" : "") + ":\n> ");
      if (!hostText && !have.length) throw new Error("No host names given - nothing was changed.");
    }
    const found = parseEnvVar(hostText || "");
    const envs = Object.assign({}, cfg.environments || {});
    const skipped = [];
    for (const [name, e] of Object.entries(found)) {
      const kind = envFromHost(e.host);
      if (!kind) throw new Error(e.host + " is not an IFS Cloud host (*.ifs.cloud) - nothing was changed.");
      const entry = Object.assign({}, envs[name], { host: e.host });
      if (kind.id === "prod") {
        let allow = o.allowProd.indexOf(name.toUpperCase()) >= 0;
        if (!allow && interactive) {
          console.log("\n" + e.host + " is PRODUCTION. ifs-cloud-mcp can only read it: queries and lookups as you, with your own IFS permissions -\n" +
            "nothing that changes IFS runs there. Queries run through a Quick Report of your own, saved there once.\n" +
            "What is read goes to the AI model: allow it only with the customer's agreement.");
          allow = await yes("Allow reading " + name + "?");
        }
        if (!allow) { skipped.push(name + " (" + e.host + ", production - left out; to read it: --allow-prod " + name + ")"); continue; }
        entry.allow_prod = true;
      }
      envs[name] = entry;
    }
    if (!Object.keys(envs).length) throw new Error("No environment to set up - nothing was changed." + (skipped.length ? " Left out: " + skipped.join("; ") : ""));

    // Claude Desktop must not be running: it writes its file back on quitting
    if (interactive) {
      console.log("\nClaude Desktop must be quit first - right-click its icon in the system tray (Windows) or menu bar (Mac) and choose Quit.\n" +
        "Closing its window leaves it running, and it would write its settings back over this change.");
      if (!(await yes("Is Claude Desktop quit?"))) throw new Error("Quit Claude Desktop, then run node setup.js again - nothing was changed.");
    }

    const servers = desk.mcpServers && typeof desk.mcpServers === "object" && !Array.isArray(desk.mcpServers) ? desk.mcpServers : {};
    const before = servers[NAME] ? JSON.stringify(servers[NAME]) : null;
    servers[NAME] = Object.assign({}, servers[NAME], { command: process.execPath, args: [SERVER] });
    desk.mcpServers = servers;

    const cfgCopy = writeJson(cfgFile, Object.assign({}, cfg, { environments: envs }));
    const deskCopy = writeJson(desktop, desk);

    const out = [
      "",
      "Done.",
      "  Environments, in " + cfgFile + ":",
      ...Object.keys(envs).map((n) => "    " + n + "  " + envs[n].host + (envs[n].allow_prod ? "  (production, read only)" : "") + (envs[n].read_only ? "  (read-only)" : "")),
      ...(skipped.length ? ["  Left out: " + skipped.join("; ")] : []),
      "  Claude Desktop, in " + desktop + ":",
      "    \"" + NAME + "\" " + (before ? "now runs" : "added, running") + " " + process.execPath + " " + SERVER,
      ...[cfgCopy, deskCopy].filter(Boolean).map((c) => "  The file as it was: " + c),
      "",
      "Next:",
      "  1. Each environment needs the IFS_Cloud_MCP sign-in client once - the README's step 1 (someone with IAM rights).",
      "  2. Open Claude Desktop, start a new chat and ask: Which IFS environments can you reach?",
      "  Keep this folder where it is; Claude Desktop runs the server from it. Moved it? Run node setup.js again.",
    ];
    console.log(out.join("\n"));
  } finally {
    if (rl) rl.close();
  }
}

if (require.main === module) {
  main().catch((e) => { console.error("\n" + (e && e.message || e)); process.exitCode = 1; });
}

module.exports = { desktopConfigPath, readJson, options };
