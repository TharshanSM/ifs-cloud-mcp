"use strict";
// Add-ons: more tools from files on this PC, named in config.json:
//   "add_ons": ["C:/Tools/my-tools/index.js"]   (a path relative to config.json is fine)
// Each file is a Node module that exports
//   { instructions: "one or two sentences for the assistant (optional)",
//     tools: [{ name, description, inputSchema, annotations, run(ctx, args) }] }
// run returns the answer's text (or a promise of it); a thrown error becomes a
// tool error. ctx is { hub, config, lib }: the signed-in environments
// (hub.session(name)), the whole config.json as read, and this server's own
// modules (auth, client, tools) for an add-on that calls IFS itself.
// An add-on runs with the same rights as this server - name only files you
// trust. A file that cannot be loaded, or a tool whose name is taken or not
// a plain name, is reported on stderr and left out; the rest still load.

const path = require("path");

const NAME_RE = /^[a-z][a-z0-9_]{0,63}$/;

function loadAddOns(cfg, taken, hub, log) {
  const tools = [], instructions = [];
  const names = new Set(taken);
  const base = cfg.file ? path.dirname(cfg.file) : process.cwd();
  const ctx = {
    hub,
    config: cfg.raw || {},
    lib: { auth: require("./auth"), client: require("./client"), tools: require("./tools") },
  };
  for (const entry of cfg.addOns || []) {
    const file = path.resolve(base, String(entry));
    let mod;
    try { mod = require(file); } catch (e) { log("add-on " + file + " not loaded: " + (e && e.message || e)); continue; }
    if (!mod || !Array.isArray(mod.tools)) { log("add-on " + file + " not loaded: it exports no tools array."); continue; }
    let count = 0;
    for (const t of mod.tools) {
      const what = "add-on " + file + ": tool " + (t && t.name);
      if (!t || !NAME_RE.test(String(t.name))) { log(what + " left out: a name is lowercase letters, digits and _."); continue; }
      if (names.has(t.name)) { log(what + " left out: that name is taken."); continue; }
      if (typeof t.run !== "function" || !t.inputSchema || t.inputSchema.type !== "object" || !t.description) { log(what + " left out: it needs description, an object inputSchema and run."); continue; }
      names.add(t.name);
      count++;
      tools.push({ name: t.name, description: String(t.description), inputSchema: t.inputSchema, annotations: t.annotations, group: "add-on", run: (h, a) => t.run(ctx, a) });
    }
    if (count && mod.instructions) instructions.push(String(mod.instructions));
  }
  return { tools, instructions };
}

module.exports = { loadAddOns };
