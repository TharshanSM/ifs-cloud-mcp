"use strict";
// Signing in to one IFS Cloud environment as the person at this PC: OAuth
// authorization code + PKCE (no secret), the browser for the login, and a
// listener on 127.0.0.1 for the redirect (a loopback redirect, RFC 8252) - so
// it needs its own public IAM client whose redirect URI is that address (see
// setupText). Tokens live in this process's memory only: a new Claude session
// signs in again, which is instant while the browser still has an IFS session.

const http = require("http");
const crypto = require("crypto");
const { spawn } = require("child_process");

const PROJECTION_PATH = "/main/ifsapplications/projection/v1/";
const DEFAULT_CLIENT = "IFS_Cloud_MCP";
const DEFAULT_PORT = 47823;
const CALLBACK = "/callback";
// What IFS's own gateway asks for in its WWW-Authenticate header.
const DEFAULT_SCOPE = "openid microprofile-jwt";
const FIRST_WAIT_MS = 15000;     // the call that starts a login waits this long, then hands back the sign-in address
const WAIT_MS = 120000;          // a later call waits this long for the same login
const LISTEN_MS = 10 * 60000;    // how long the listener stays up for a slow login
const RETRY_MS = 1500;           // IFS did not answer when asked for its sign-in: asked once more after this
const LINGER_MS = 120000;        // after the login, a reload of the callback page still gets an answer

const b64url = (buf) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function decodeJwt(t) {
  try { return JSON.parse(Buffer.from(String(t).split(".")[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")); }
  catch (e) { return null; }
}

function redirectUri(port) { return "http://127.0.0.1:" + port + CALLBACK; }

// The listener of the last finished login keeps answering for a while, so that a
// reload of the "Signed in" tab (or a browser loading it twice) is not met by
// "127.0.0.1 refused to connect". Every environment shares the port, so a new
// login closes it first. It is unref'd: it never keeps a process alive.
let lingering = null;
function stopListener(server) {
  if (lingering === server) lingering = null;
  try { server.close(); } catch (e) { /* closed */ }
  try { if (server.closeAllConnections) server.closeAllConnections(); } catch (e) { /* closed */ }
}
function linger(server, ms) {
  if (lingering && lingering !== server) stopListener(lingering);
  lingering = server;
  try { server.unref(); } catch (e) { /* closed */ }
  const t = setTimeout(() => stopListener(server), ms);
  if (t.unref) t.unref();
}

// What to create once per environment so this flow can sign in. A public
// client (PKCE, no secret) - IFS's CreateClient takes only the struct, and
// RedirectUris is ONE comma-separated string.
function clientStruct(clientId, port) {
  return {
    ClientId: clientId,
    Description: "ifs-cloud-mcp: local MCP server for AI assistants (public PKCE client)",
    Enabled: true,
    Type: "CustomClient",
    PublicClient: true,
    ServiceAccountsEnabled: false,
    DirectAccessGrantsEnabled: false,
    RedirectUris: redirectUri(port),
  };
}

// program: null for the default browser, or [program, ...arguments] from the
// environment's browser setting (e.g. a browser profile); the address goes last.
// No shell either way, so the &s in the address are not read as command
// separators (rundll32 hands it to the default browser on Windows). A program
// that cannot start is reported through onError, never thrown.
function openBrowser(url, program, onError) {
  const cmd = program && program.length ? [program[0], program.slice(1).concat(url)]
    : process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
    : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  const fail = (e) => { if (onError) onError(e); };
  try {
    const child = spawn(cmd[0], cmd[1], { detached: true, stdio: "ignore" });
    child.on("error", fail);
    child.unref();
    return true;
  } catch (e) { fail(e); return false; }
}

class Session {
  // env: { name, host, origin, clientId, port, scope }
  // io (tests only): { fetch, openBrowser, now, waits: { first, next, linger, retry } }
  constructor(env, io) {
    this.env = env;
    this.io = Object.assign({ fetch: (u, o) => fetch(u, o), openBrowser, now: () => Date.now() }, io || {});
    this.waits = Object.assign({ first: FIRST_WAIT_MS, next: WAIT_MS, linger: LINGER_MS, retry: RETRY_MS }, this.io.waits || {});
    this.oidc = null;     // { realm, issuer, authUrl, tokenUrl }
    this.tok = null;      // { access, refresh, exp, user, claims }
    this.pending = null;  // a login in progress: { promise, url, server, started }
    this.renewing = null; // a renewal in progress, for all calls that need it
  }

  get signedIn() { return !!(this.tok && (this.io.now() < this.tok.exp - 30000 || this.tok.refresh)); }

  // One request of the sign-in: { r, body }, or { busy: why another try may help, off: nothing answered }.
  async ask(url, opts) {
    try { const r = await this.io.fetch(url, opts), body = await r.text(); return { r, body, busy: r.status >= 500 || r.status === 429 ? "HTTP " + r.status : null }; }
    catch (e) { return { busy: e.cause && e.cause.message || e.message, off: true }; }
  }
  // When IFS does not answer, or says that it is busy, it is asked once more.
  async twice(ask) {
    const got = await ask();
    if (!got.busy) return got;
    await new Promise((r) => setTimeout(r, this.waits.retry));
    return ask();
  }

  // The realm, read from the gateway's own 401 and confirmed through Keycloak's
  // discovery document - never built from a guess. Its issuer must be exactly
  // that realm, and both endpoints must be on the same origin.
  async discover() {
    if (this.oidc) return this.oidc;
    const got = await this.twice(() => this.findSignIn());
    if (got.busy) throw new Error((got.off ? "Cannot reach " + this.env.host + ": " + got.busy : this.env.host + " does not give its sign-in details just now: " + got.busy) + " (tried twice). Try again in a minute; if it stays, see whether IFS opens in the browser.");
    if (got.error) throw new Error(got.error);
    return (this.oidc = got.oidc);
  }

  // One try: { oidc }, { error }, or busy as ask() has it.
  async findSignIn() {
    const origin = this.env.origin;
    const gate = await this.ask(origin + PROJECTION_PATH, { redirect: "manual" });
    if (gate.off) return gate;
    const m = /\/(?:auth\/)?realms\/([A-Za-z0-9._-]+)/.exec(gate.r.headers.get("www-authenticate") || "");
    const realm = this.env.realm || (m && m[1]);
    if (!realm) return gate.busy ? gate : { error: this.env.host + " did not name its sign-in realm (HTTP " + gate.r.status + ", no realm in WWW-Authenticate). Set \"realm\" for " + this.env.name + " in config.json." };
    const seen = [];
    let busy = null;
    for (const prefix of ["/auth/realms/", "/realms/"]) {
      const issuer = origin + prefix + realm, page = await this.ask(issuer + "/.well-known/openid-configuration");
      if (page.off) return page;
      const no = (why) => { seen.push(prefix + " " + why); };
      if (page.busy) { busy = busy || page.busy; continue; }
      if (!page.r.ok) { no("HTTP " + page.r.status); continue; }
      let j;
      try { j = JSON.parse(page.body); } catch (e) { no("no sign-in details in the answer"); continue; }
      if (!j || j.issuer !== issuer) { no("details of another realm"); continue; }
      for (const k of ["authorization_endpoint", "token_endpoint"]) {
        let u;
        try { u = new URL(j[k]); } catch (e) { throw new Error("The discovery document's " + k + " is not a URL."); }
        if (u.origin !== origin) throw new Error("The discovery document's " + k + " is on " + u.origin + ", not " + origin + " - refusing it.");
      }
      return { oidc: { realm, issuer, authUrl: j.authorization_endpoint, tokenUrl: j.token_endpoint } };
    }
    if (busy) return { busy };
    return { error: "Realm " + realm + " on " + this.env.host + " has no sign-in details (" + seen.join(", ") + ")." + (this.env.realm ? " Its name comes from \"realm\" for " + this.env.name + " in config.json." : "") };
  }

  // A valid access token, renewing or signing in as needed. A login that the
  // person has not finished in time (FIRST_WAIT_MS for the call that opened
  // it, at once when no browser is opened, WAIT_MS after) throws with the
  // sign-in address; the listener stays up and the next call picks the login up
  // where it is. The browser is opened only when IFS refuses to renew: while it
  // does not answer, the sign-in is kept for the next call.
  async token() {
    const now = this.io.now();
    if (this.tok && now < this.tok.exp - 30000) return this.tok.access;
    if (this.tok && this.tok.refresh) {
      // one renewal for the calls that run side by side: a refresh token may be good for one use
      if (!this.renewing) this.renewing = this.refresh().finally(() => { this.renewing = null; });
      try { await this.renewing; return this.tok.access; } catch (e) { if (e.kept) throw e; this.tok = null; }
    }
    await this.login();
    return this.tok.access;
  }

  async refresh() {
    const o = await this.discover();
    const body = new URLSearchParams({ grant_type: "refresh_token", refresh_token: this.tok.refresh, client_id: this.env.clientId }).toString();
    const got = await this.twice(async () => {
      const a = await this.ask(o.tokenUrl, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body });
      if (!a.busy && a.r.ok) { try { a.json = JSON.parse(a.body); } catch (e) { a.busy = "an answer without a token"; } }
      return a;
    });
    if (got.busy) throw Object.assign(new Error("Cannot renew the sign-in to " + this.env.name + " just now: " + (got.off ? "no answer from " + this.env.host + " (" + got.busy + ")" : got.busy) + ", tried twice. The sign-in is kept: try again in a minute."), { kept: true });
    if (!got.r.ok) throw new Error("Refresh refused (" + got.r.status + ")");
    this.store(got.json);
  }

  store(json) {
    if (!json || !json.access_token) throw new Error("The token answer has no access token.");
    const c = decodeJwt(json.access_token) || {};
    if (c.iss && this.oidc && c.iss !== this.oidc.issuer) throw new Error("The token was issued by " + c.iss + ", not " + this.oidc.issuer + ".");
    if (c.azp && String(c.azp).toLowerCase() !== String(this.env.clientId).toLowerCase()) throw new Error("The token belongs to client " + c.azp + ", not " + this.env.clientId + ".");
    const exp = c.exp ? c.exp * 1000 : this.io.now() + (Number(json.expires_in) || 300) * 1000;
    this.tok = {
      access: json.access_token,
      refresh: json.refresh_token || (this.tok && this.tok.refresh) || null,
      exp,
      user: String(c.preferred_username || c.upn || c.sub || "?"),
      claims: c,
    };
  }

  signOut() { this.tok = null; }

  async login(waitMs) {
    const o = await this.discover();
    if (!this.pending) this.pending = this.startLogin(o, this.env.browser === "none");
    const p = this.pending;
    await p.ready;
    const wait = waitMs != null ? waitMs : p.asked ? this.waits.next : p.quiet ? 0 : this.waits.first;
    p.asked = true;
    let timer;
    const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error("pending"), { pendingLogin: true })), wait); });
    try { await Promise.race([p.promise, timeout]); }
    catch (e) {
      if (e && e.pendingLogin) throw new Error(this.linkText(p));
      throw e;
    } finally { clearTimeout(timer); }
  }

  // The sign-in address, without opening a browser: the one already open, or a
  // new sign-in that opens nothing. For a person whose default browser is not
  // the one they use IFS in.
  async link() {
    const o = await this.discover();
    if (!this.pending) this.pending = this.startLogin(o, true);
    const p = this.pending;
    p.asked = true;
    await p.ready;
    await Promise.race([p.promise, Promise.resolve()]); // a sign-in that could not start says why
    return this.tok && !this.pending ? null : this.linkText(p, true);
  }

  linkText(p, plain) {
    if (p.quiet || plain) {
      return "To sign in to " + this.env.name + ", open this address in the browser where you use IFS (any browser on this PC works), sign in, then say you're done. It works for 10 minutes: " + p.url;
    }
    return "Waiting for the sign-in to " + this.env.name + " in your browser. Finish it there, then ask again. If no browser window opened, or it opened in the wrong browser or profile, open this address in the one where you use IFS: " + p.url +
      (p.openError ? " (The browser could not be started: " + p.openError + ".)" : "");
  }

  startLogin(o, quiet) {
    const verifier = b64url(crypto.randomBytes(32));
    const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
    const state = b64url(crypto.randomBytes(16));
    const self = this;
    const entry = { url: "", server: null, quiet: !!quiet };
    let ready;
    entry.ready = new Promise((r) => { ready = r; }); // the address is known, or the listener failed
    entry.promise = new Promise((resolve, reject) => {
      let done = false;
      const finish = (err, page) => {
        if (done) return;
        done = true;
        clearTimeout(life);
        if (entry.port) linger(server, self.waits.linger); else stopListener(server);
        self.pending = null;
        ready();
        if (err) reject(err); else resolve();
        return page;
      };
      const server = http.createServer(async (req, res) => {
        const u = new URL(req.url, "http://127.0.0.1");
        if (u.pathname !== CALLBACK) { res.writeHead(404); res.end(); return; }
        const answer = (ok, msg) => {
          res.writeHead(ok ? 200 : 400, { "Content-Type": "text/html; charset=utf-8" });
          res.end("<!doctype html><meta charset=utf-8><title>ifs-cloud-mcp</title><body style=\"font:15px Segoe UI,system-ui;padding:40px\"><p>" +
            msg.replace(/&/g, "&amp;").replace(/</g, "&lt;") + "</p><p>You can close this tab.</p>");
        };
        if (u.searchParams.get("state") !== state) { answer(false, "Sign-in refused: the answer does not belong to this sign-in."); return; }
        if (done) {
          // A reload once the login is over: its code was spent, so just say where things stand.
          if (self.tok) answer(true, "Already signed in to " + self.env.name + " as " + self.tok.user + ".");
          else answer(false, "This sign-in is over. Ask your AI assistant to sign in to " + self.env.name + " again.");
          return;
        }
        if (u.searchParams.get("error")) {
          const m = u.searchParams.get("error") + ": " + (u.searchParams.get("error_description") || "");
          answer(false, "Sign-in failed - " + m);
          finish(new Error("Sign-in to " + self.env.name + " failed: " + m + (/redirect/i.test(m) ? " Is " + redirectUri(entry.port) + " a redirect URI of IAM client " + self.env.clientId + "?" : "")));
          return;
        }
        const code = u.searchParams.get("code");
        if (!code) { answer(false, "Sign-in failed: no code came back."); finish(new Error("Sign-in to " + self.env.name + " returned no code.")); return; }
        try {
          const r = await self.io.fetch(o.tokenUrl, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri(entry.port), client_id: self.env.clientId, code_verifier: verifier }).toString(),
          });
          const text = await r.text();
          if (!r.ok) throw new Error("Token exchange failed (" + r.status + "): " + text.slice(0, 300));
          self.store(JSON.parse(text));
          answer(true, "Signed in to " + self.env.name + " as " + self.tok.user + ".");
          finish(null);
        } catch (e) {
          answer(false, "Sign-in failed: " + e.message);
          finish(e);
        }
      });
      const life = setTimeout(() => finish(new Error("The sign-in to " + self.env.name + " was not finished within 10 minutes.")), LISTEN_MS);
      server.on("error", (e) => finish(new Error(e.code === "EADDRINUSE"
        ? "Port " + self.env.port + " is in use - another ifs-cloud-mcp sign-in is open, or another program holds it. Finish or close it and try again."
        : "Cannot listen on 127.0.0.1:" + self.env.port + ": " + e.message)));
      if (lingering) stopListener(lingering);
      server.listen(self.env.port, "127.0.0.1", () => {
        entry.port = server.address().port;
        const a = new URL(o.authUrl);
        a.searchParams.set("client_id", self.env.clientId);
        a.searchParams.set("response_type", "code");
        a.searchParams.set("redirect_uri", redirectUri(entry.port));
        a.searchParams.set("scope", self.env.scope || DEFAULT_SCOPE);
        a.searchParams.set("code_challenge", challenge);
        a.searchParams.set("code_challenge_method", "S256");
        a.searchParams.set("state", state);
        entry.url = a.toString();
        ready();
        if (!entry.quiet) self.io.openBrowser(entry.url, self.env.browser, (e) => { entry.openError = String(e && e.message || e); });
      });
      entry.server = server;
    });
    entry.promise.catch(() => {}); // a rejection nobody is waiting for must not crash the server
    return entry;
  }
}

module.exports = { Session, clientStruct, redirectUri, decodeJwt, openBrowser, PROJECTION_PATH, DEFAULT_CLIENT, DEFAULT_PORT, DEFAULT_SCOPE };
