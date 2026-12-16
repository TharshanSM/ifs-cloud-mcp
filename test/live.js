"use strict";
// The live tools (lib/env) against a stub IFS Cloud on 127.0.0.1: the
// gateway's 401 naming the realm, Keycloak's discovery document, a sign-in
// page that redirects back with a code, the token endpoint, and the
// projection calls the tools make. Every name and value here is made up.

const http = require("http");
const crypto = require("crypto");
const path = require("path");

const HOME = path.resolve(__dirname, "..");
const { checkHost, envFromHost } = require(path.join(HOME, "lib/hosts"));
const { Hub, call, errText } = require(path.join(HOME, "lib/client"));
const L = require(path.join(HOME, "lib/tools"));

const REALM = "acmecfg";
const b64url = (s) => Buffer.from(s).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function stubIfs() {
  const st = {
    log: [], tokens: new Set(), codes: {}, refreshes: 0, flaky: 1, origin: "",
    events: [{ EventLuName: "CustomerOrder", EventId: "C_ORDER_CHECK", EventDescription: "Checks an order", EventEnable: true, EventTableName: "CUSTOMER_ORDER_TAB", NewRow: false, ModifyRow: true, RemoveRow: false }],
    actions: [{ EventLuName: "CustomerOrder", EventId: "C_ORDER_CHECK", ActionNumber: "1", FndEventActionType: "ExecuteOnlineSQL", ActionEnable: true, Description: "Check", SqlStatement: "BEGIN\n  NULL;\nEND;", Condition: "" }],
    columns: { CUSTOMER_ORDER_TAB: [{ ColumnName: "ORDER_NO", OldValue: false, NewValue: true, DataType: "STRING" }, { ColumnName: "ROWSTATE", OldValue: false, NewValue: false, DataType: "STRING" }] },
    attrs: [], reports: {}, staged: {}, qrStage: 0, nextQr: 77, published: [],
    lb: lobbySeed(), lbn: 0,
  };
  const jwt = (claims) => b64url('{"alg":"none"}') + "." + b64url(JSON.stringify(claims)) + ".x";
  const issue = () => {
    const access = jwt({ iss: st.origin + "/auth/realms/" + REALM, azp: "IFS_Cloud_MCP", preferred_username: "TESTER@example.com", exp: Math.floor(Date.now() / 1000) + 300, n: crypto.randomBytes(4).toString("hex") });
    st.tokens.add(access);
    return { access_token: access, refresh_token: "refresh-" + st.tokens.size, expires_in: 300 };
  };
  const json = (res, status, body, headers) => { res.writeHead(status, Object.assign({ "Content-Type": "application/json" }, headers || {})); res.end(body == null ? "" : JSON.stringify(body)); };
  const read = (req) => new Promise((r) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => r(b)); });
  const evOf = (lu, id) => st.events.find((e) => e.EventLuName === lu && e.EventId === id);

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, st.origin);
    const raw = await read(req);
    const P = "/main/ifsapplications/projection/v1/";
    if (u.pathname === "/auth/realms/" + REALM + "/.well-known/openid-configuration") {
      const base = st.origin + "/auth/realms/" + REALM;
      return json(res, 200, { issuer: base, authorization_endpoint: base + "/protocol/openid-connect/auth", token_endpoint: base + "/protocol/openid-connect/token" });
    }
    if (u.pathname.endsWith("/protocol/openid-connect/auth")) {
      st.authorize = Object.fromEntries(u.searchParams);
      const code = "code-" + crypto.randomBytes(4).toString("hex");
      st.codes[code] = { challenge: u.searchParams.get("code_challenge"), redirect: u.searchParams.get("redirect_uri") };
      res.writeHead(302, { Location: u.searchParams.get("redirect_uri") + "?code=" + code + "&state=" + encodeURIComponent(u.searchParams.get("state")) });
      return res.end();
    }
    if (u.pathname.endsWith("/protocol/openid-connect/token")) {
      const f = new URLSearchParams(raw);
      st.log.push({ method: "TOKEN", path: f.get("grant_type"), body: Object.fromEntries(f) });
      if (f.get("grant_type") === "authorization_code") {
        const c = st.codes[f.get("code")];
        delete st.codes[f.get("code")];
        const hash = b64url(crypto.createHash("sha256").update(f.get("code_verifier") || "").digest());
        if (!c || c.challenge !== hash || c.redirect !== f.get("redirect_uri")) return json(res, 400, { error: "invalid_grant" });
        return json(res, 200, issue());
      }
      if (f.get("grant_type") === "refresh_token") { st.refreshes++; return json(res, 200, issue()); }
      return json(res, 400, { error: "unsupported_grant_type" });
    }
    const LP = "/main/ifsapplications/web/server/lobby/page/";
    const isLobby = u.pathname.startsWith(LP);
    if (!u.pathname.startsWith(P) && !isLobby) return json(res, 404, {});
    const auth = (req.headers.authorization || "").replace(/^Bearer /, "");
    if (!st.tokens.has(auth)) {
      res.writeHead(401, { "WWW-Authenticate": "Bearer realm=\"IFS_aurena_native@" + st.origin + "/auth/realms/" + REALM + "/\" scope=\"openid microprofile-jwt\"" });
      return res.end();
    }
    if (isLobby) return lobbyStub(st, req.method, decodeURIComponent(u.pathname.slice(LP.length)), raw ? JSON.parse(raw) : null, res, json);
    const p = decodeURIComponent(u.pathname.slice(P.length)) + (u.search ? "?" + decodeURIComponent(u.search.slice(1)) : "");
    const body = raw ? JSON.parse(raw) : null;
    st.log.push({ method: req.method, path: p, body, ifMatch: req.headers["if-match"] });
    const m = req.method;
    let x;

    if (m === "GET" && p.startsWith("Blocked.svc/")) { res.writeHead(403, { "Content-Type": "text/html" }); return res.end("<!DOCTYPE html><html><title>403 - The server understood the request, but is refusing to authorize it</title></html>"); }
    if (m === "GET" && p.startsWith("Secret.svc/")) return json(res, 403, { error: { code: "SE_UNAUTHORIZED", message: "Insufficient privileges." } });
    if (m === "GET" && p.startsWith("Flaky.svc/")) { if (st.flaky-- > 0) return json(res, 500, { error: { code: "MI_MODIFIED_ERROR", message: "Cached Service metadata is outdated" } }); return json(res, 200, { value: [{ A: 1 }] }); }
    if (m === "GET" && p.startsWith("Widgets.svc/WidgetSet")) return json(res, 200, { "@odata.context": "x", "@odata.nextLink": "Widgets.svc/WidgetSet?$skip=2", value: [{ "@odata.etag": "W/1", WidgetNo: "W1" }, { "@odata.etag": "W/2", WidgetNo: "W2" }] });

    // events
    if ((x = /^CustomEventHandling\.svc\/FndEvents\(EventLuName='([^']*)',EventId='([^']*)'\)(\/DictionarySysColumnsArray)?/.exec(p)) && m === "GET") {
      const e = evOf(x[1], x[2]);
      if (!e) return json(res, 404, { error: { code: "DATABASE_ERROR", message: "The Event does not exist." } });
      if (x[3]) return json(res, 200, { value: st.columns[e.EventTableName] || [] });
      return json(res, 200, e);
    }
    if (m === "GET" && p.startsWith("CustomEventHandling.svc/FndEvents?")) {
      const id = /EventId eq '([^']*)'/.exec(p), lu = /EventLuName eq '([^']*)'/.exec(p), srch = /contains\(tolower\(EventId\),'([^']*)'\)/.exec(p);
      return json(res, 200, { value: st.events.filter((e) => (!id || e.EventId === id[1]) && (!lu || e.EventLuName === lu[1]) && (!srch || e.EventId.toLowerCase().indexOf(srch[1]) >= 0)) });
    }
    if (m === "GET" && p.startsWith("EventActionHandling.svc/FndEventActions?")) {
      const lu = /EventLuName eq '([^']*)'/.exec(p), id = /EventId eq '([^']*)'/.exec(p);
      return json(res, 200, { value: st.actions.filter((a) => (!lu || a.EventLuName === lu[1]) && (!id || a.EventId === id[1])) });
    }
    if ((x = /^EventActionHandling\.svc\/FndEventActions\(EventLuName='([^']*)',EventId='([^']*)',ActionNumber='([^']*)'\)$/.exec(p))) {
      const a = st.actions.find((y) => y.EventLuName === x[1] && y.EventId === x[2] && y.ActionNumber === x[3]);
      if (!a) return json(res, 404, { error: { code: "DATABASE_ERROR", message: "No such action." } });
      if (m === "GET") return json(res, 200, a);
      if (m === "PATCH") { Object.assign(a, body); return json(res, 200, a); }
    }
    if (m === "POST" && p === "NewCustomEventAssistantHandling.svc/FndEvents") { st.stagedEvent = body; return json(res, 201, Object.assign({ Objkey: "EVK1" }, body)); }
    if (m === "POST" && p === "NewCustomEventAssistantHandling.svc/SaveNewCustomEvent") { if (body.Objkey !== "EVK1") return json(res, 400, {}); st.events.push(st.stagedEvent); return json(res, 204); }
    if (m === "POST" && p === "CustomEventHandling.svc/UpdateDetailsOnFndEventParameter") return json(res, 204);
    if (m === "POST" && p === "NewEventActionHandling.svc/NewEventActionVirtualSet") { st.stagedAction = body; return json(res, 201, Object.assign({ Objkey: "ACK1" }, body)); }
    if (m === "POST" && p === "NewEventActionHandling.svc/GetId") return json(res, 200, { value: "x" });
    if (m === "POST" && p === "NewEventActionHandling.svc/CreateNewEventAction") {
      const nums = st.actions.filter((a) => a.EventLuName === body.EventLuName && a.EventId === body.EventId).map((a) => Number(a.ActionNumber));
      st.actions.push(Object.assign({}, st.stagedAction, { ActionNumber: String((nums.length ? Math.max(...nums) : 0) + 1), SqlStatement: "" }));
      return json(res, 204);
    }

    // custom fields
    if (m === "GET" && p.startsWith("EntityConfigHandling.svc/CustomLusSet?")) return json(res, 200, { value: st.attrs.length ? [{ Lu: "CustomerOrder", LuType: "CUSTOM_FIELD", PublishedDb: "FALSE" }] : [] });
    if (m === "GET" && p.startsWith("EntityConfigHandling.svc/CustomFieldAttributesSet?")) {
      const an = /AttributeName eq '([^']*)'/.exec(p);
      return json(res, 200, { value: st.attrs.filter((a) => !an || a.AttributeName === an[1]) });
    }
    if (m === "POST" && p === "EntityConfigHandling.svc/CustomAttributesVirtuals") { st.stagedAttr = body; return json(res, 201, Object.assign({ Objkey: "CFK1" }, body)); }
    if (m === "POST" && p === "EntityConfigHandling.svc/CustomAttributesVirtuals(Objkey='CFK1')/IfsApp.EntityConfigHandling.CustomAttributesVirtual_CreateCustomAttributes") {
      st.attrs.push({ Lu: st.stagedAttr.Lu, AttributeName: st.stagedAttr.AttributeName, Prompt: st.stagedAttr.Prompt, DataType: st.stagedAttr.DataType, DataLength: st.stagedAttr.DataLength });
      return json(res, 204);
    }
    if (m === "POST" && /^EntityConfigHandling\.svc\/(ApproveAttribute|Approve|Publish)$/.test(p)) return json(res, 204);

    // quick reports: real state, so the scratch report and user reports live side by side
    if (m === "GET" && p.startsWith("QuickReportHandling.svc/ReportCategorySet")) return json(res, 200, { value: [{ CategoryId: 1, Description: "Sales" }, { CategoryId: 2, Description: "Finance" }] });
    if (m === "GET" && p.startsWith("QuickReportHandling.svc/QuickReportSet?")) {
      const sw = /startswith\(tolower\(Description\),'([^']*)'\)/.exec(p), eq = /tolower\(Description\) eq '([^']*)'/.exec(p);
      return json(res, 200, { value: Object.values(st.reports).filter((r) => (!sw || r.Description.toLowerCase().startsWith(sw[1])) && (!eq || r.Description.toLowerCase() === eq[1])) });
    }
    if ((x = /^QuickReportHandling\.svc\/QuickReportSet\(QuickReportId=(\d+)\)$/.exec(p))) {
      const r = st.reports[x[1]];
      if (!r) return json(res, 404, { error: { code: "DATABASE_ERROR", message: "The Quick Report does not exist." } });
      if (m === "GET") return json(res, 200, r);
      if (m === "PATCH") {
        if (/BROKEN/.test(body.SqlExpression || "")) return json(res, 400, { error: { code: "DATABASE_ERROR", message: "ORA-00942: table or view does not exist" } });
        Object.assign(r, body); st.sql = r.SqlExpression; return json(res, 204);
      }
    }
    if (m === "POST" && p === "QuickReportHandling.svc/QuickReportVirtualSet") { const k = "QRK" + (++st.qrStage); st.staged[k] = body; return json(res, 201, Object.assign({ Objkey: k }, body)); }
    if (m === "POST" && p === "QuickReportHandling.svc/SaveNewAction") {
      const b = st.staged[body.Objkey];
      if (!b) return json(res, 400, { error: { code: "DATABASE_ERROR", message: "No staged report." } });
      if (/BROKEN/.test(b.SqlExpression || "")) return json(res, 400, { error: { code: "DATABASE_ERROR", message: "ORA-00942: table or view does not exist" } });
      const id = st.nextQr++;
      st.reports[id] = { QuickReportId: id, Description: b.Description, QrType: b.QrType, SqlExpression: b.SqlExpression, Comments: b.Comments || null, CategoryId: b.CategoryId != null ? b.CategoryId : null, ProjectionName: "QuickReports" };
      return json(res, 200, { value: id });
    }
    if (m === "POST" && /QuickReportVirtual_CleanupVirtualEntity$/.test(p)) return st.failCleanup ? json(res, 500, { error: { code: "X", message: "cleanup refused" } }) : json(res, 204);
    if (m === "POST" && p === "QuickReportHandling.svc/PublishAction") { st.published.push(body.QuickReportId); return json(res, 204); }
    if (m === "GET" && (x = /^QuickReports\.svc\/QuickReport_(\d+)\(/.exec(p)) && st.reports[x[1]]) {
      if (/dictionary_sys_/i.test(st.sql || "")) return json(res, 200, { value: require("./describe").dictionary(st.sql) });
      // the lobby tool's two kinds of query: which pages name an element, and a data source's test run
      if ((x = /FROM composite_page WHERE dbms_lob\.instr\(value, '([^']+)'\) > 0/.exec(st.sql || ""))) return json(res, 200, { value: Object.values(st.lb.pages).filter((pg) => JSON.stringify(pg).indexOf(x[1]) >= 0).map((pg) => ({ C1_ID: pg.PageId })) });
      if (/ AS c1\b/.test(st.sql || "")) { const n = (st.sql.match(/ AS c\d+/g) || []).length; const row = {}; for (let i = 1; i <= n; i++) row["C" + i + "_C" + i] = i === 1 && n > 1 ? "Released" : 10 * i; return json(res, 200, { value: [row] }); }
      return json(res, 200, { value: [{ "@odata.etag": "e", C1_ORDER_NO: "A1", C2_STATE: "Released" }, { C1_ORDER_NO: "A2", C2_STATE: "Planned" }] });
    }

    return json(res, 404, { error: { code: "NOT_STUBBED", message: m + " " + p } });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => { st.origin = "http://127.0.0.1:" + server.address().port; resolve({ st, server }); }));
}

// Lobby Designer's web server: real state for pages, elements and data
// sources, with the behaviour the 25.1.3 repository has - a page save needs
// its elements to exist and keeps references, a read of a page merges them
// back, a delete needs the row's Objid, nothing cascades.
const LB = { ds1: "11111111-aaaa-4bbb-8ccc-000000000001", el1: "22222222-aaaa-4bbb-8ccc-000000000002", el2: "33333333-aaaa-4bbb-8ccc-000000000003", pg1: "44444444-aaaa-4bbb-8ccc-000000000004" };
function lobbySeed() {
  const ds = { [LB.ds1]: { Name: "Open orders count", ID: LB.ds1, View: "customer_order", Select: { DataColumn: [{ Column: "COUNT(*)", Name: "COUNT", DataType: "Number" }] }, Where: "objstate = 'Released'", Parameters: {}, Locked: false, Component: "CONFIG", Objid: "DS-OBJ-1", Objversion: "1" } };
  const els = {
    [LB.el1]: { ElementType: "Counter", Name: "Open orders", ID: LB.el1, Title: "OPEN ORDERS", DataSourceId: LB.ds1, ColumnSpan: 1, RowSpan: 1, Row: 0, Column: 0, Locked: false, ColumnMapping: { MappedColumns: { MappedColumn: [{ Column: "COUNT(*)" }] } }, Objid: "EL-OBJ-1", Objversion: "1" },
    [LB.el2]: { ElementType: "Image", Name: "Banner", ID: LB.el2, ColumnSpan: 4, RowSpan: 1, Locked: true, Objid: "EL-OBJ-2", Objversion: "1" },
  };
  const pages = { [LB.pg1]: { PageId: LB.pg1, PageTitle: "Sales overview", Author: "TESTER", Locked: false, Objid: "PG-OBJ-1", Objversion: "1", groups: [{ refs: [[LB.el2, "Image"]] }, { refs: [[LB.el1, "Counter"]] }] } };
  return { ds, els, pages };
}
function lobbyStub(st, m, p, body, res, json) {
  const L = st.lb;
  st.log.push({ method: m, path: "lobby:" + p.split("?")[0], body });
  let x;
  const pageOut = (pg) => {
    const ids = [];
    const groups = pg.groups.map((g) => {
      if (!g.refs) return g;
      const out = { Elements: {} };
      for (const [id, type] of g.refs) { ids.push(id); out.Elements[type] = (out.Elements[type] || []).concat(without(L.els[id] || { ID: id }, ["Objid", "Objversion", "ElementType"])); }
      return out;
    });
    const dsIds = [...new Set(ids.map((id) => L.els[id] && L.els[id].DataSourceId).filter(Boolean))];
    return { page: Object.assign(without(pg, ["groups"]), { Layout: { Groups: { Group: groups } }, DataSources: dsIds.length ? { SqlDataSource: dsIds.map((d) => L.ds[d]) } : {} }) };
  };
  if (m === "GET" && p === "denied") return json(res, 403, { error: { code: "SE_UNAUTHORIZED", message: "Insufficient privileges." } });
  if (m === "GET" && p === "overview/Web") return json(res, 200, Object.values(L.pages).map((pg) => ({ PageId: pg.PageId, PageTitle: pg.PageTitle, Author: pg.Author })));
  if ((x = /^elementinfo\/([^/?]+)/.exec(p))) {
    if (m === "GET") return L.els[x[1]] ? json(res, 200, L.els[x[1]]) : json(res, 404, { error: { message: "No element " + x[1] } });
    if (m === "POST") {
      if (!body || body.ID !== x[1] || !body.keyType) return json(res, 400, { error: { message: "bad element" } });
      if (body.Title === "REFUSE ME") return json(res, 500, { error: { message: "element refused" } });
      if (body.DataSourceId && !L.ds[body.DataSourceId]) return json(res, 400, { error: { message: "no data source " + body.DataSourceId } });
      L.els[x[1]] = Object.assign(without(body, ["keyType"]), { Objid: "EL-OBJ-" + ++st.lbn, Objversion: "1" });
      return json(res, 200, {});
    }
  }
  if ((x = /^element\/([^/]+)$/.exec(p)) && m === "DELETE") { const e = L.els[x[1]]; if (!e || !body || body.Objid !== e.Objid) return json(res, 400, { error: { message: "no such element row" } }); delete L.els[x[1]]; res.writeHead(204); return res.end(); }
  if ((x = /^ds-designer-definition\/([^/]+)$/.exec(p)) && m === "GET") {
    const d = L.ds[x[1]];
    if (!d) return json(res, 404, { error: { message: "No data source " + x[1] } });
    const used = Object.values(L.els).filter((e) => e.DataSourceId === x[1]).map((e) => ({ id: e.ID, displayName: e.Title, elementType: e.ElementType }));
    return json(res, 200, { dataSource: without(d, ["Type", "New"]), usedInElements: used, usedInCount: used.length });
  }
  if ((x = /^data-source\/save\/sql\/([^/]+)$/.exec(p)) && m === "POST") {
    if (!body || body.ID !== x[1] || body.Type !== "sql") return json(res, 400, { error: { message: "bad data source" } });
    L.ds[x[1]] = Object.assign({}, body, { Objid: "DS-OBJ-" + ++st.lbn, Objversion: "1" });
    return json(res, 200, {});
  }
  if ((x = /^data-source\/delete\/([^/]+)$/.exec(p)) && m === "DELETE") { const d = L.ds[x[1]]; if (!d || !body || body.ID !== x[1] || body.Objid !== d.Objid) return json(res, 400, { error: { message: "no such data source row" } }); delete L.ds[x[1]]; return json(res, 200, {}); }
  if ((x = /^save\/([^/]+)$/.exec(p)) && m === "POST") {
    if (!body || body.PageId !== x[1] || !body.AurenaLobby) return json(res, 400, { error: { message: "bad page" } });
    const groups = [];
    for (const g of [].concat((body.Layout.Groups || {}).Group || [])) {
      if (g.IsSeparator) { groups.push(g); continue; }
      const refs = [];
      for (const [type, arr] of Object.entries(g.Elements || {})) for (const e of arr) {
        if (!L.els[e.ID]) return json(res, 400, { error: { message: "element " + e.ID + " does not exist" } });
        refs.push([e.ID, type]);
      }
      groups.push({ refs });
    }
    st.lastPage = body;
    L.pages[x[1]] = Object.assign(without(body, ["Layout", "DataSources"]), { groups, Objid: "PG-OBJ-" + ++st.lbn, Objversion: "1" });
    return json(res, 200, {});
  }
  if ((x = /^remove\/([^/]+)$/.exec(p)) && m === "DELETE") { const pg = L.pages[x[1]]; if (!pg || !body || body.Objid !== pg.Objid) return json(res, 400, { error: { message: "no such page row" } }); delete L.pages[x[1]]; res.writeHead(204); return res.end(); }
  if (m === "GET" && (x = /^([A-Za-z0-9-]+)$/.exec(p))) return L.pages[x[1]] ? json(res, 200, pageOut(L.pages[x[1]])) : json(res, 404, { error: { message: "No page " + x[1] } });
  return json(res, 404, { error: { code: "NOT_STUBBED", message: m + " lobby/" + p } });
}
const without = (o, ks) => { const c = Object.assign({}, o); for (const k of ks) delete c[k]; return c; };

// The "browser": follow the sign-in page's redirect to the loopback listener.
const browser = (st) => (url) => {
  st.opened = (st.opened || 0) + 1;
  fetch(url, { redirect: "manual" }).then((r) => fetch(r.headers.get("location"))).catch((e) => { st.browserError = e.message; });
  return true;
};

module.exports = async function liveTests(ok, has, lacks) {
  // ---- hosts: PROD and anything unidentified are refused
  ok(checkHost("acme.ifs.cloud").error && /PRODUCTION/.test(checkHost("acme.ifs.cloud").error), "a bare host is PROD and refused");
  ok(checkHost("acme-prod.ifs.cloud").error, "an unknown suffix reads as PROD and is refused");
  ok(checkHost("acme-cfg.ifs.cloud").env.label === "CFG", "CFG is allowed");
  ok(envFromHost("acme-dev1.ifs.cloud").label === "DEV1" && envFromHost("acme-dev1.ifs.cloud").id === "dev", "a numbered suffix keeps its number in the label");
  ok(envFromHost("acme-x.build.ifs.cloud").id === "dev", "a build-platform host is DEV");
  ok(/not an IFS Cloud host/.test(checkHost("example.com").error), "a non-IFS host is refused");
  ok(/not a host name/.test(checkHost("https://acme-cfg.ifs.cloud/main").error), "a URL is not a host");

  let fetched = 0;
  const prodHub = new Hub({ environments: { LIVE: { host: "acme.ifs.cloud" } } }, { fetch: () => { fetched++; throw new Error("no"); } });
  let threw = "";
  try { await L.get(prodHub, { env: "LIVE", path: "X.svc/Y" }); } catch (e) { threw = e.message; }
  ok(/PRODUCTION/.test(threw) && fetched === 0, "PROD is refused before anything is sent", threw + " fetched " + fetched);
  has(L.status(prodHub), "is PRODUCTION", "status shows the refusal");
  has(L.status(new Hub({})), "No IFS environments are configured", "status with none");
  has(L.setup(new Hub({}), {}), "IdentityAndAccessHandling.svc/CreateClient", "setup gives the CreateClient call");
  has(L.setup(new Hub({}), {}), "\"RedirectUris\":\"http://127.0.0.1:47823/callback\"", "setup's redirect is the loopback address");

  // ---- SQL comment stripping and the read-only guard
  ok(L.stripSqlComments("SELECT 'a--b' x, 'it''s' y -- note\nFROM dual /* c */ ;") === "SELECT 'a--b' x, 'it''s' y \nFROM dual", "stripSqlComments keeps quoted text", JSON.stringify(L.stripSqlComments("SELECT 'a--b' x, 'it''s' y -- note\nFROM dual /* c */ ;")));

  const qp = L.qrParams("SELECT a FROM t WHERE c = '&COMPANY' AND s LIKE '&[M]SITE' AND x = &AO.Pkg_API.F AND n LIKE '&NAME%' AND [&GROUP] AND c2 = '&company'");
  ok(qp.map((p) => p.name + (p.mandatory ? "!" : "") + (p.bad ? "~" + p.bad : "")).join() === "COMPANY,SITE!,NAME~%,GROUP", "qrParams: order, mandatory, schema prefix, glued text, expandable, case", JSON.stringify(qp));

  // ---- the stub environment
  const { st, server } = await stubIfs();
  const hub = new Hub({ environments: { CFG: { host: "acme-cfg.ifs.cloud", port: 0 } } }, { originFor: () => st.origin, openBrowser: browser(st) });
  try {
    const writes = () => st.log.filter((e) => e.method !== "GET" && e.method !== "TOKEN").length;

    let r = await L.sql(hub, { sql: "DELETE FROM customer_order_tab" });
    has(r, "Only a SELECT or WITH query runs here", "SQL other than a query is refused");
    ok(st.log.length === 0 && !st.opened, "and nothing was asked of IFS, not even a sign-in", st.log.length);

    r = await L.login(hub, {});
    has(r, "Signed in to CFG (acme-cfg.ifs.cloud) as TESTER@example.com through IAM client IFS_Cloud_MCP", "sign-in through the browser and the loopback listener");
    ok(st.authorize && st.authorize.code_challenge_method === "S256" && st.authorize.client_id === "IFS_Cloud_MCP" && /^http:\/\/127\.0\.0\.1:\d+\/callback$/.test(st.authorize.redirect_uri) && st.authorize.scope === "openid microprofile-jwt",
      "the sign-in asks for PKCE S256, the loopback redirect and IFS's scope", JSON.stringify(st.authorize));
    has(L.status(hub), "signed in as TESTER@example.com", "status says who");

    // a token IFS no longer accepts is renewed once, through the refresh token
    st.tokens.clear();
    r = await L.get(hub, { path: "Widgets.svc/WidgetSet?$select=WidgetNo" });
    ok(st.refreshes === 1, "a refused token is renewed with the refresh token", st.refreshes);
    has(r, "\"WidgetNo\": \"W1\"", "get returns the rows");
    lacks(r, "@odata.etag", "get strips the OData annotations");
    has(r, "more rows exist", "get says when IFS has more");
    has(r, "2 rows", "get counts the rows");

    // errors
    let e = await call(hub.session(), { method: "GET", path: "Blocked.svc/X" });
    has(errText(e), "the gateway answered with an HTML page", "an HTML 403 is the gateway");
    lacks(errText(e), "granted", "and never blames a grant");
    e = await call(hub.session(), { method: "GET", path: "Secret.svc/X" });
    has(errText(e), "SE_UNAUTHORIZED: Insufficient privileges.", "a JSON 403 is IFS's own");
    has(errText(e), "Your user needs projection Secret granted", "and names the projection");
    e = await call(hub.session(), { method: "GET", path: "Flaky.svc/X" });
    ok(e.ok && st.log.filter((l) => l.path === "Flaky.svc/X").length === 2, "MI_MODIFIED_ERROR is retried once", e.status);
    threw = "";
    try { await call(hub.session(), { method: "GET", path: "https://elsewhere.example/x" }); } catch (x) { threw = x.message; }
    has(threw, "Give a projection path", "an absolute URL is refused");
    threw = "";
    try { await call(hub.session(), { method: "GET", path: "X.svc/../../web" }); } catch (x) { threw = x.message; }
    has(threw, "Give a projection path", "a path climbing out of the projections is refused");

    // ---- events
    r = await L.events(hub, { event: "c_order_check" });
    has(r, "Event CustomerOrder.C_ORDER_CHECK - enabled, fires on modify of CUSTOMER_ORDER_TAB", "event detail");
    has(r, "parameters: NEW ORDER_NO; OLD none", "event parameters");
    has(r, "- 1 ExecuteOnlineSQL - enabled - Check", "event actions");
    has(r, "SqlStatement:\n    BEGIN\n      NULL;", "the action's SQL in full");
    r = await L.events(hub, { search: "order" });
    has(r, "- CustomerOrder.C_ORDER_CHECK  enabled, modify of CUSTOMER_ORDER_TAB - Checks an order", "event search");
    has(r, "    1 ExecuteOnlineSQL - Check", "event search lists actions");
    has(await L.events(hub, {}), "Give lu", "events without a question");

    // create: dry run sends nothing
    let before = writes();
    const ask = { lu: "CustomerOrder", event_id: "c_order_released", table: "CUSTOMER_ORDER_TAB", fire_on: ["modify"], description: "Released", parameters: { new: ["ORDER_NO", "ROWSTATE"], old: ["ROWSTATE"] }, action: { sql: "BEGIN\n  Log_SYS.Fnd_Trace_(Log_SYS.debug_, '&NEW:ORDER_NO');\nEND;", enabled: true, description: "Log it" } };
    r = await L.createEvent(hub, ask);
    has(r, "Dry run - nothing was written to CFG", "create event dry run");
    has(r, "does not exist yet", "the dry run read whether it exists");
    has(r, "POST NewCustomEventAssistantHandling.svc/FndEvents", "the plan names the calls");
    ok(writes() === before, "a dry run writes nothing", writes() - before);

    r = await L.createEvent(hub, Object.assign({}, ask, { apply: true }));
    has(r, "Created CustomerOrder.C_ORDER_RELEASED on CFG:", "create event applied");
    const seq = st.log.filter((l) => l.method !== "GET" && l.method !== "TOKEN").slice(before).map((l) => l.method + " " + l.path.split("(")[0]);
    ok(seq.join(" | ") === [
      "POST NewCustomEventAssistantHandling.svc/FndEvents", "POST NewCustomEventAssistantHandling.svc/SaveNewCustomEvent",
      "POST CustomEventHandling.svc/UpdateDetailsOnFndEventParameter", "POST CustomEventHandling.svc/UpdateDetailsOnFndEventParameter",
      "POST NewEventActionHandling.svc/NewEventActionVirtualSet", "POST NewEventActionHandling.svc/GetId", "POST NewEventActionHandling.svc/CreateNewEventAction",
      "PATCH EventActionHandling.svc/FndEventActions"].join(" | "), "the write sequence", seq.join(" | "));
    const writesNow = st.log.filter((l) => l.method !== "GET" && l.method !== "TOKEN");
    const params = writesNow.filter((l) => /UpdateDetailsOnFndEventParameter/.test(l.path)).map((l) => l.body);
    ok(params.length === 2 && params[0].ColumnName === "ORDER_NO" && params[0].NewValue === true && params[0].OldValue === false && params[0].DataType === "STRING" &&
      params[1].ColumnName === "ROWSTATE" && params[1].NewValue === true && params[1].OldValue === true, "parameters carry NEW/OLD and the DataType IFS gave", JSON.stringify(params));
    const staged = writesNow.find((l) => /NewEventActionVirtualSet/.test(l.path)).body;
    ok(staged.ActionEnable === false && staged.FndEventActionType === "ExecuteOnlineSQL", "the action is staged disabled", JSON.stringify(staged));
    const patch = writesNow[writesNow.length - 1];
    ok(patch.path === "EventActionHandling.svc/FndEventActions(EventLuName='CustomerOrder',EventId='C_ORDER_RELEASED',ActionNumber='1')" && patch.ifMatch === "*" && patch.body.ActionEnable === true && /&NEW:ORDER_NO/.test(patch.body.SqlStatement),
      "then the SQL and enable are PATCHed, ActionNumber quoted, If-Match *", JSON.stringify(patch));
    has(r, "Event CustomerOrder.C_ORDER_RELEASED - enabled, fires on modify", "and the event is read back");

    r = await L.createEvent(hub, { lu: "CustomerOrder", event_id: "C_ORDER_CHECK", table: "SHOP_ORD_TAB", action: { sql: "BEGIN NULL; END;", enabled: false } });
    has(r, "exists on table CUSTOMER_ORDER_TAB, not SHOP_ORD_TAB. Nothing changed.", "an existing event on another table is refused");
    has(await L.createEvent(hub, { lu: "CustomerOrder", event_id: "C_NEW_ONE" }), "table is needed for a new event", "a new event needs its table");
    has(await L.createEvent(hub, { lu: "CustomerOrder", event_id: "C_NEW_ONE", table: "CUSTOMER_ORDER_TAB", fire_on: ["sometimes"] }), "fire_on is needed", "fire_on is checked");
    has(await L.createEvent(hub, { lu: "CustomerOrder", event_id: "BAD ID" }), "event_id must be", "an event id is checked");

    // change an action
    before = writes();
    r = await L.setAction(hub, { lu: "CustomerOrder", event_id: "C_ORDER_CHECK", action_number: "1", sql: "BEGIN\n  Do_Something;\nEND;" });
    has(r, "Dry run", "set action dry run");
    has(r, "  - " + "  NULL;", "the diff shows the old line");
    has(r, "  + " + "  Do_Something;", "and the new one");
    ok(writes() === before, "a dry run writes nothing");
    r = await L.setAction(hub, { lu: "CustomerOrder", event_id: "C_ORDER_CHECK", action_number: "1", enabled: false, apply: true });
    has(r, "Changed action 1 of CustomerOrder.C_ORDER_CHECK", "set action applied");
    ok(st.actions[0].ActionEnable === false && st.actions[0].SqlStatement === "BEGIN\n  NULL;\nEND;", "only what was given changes", JSON.stringify(st.actions[0]));

    // ---- custom fields
    has(await L.customFields(hub, { lu: "CustomerOrder" }), "No custom attributes on CustomerOrder.", "no custom fields yet");
    before = writes();
    const cf = { lu: "CustomerOrder", attribute: "delivery_note", prompt: "Delivery note", length: 200 };
    r = await L.createCustomField(hub, cf);
    has(r, "Dry run", "custom field dry run");
    has(r, "It becomes column CF$_DELIVERY_NOTE", "names the column");
    has(r, "not published", "says it is not published");
    ok(writes() === before, "a dry run writes nothing");
    r = await L.createCustomField(hub, Object.assign({}, cf, { publish: true, apply: true }));
    has(r, "Created CustomerOrder.DELIVERY_NOTE", "custom field applied");
    const cseq = st.log.filter((l) => l.method !== "GET" && l.method !== "TOKEN").slice(before).map((l) => l.path.replace(/^EntityConfigHandling\.svc\//, "").split("(")[0]);
    ok(cseq.join() === "CustomAttributesVirtuals,CustomAttributesVirtuals,ApproveAttribute,Approve,Publish", "custom field write sequence", cseq.join());
    const cbody = st.log.find((l) => l.path === "EntityConfigHandling.svc/CustomAttributesVirtuals").body;
    ok(cbody.LuType === "CUSTOM_FIELD" && cbody.DataType === "STRING" && cbody.DataLength === 200 && cbody.TextFormat === "UNFORMATTED" && cbody.CustomAttributeType === "PERSISTENT_FIELD", "the staged attribute", JSON.stringify(cbody));
    has(await L.createCustomField(hub, cf), "already has custom attribute DELIVERY_NOTE. Nothing changed.", "an existing attribute is refused");
    has(await L.createCustomField(hub, { lu: "CustomerOrder", attribute: "X", prompt: "X", data_type: "NUMBER", format: "UPPERCASE" }), "format for NUMBER is one of", "a format is checked against the type");

    // ---- SQL
    r = await L.sql(hub, { sql: "-- orders\nSELECT order_no, state FROM customer_order;" });
    has(r, "2 rows", "SQL rows");
    has(r, "ORDER_NO\tSTATE\nA1\tReleased\nA2\tPlanned", "SQL columns lose their C<n>_ prefix");
    ok(st.sql === "SELECT order_no, state FROM customer_order", "the SQL is sent without its comment or ;", st.sql);
    const posts = st.log.filter((l) => l.path === "QuickReportHandling.svc/QuickReportVirtualSet").length;
    await L.sql(hub, { sql: "SELECT 1 FROM dual" });
    ok(posts === 1 && st.log.filter((l) => l.path === "QuickReportHandling.svc/QuickReportVirtualSet").length === 1, "the scratch report is made once and reused", posts);
    ok(st.log.some((l) => /^QuickReports\.svc\/QuickReport_77\(\)\?\$top=51$/.test(l.path)), "the run asks one row past max_rows");
    await L.sql(hub, { sql: "SELECT 1 FROM dual", params: { COMPANY: "10", "BAD NAME": "x" } });
    ok(st.log.some((l) => l.path === "QuickReports.svc/QuickReport_77(COMPANY='10')?$top=51"), "parameters are passed, bad names dropped", st.log.map((l) => l.path).filter((p) => /QuickReport_77/.test(p)).join(" "));
    await L.sql(hub, { sql: "SELECT 1 FROM dual", params: { COMPANY: "1% & 'x'/y" } });
    ok(st.log.some((l) => l.path === "QuickReports.svc/QuickReport_77(COMPANY='1% & ''x''/y')?$top=51"), "a value is encoded in the URL and its quotes doubled", st.log.map((l) => l.path).filter((p) => /QuickReport_77/.test(p)).pop());

    // ---- Quick Reports
    has(await L.quickReport(hub, { title: "Open orders", sql: "UPDATE x SET y = 1" }), "one SELECT or WITH statement", "a report's SQL must be a query");
    has(await L.quickReport(hub, { title: "x".repeat(51), sql: "SELECT 1 FROM dual" }), "1-50 characters", "the title length is checked");
    has(await L.quickReport(hub, { title: "IFS MCP Scratch - ME", sql: "SELECT 1 FROM dual" }), "belongs to a scratch report", "a scratch title is refused");
    has(await L.quickReport(hub, { sql: "SELECT 1 FROM dual" }), "To create a Quick Report give title and sql", "create needs a title");
    has(await L.quickReport(hub, { title: "Open orders", sql: "SELECT 1 FROM dual", category: "Nope" }), "No report category Nope. Categories: 1 Sales, 2 Finance", "an unknown category lists the real ones");
    before = writes();
    const qr = { title: "Open orders", sql: "-- orders not delivered\nSELECT order_no, state FROM customer_order WHERE contract = '&SITE' AND customer_no LIKE '&[M]CUSTOMER';", category: "sales", comments: "For the sales team" };
    r = await L.quickReport(hub, qr);
    has(r, "Dry run - nothing was written to CFG", "quick report dry run");
    has(r, "parameters users are asked for: SITE, CUSTOMER (mandatory)", "the dry run names the parameters");
    has(r, "comments and the closing ; are left out", "and says the comments go");
    has(r, "\"CategoryId\":1", "the category name became its id");
    has(r, "Access: permission set FND_QUICK_REPORTS", "and says who can see it");
    ok(writes() === before, "a dry run writes nothing", writes() - before);
    r = await L.quickReport(hub, Object.assign({}, qr, { publish: true, apply: true, params: { SITE: "S1", CUSTOMER: "C%" } }));
    has(r, "Created Quick Report 78 \"Open orders\" on CFG:", "quick report created");
    const qseq = st.log.filter((l) => l.method !== "GET" && l.method !== "TOKEN").slice(before).map((l) => l.path.replace(/^QuickReportHandling\.svc\//, "").replace(/\(.*$/, ""));
    ok(qseq.join() === "QuickReportVirtualSet,SaveNewAction,QuickReportVirtualSet,PublishAction", "the write sequence: stage, save, clean up, publish", qseq.join());
    const qbody = st.staged["QRK" + st.qrStage];
    ok(qbody.QrType === "SQLStatement" && qbody.SqlExpression === "SELECT order_no, state FROM customer_order WHERE contract = '&SITE' AND customer_no LIKE '&[M]CUSTOMER'" && qbody.Comments === "For the sales team" && qbody.CategoryId === 1, "the staged report", JSON.stringify(qbody));
    ok(st.published.join() === "78", "published by its id", st.published.join());
    has(r, "Quick Report 78 \"Open orders\" (SQLStatement)", "read back");
    has(r, "category: 1 Sales", "with its category");
    has(r, "test run (SITE='S1',CUSTOMER='C%'): it answers; first 2 row(s):", "and run once with the given parameters");
    has(r, "Access: published", "access after publishing");
    has(await L.quickReport(hub, { title: "OPEN ORDERS", sql: "SELECT 1 FROM dual" }), "Quick Report 78 already has the title \"Open orders\". Pass quick_report_id: 78", "a title already taken is refused, in any case");

    r = await L.quickReport(hub, { quick_report_id: "78" });
    has(r, "Quick Report 78 \"Open orders\" (SQLStatement)", "show a report");
    has(r, "  category: 1 Sales", "with its category name");
    has(r, "    SELECT order_no, state FROM customer_order", "and its SQL");
    before = writes();
    r = await L.quickReport(hub, { quick_report_id: "78", sql: "SELECT order_no, state, contract FROM customer_order WHERE contract = '&SITE'" });
    has(r, "Dry run", "change dry run");
    has(r, "  - SELECT order_no, state FROM customer_order WHERE contract = '&SITE' AND customer_no LIKE '&[M]CUSTOMER'", "the old line");
    has(r, "  + SELECT order_no, state, contract FROM customer_order WHERE contract = '&SITE'", "the new line");
    has(r, "parameters users are asked for: SITE", "the new parameters");
    ok(writes() === before, "a dry run writes nothing");
    r = await L.quickReport(hub, { quick_report_id: "78", sql: "SELECT order_no, state, contract FROM customer_order WHERE contract = '&SITE'", title: "Open orders", apply: true });
    has(r, "Changed Quick Report 78 on CFG:", "change applied");
    const qpatch = st.log.filter((l) => l.method === "PATCH").pop();
    ok(qpatch.path === "QuickReportHandling.svc/QuickReportSet(QuickReportId=78)" && JSON.stringify(Object.keys(qpatch.body)) === "[\"SqlExpression\"]" && qpatch.ifMatch === "*", "only the SQL is sent: the same title is no change", JSON.stringify(qpatch));
    has(await L.quickReport(hub, { quick_report_id: "78", title: "Open orders" }), "nothing to change", "giving what it already has changes nothing");
    has(await L.quickReport(hub, { quick_report_id: "77", sql: "SELECT 2 FROM dual" }), "is a scratch report", "the scratch report is never changed");
    has(await L.quickReport(hub, { quick_report_id: "999" }), "No Quick Report 999", "an unknown id");

    const count = Object.keys(st.reports).length;
    r = await L.quickReport(hub, { title: "Broken one", sql: "SELECT x FROM BROKEN", apply: true });
    has(r, "save it (IFS creates it and grants it to permission set FND_QUICK_REPORTS) - FAILED (400", "IFS refusing the SQL stops the run");
    has(r, "ORA-00942", "with IFS's own error");
    ok(Object.keys(st.reports).length === count, "and creates nothing");
    st.failCleanup = true;
    r = await L.quickReport(hub, { title: "Cleanup check", sql: "SELECT 1 FROM dual", apply: true });
    st.failCleanup = false;
    has(r, "clean up the staging row - not done (harmless)", "a failed cleanup is noted");
    has(r, "Created Quick Report 79 \"Cleanup check\"", "and the report is still made");

    // ---- lobbies
    const lw = () => st.log.filter((l) => l.path.startsWith("lobby:") && l.method !== "GET");
    r = await L.lobby(hub, {});
    has(r, "1 lobby pages", "lobby list");
    has(r, "Sales overview", "lists the page's title");
    r = await L.lobby(hub, { page_id: LB.pg1 });
    has(r, "Lobby page \"Sales overview\" " + LB.pg1, "show a page");
    has(r, "open: " + st.origin + "/main/ifsapplications/web/lobby/" + LB.pg1, "with its link");
    has(r, "Counter \"OPEN ORDERS\" " + LB.el1 + " · data source " + LB.ds1, "and its elements");
    has(r, "data source \"Open orders count\" " + LB.ds1 + " (SqlDataSource, customer_order)", "and their data sources");
    r = await L.lobby(hub, { element_id: LB.el1 });
    has(r, "Lobby element Counter \"OPEN ORDERS\"", "show an element");
    has(r, "\n  data source \"Open orders count\"", "with its data source");
    has(r, "COUNT = COUNT(*) (Number)", "its columns");
    has(r, "used by 1 element(s): OPEN ORDERS " + LB.el1 + " (Counter)", "and what uses it");
    has(await L.lobby(hub, { page_id: "x'; drop" }), "page_id is a lobby id", "an id is checked before it goes in a URL");
    e = await call(hub.session(), { base: "lobby", method: "GET", path: "denied" });
    has(errText(e), "on GET web/server/lobby/page/denied", "a lobby error names the lobby path");
    has(errText(e), "Designing lobbies needs Lobby Designer access", "and the access it needs");
    lacks(errText(e), "needs projection", "not a projection grant");
    threw = "";
    try { await call(hub.session(), { base: "other", path: "x" }); } catch (y) { threw = y.message; }
    has(threw, "No base", "only the named bases are reachable");

    // create: refusals, before anything is saved
    has(await L.lobby(hub, { title: "Orders", elements: [] }), "elements lists what goes on the page", "a page needs elements");
    has(await L.lobby(hub, { title: "Orders", elements: [{ type: "PieChart", title: "x", sql: {} }] }), "type is Counter or BarChart", "an unknown element kind is refused");
    has(await L.lobby(hub, { title: "Orders", elements: [{ type: "BarChart", title: "By state", sql: { view: "customer_order", columns: [{ column: "COUNT(*)", name: "N" }] } }] }), "a BarChart needs 2 columns", "a chart needs two columns");
    has(await L.lobby(hub, { title: "Orders", elements: [{ type: "Counter", title: "N", sql: { view: "customer_order", columns: ["COUNT(*)"] } }] }), "needs a name: it is not a plain column", "an expression needs a name");
    has(await L.lobby(hub, { title: "Orders", elements: [{ type: "Counter", title: "N", sql: { view: "customer_order; drop", columns: ["x"] } }] }), "sql.view is one view name", "the view is one name");
    has(await L.lobby(hub, { title: "Orders", elements: [{ type: "Counter", title: "N", web_url: "https://x", sql: { view: "v", columns: ["x"] } }] }), "web_url is an Aurena route", "web_url is a route");
    has(await L.lobby(hub, { title: "sales OVERVIEW", elements: [{ separator: "x" }] }), "already has the title \"Sales overview\"", "a title already taken is refused, in any case");
    has(await L.lobby(hub, { title: "Orders", elements: [{ separator: "Only" }] }), "has only separators", "separators alone are not a page");
    ok(lw().length === 0, "none of that saved anything", lw().length);

    // create: dry run
    const lob = { title: "Order desk", elements: [
      { separator: "ORDERS" },
      { type: "Counter", title: "Released orders", sql: { view: "customer_order", columns: [{ column: "COUNT(*)", name: "COUNT" }], where: "WHERE objstate = 'Released' AND contract = '$SITE$'" }, web_url: "page/CustomerOrders/List", footer: "today" },
      { element_id: LB.el1 },
      { type: "BarChart", title: "Orders by state", sql: { view: "customer_order", columns: [{ column: "objstate", name: "State" }, { column: "COUNT(*)", name: "Orders" }], group_by: "objstate", order_by: "ORDER BY 2 DESC" } },
    ] };
    r = await L.lobby(hub, lob);
    has(r, "Dry run - nothing was written to CFG", "lobby dry run");
    has(r, "No lobby page is titled \"Order desk\"", "it read the titles");
    has(r, "test run of \"Released orders\": 1 row(s); COUNT=10", "each new data source runs once");
    has(r, "test run of \"Orders by state\": 1 row(s); State=Released, Orders=20", "a chart's too");
    const tests = st.log.filter((l) => l.method === "PATCH" && l.body && / AS c1/.test(l.body.SqlExpression || "")).map((l) => l.body.SqlExpression);
    ok(tests.indexOf("SELECT COUNT(*) AS c1 FROM customer_order WHERE objstate = 'Released' AND contract = ''") >= 0, "the test SQL: WHERE stripped, $SITE$ left empty", tests.join(" || "));
    ok(tests.indexOf("SELECT objstate AS c1, COUNT(*) AS c2 FROM customer_order GROUP BY objstate ORDER BY 2 DESC") >= 0, "a chart's test SQL", tests.join(" || "));
    has(r, "POST web/server/lobby/page/data-source/save/sql/", "the plan names the calls");
    has(r, "is placed as it is", "an existing element is placed, not copied");
    has(r, "LOBBY_DEFAULT_GRANT", "it says who sees the page");
    ok(lw().length === 0, "a dry run saves nothing");

    // create: apply
    const n1 = lw().length;
    r = await L.lobby(hub, Object.assign({}, lob, { apply: true }));
    has(r, "Created lobby page \"Order desk\" on CFG:", "lobby page created");
    const lws = lw().slice(n1);
    const lseq = lws.map((l) => l.method + " " + l.path.replace(/[0-9a-f-]{36}/g, "<id>"));
    ok(lseq.join(" | ") === "POST lobby:data-source/save/sql/<id> | POST lobby:elementinfo/<id> | POST lobby:data-source/save/sql/<id> | POST lobby:elementinfo/<id> | POST lobby:save/<id>", "data source, element, data source, element, then the page", lseq.join(" | "));
    let newPage = "";
    try {
      const [d1, e1, d2, e2, pg] = lws.map((l) => l.body);
      ok(d1.Type === "sql" && d1.New === true && d1.View === "customer_order" && d1.Where === "objstate = 'Released' AND contract = '$SITE$'" && d1.Component === "CONFIG" && d1.Author === "TESTER" &&
        JSON.stringify(d1.Select) === "{\"DataColumn\":[{\"Column\":\"COUNT(*)\",\"Name\":\"COUNT\",\"DataType\":\"Number\"}]}" && d1.Name === "Order desk - Released orders" && lws[0].path === "lobby:data-source/save/sql/" + d1.ID && !("Objid" in d1),
        "the data source body", JSON.stringify(d1));
      ok(e1.keyType === "Counter" && e1.ElementType === "Counter" && e1.DataSourceId === d1.ID && e1.WebUrl === "page/CustomerOrders/List" && e1.PassFilterToWebPage === true && e1.Footer === "today" &&
        e1.ColumnMapping.MappedColumns.MappedColumn[0].Column === "COUNT(*)" && e1.Column === 0 && e1.ColumnSpan === 1 && lws[1].path === "lobby:elementinfo/" + e1.ID, "the counter body", JSON.stringify(e1));
      ok(d2.GroupBy === "objstate" && d2.OrderBy === "2 DESC" && d2.Select.DataColumn[0].DataType === "Text" && d2.Select.DataColumn[1].DataType === "Number", "the chart's data source: keywords stripped, types by position", JSON.stringify(d2));
      ok(e2.keyType === "BarChart" && e2.XYDataSeries.XColumn.Name === "objstate" && e2.XYDataSeries.YColumn.Name === "COUNT(*)" && e2.XYDataSeries.YColumn.DisplayName === "Orders" && e2.ColumnSpan === 2 && e2.Column === 2 && e2.Orientation === "HORIZONTAL",
        "the bar chart body", JSON.stringify(e2));
      const gs = pg.Layout.Groups.Group;
      ok(pg.AurenaLobby === true && pg.PageTitle === "Order desk" && lws[4].path === "lobby:save/" + pg.PageId && gs.length === 2 && gs[0].IsSeparator === true && gs[0].SeparatorTitle === "ORDERS" &&
        gs[1].Elements.Counter.map((x) => x.ID + "@" + x.Column).join() === e1.ID + "@0," + LB.el1 + "@1" && gs[1].Elements.BarChart[0].ID === e2.ID, "the page: a separator, then one row of three", JSON.stringify(pg.Layout));
      ok(!/keyType|Objid|ElementType/.test(JSON.stringify(pg)), "elements on the page carry no save-only or row keys");
      ok(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(pg.PageId) && d1.ID !== d2.ID && e1.ID !== e2.ID && e1.ID !== pg.PageId, "every id is a fresh UUID");
      has(r, "Lobby page \"Order desk\" " + pg.PageId, "read back");
      has(r, "  -- ORDERS --", "with its separator");
      has(r, "Counter \"OPEN ORDERS\" " + LB.el1, "and the element placed by id");
      newPage = pg.PageId;
    } catch (x) { ok(false, "the saved bodies could not be checked", x.message); }
    has(await L.lobby(hub, {}), "2 lobby pages", "the list has it");

    // a data source that fails its test run saves nothing
    const n2 = lw().length;
    r = await L.lobby(hub, { title: "Broken desk", elements: [{ type: "Counter", title: "N", sql: { view: "BROKEN", columns: [{ column: "COUNT(*)", name: "N" }] } }], apply: true });
    has(r, "failed their test run, so nothing was saved", "a failing data source stops it");
    has(r, "ORA-00942", "with IFS's own error");
    ok(lw().length === n2, "and nothing was saved");

    // a save refused half way says what it left behind
    r = await L.lobby(hub, { title: "Half desk", elements: [{ type: "Counter", title: "REFUSE ME", sql: { view: "customer_order", columns: [{ column: "COUNT(*)", name: "N" }] } }], apply: true });
    has(r, "FAILED (500", "a refused element save stops the run");
    has(r, "HTTP 500 on POST web/server/lobby/page/elementinfo/", "with the lobby call that failed");
    const orphan = (/Saved before it: data source ([0-9a-f-]{36})/.exec(r) || [])[1];
    ok(orphan && st.lb.ds[orphan], "and names the data source it saved", r);
    r = await L.lobby(hub, { remove: true, data_source_id: orphan, apply: true });
    has(r, "Removed data source " + orphan, "which remove takes away");
    ok(!st.lb.ds[orphan], "gone");

    // remove: what is kept
    r = await L.lobby(hub, { remove: true, element_id: LB.el1 });
    has(r, "Nothing to remove for element " + LB.el1, "an element on pages is kept");
    has(r, "is on page(s) " + LB.pg1 + ", " + newPage, "naming the pages");
    has(await L.lobby(hub, { remove: true, data_source_id: LB.ds1 }), "is used by element(s) " + LB.el1, "a data source in use is kept");
    has(await L.lobby(hub, { remove: true, element_id: LB.el2 }), "is locked (an IFS one)", "a locked element is never removed");
    has(await L.lobby(hub, { remove: true }), "needs page_id, element_id or data_source_id", "remove needs an id");

    // remove the new page with its parts
    const n3 = lw().length;
    r = await L.lobby(hub, { remove: true, page_id: newPage, with_parts: true });
    has(r, "Dry run", "remove dry run");
    has(r, "kept: element \"OPEN ORDERS\" " + LB.el1 + " is on page(s) " + LB.pg1, "an element another page shows is kept");
    ok(lw().length === n3, "a dry run removes nothing");
    r = await L.lobby(hub, { remove: true, page_id: newPage, with_parts: true, apply: true });
    has(r, "Removed lobby page \"Order desk\" " + newPage, "page removed");
    const rws = lw().slice(n3);
    const rseq = rws.map((l) => l.method + " " + l.path.replace(/[0-9a-f-]{36}/g, "<id>"));
    ok(rseq.join(" | ") === "DELETE lobby:remove/<id> | DELETE lobby:element/<id> | DELETE lobby:element/<id> | DELETE lobby:data-source/delete/<id> | DELETE lobby:data-source/delete/<id>", "the page, its two new elements, then their data sources", rseq.join(" | "));
    const rb = (i) => (rws[i] && rws[i].body) || {};
    ok(/^PG-OBJ-/.test(rb(0).Objid) && /^EL-OBJ-/.test(rb(1).Objid) && rb(3).ID && /^DS-OBJ-/.test(rb(3).Objid), "deletes send what the read returned", JSON.stringify(rws.map((l) => l.body && l.body.Objid)));
    ok(!st.lb.pages[newPage] && st.lb.pages[LB.pg1] && st.lb.els[LB.el1] && st.lb.ds[LB.ds1] && Object.keys(st.lb.ds).length === 1 && Object.keys(st.lb.els).length === 2, "only the new page's own parts went", JSON.stringify(Object.keys(st.lb.els)));
    has(await L.lobby(hub, { remove: true, page_id: LB.pg1 }), "Its elements and their data sources are kept", "without with_parts the parts stay");

    await require("./describe")(ok, has, lacks, { hub, st, L });
  } finally {
    server.close();
  }
};
