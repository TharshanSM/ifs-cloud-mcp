"use strict";
// The live and admin tools against a stub IFS Cloud on 127.0.0.1: the
// gateway's 401 naming the realm, Keycloak's discovery document, a sign-in
// page that redirects back with a code, the token endpoint, and the
// projection calls the tools make. Every name and value here is made up.

const http = require("http");
const fs = require("fs");
const os = require("os");
const crypto = require("crypto");
const path = require("path");

const HOME = path.resolve(__dirname, "..");
const { checkHost, envFromHost } = require(path.join(HOME, "lib/hosts"));
const { Hub, call, errText } = require(path.join(HOME, "lib/client"));
const { Session } = require(path.join(HOME, "lib/auth"));
const { Response, ReadableStream } = globalThis;
const tools = require(path.join(HOME, "lib/tools"));
const A = require("./access");
// Every tool function the tests call, live and admin.
const FNS = Object.assign({}, tools, require(path.join(HOME, "lib/admin")),
  { permissions: require(path.join(HOME, "lib/permissions")).permissions, pageConfig: require(path.join(HOME, "lib/pageconfig")).pageConfig });
// The tools as the tests call them: the stub tags each call it gets with the
// tool that sent it, for the coverage check at the end (tests run one at a time).
const TOOL_OF = { sql: "ifs_env_sql", exportCsv: "ifs_env_export_csv", describe: "ifs_env_describe", navigator: "ifs_env_navigator", events: "ifs_env_events",
  customFields: "ifs_env_custom_fields", createEvent: "ifs_env_create_event", setAction: "ifs_env_set_action", createCustomField: "ifs_env_create_custom_field",
  removeEvent: "ifs_env_remove_event", removeCustomField: "ifs_env_remove_custom_field", publishCustomFields: "ifs_env_publish_custom_fields",
  quickReport: "ifs_env_quick_report", lobby: "ifs_env_lobby",
  acp: "ifs_env_acp", workflows: "ifs_env_workflows", permissions: "ifs_env_permissions", pageConfig: "ifs_env_page_config" };
let calling = null;
const L = Object.assign({}, FNS);
for (const [fn, tool] of Object.entries(TOOL_OF)) L[fn] = async (...a) => { calling = tool; try { return await FNS[fn](...a); } finally { calling = null; } };
const compat = require(path.join(HOME, "lib/compat"));

const REALM = "acmecfg";
const b64url = (s) => Buffer.from(s).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function stubIfs() {
  const st = {
    log: [], tokens: new Set(), codes: {}, refreshes: 0, flaky: 1, origin: "",
    events: [{ EventLuName: "CustomerOrder", EventId: "C_ORDER_CHECK", EventDescription: "Checks an order", EventEnable: true, EventTableName: "CUSTOMER_ORDER_TAB", NewRow: false, ModifyRow: true, RemoveRow: false }],
    actions: [{ EventLuName: "CustomerOrder", EventId: "C_ORDER_CHECK", ActionNumber: "1", FndEventActionType: "ExecuteOnlineSQL", ActionEnable: true, Description: "Check", SqlStatement: "BEGIN\n  NULL;\nEND;", Condition: "" }],
    columns: { CUSTOMER_ORDER_TAB: [{ ColumnName: "ORDER_NO", OldValue: false, NewValue: true, DataType: "STRING" }, { ColumnName: "ROWSTATE", OldValue: false, NewValue: false, DataType: "STRING" }] },
    attrs: [], reports: {}, staged: {}, qrStage: 0, nextQr: 77, published: [], pkg: {}, cfg: {},
    lb: lobbySeed(), lbn: 0,
    perm: A.permSeed(), pc: A.pageSeed(),
    nav: navSeed(),
  };
  const jwt = (claims) => b64url('{"alg":"none"}') + "." + b64url(JSON.stringify(claims)) + ".x";
  const issue = () => {
    const access = jwt({ iss: st.origin + "/auth/realms/" + REALM, azp: "IFS_Cloud_MCP", preferred_username: "TESTER@example.com", exp: Math.floor(Date.now() / 1000) + 300, n: crypto.randomBytes(4).toString("hex") });
    st.tokens.add(access);
    return { access_token: access, refresh_token: "refresh-" + st.tokens.size, expires_in: 300 };
  };
  const json = (res, status, body, headers) => { res.writeHead(status, Object.assign({ "Content-Type": "application/json" }, headers || {})); res.end(body == null ? "" : JSON.stringify(body)); };
  const qrTag = (r) => (st.tagged ? { "@odata.etag": "W/\"" + (r.version || 0) + "\"" } : {});   // a Quick Report's version, in a list too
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
    st.log.push({ method: req.method, path: p, body, ifMatch: req.headers["if-match"], tool: calling });
    const m = req.method;
    let x;

    if (m === "GET" && p.startsWith("Blocked.svc/")) { res.writeHead(403, { "Content-Type": "text/html" }); return res.end("<!DOCTYPE html><html><title>403 - The server understood the request, but is refusing to authorize it</title></html>"); }
    if (m === "GET" && p.startsWith("Secret.svc/")) return json(res, 403, { error: { code: "SE_UNAUTHORIZED", message: "Insufficient privileges." } });
    if (m === "GET" && p.startsWith("Flaky.svc/")) { if (st.flaky-- > 0) return json(res, 500, { error: { code: "MI_MODIFIED_ERROR", message: "Cached Service metadata is outdated" } }); return json(res, 200, { value: [{ A: 1 }] }); }
    if (m === "GET" && p.startsWith("Widgets.svc/WidgetSet")) return json(res, 200, { "@odata.context": "x", "@odata.nextLink": "Widgets.svc/WidgetSet?$skip=2", value: [{ "@odata.etag": "W/1", WidgetNo: "W1" }, { "@odata.etag": "W/2", WidgetNo: "W2" }] });

    if (m === "GET" && st.reads && p in st.reads) return json(res, 200, st.reads[p]);   // any other read a test wants answered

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
      if (m === "DELETE") {
        const k = x[1] + "." + x[2] + "." + x[3];
        if (st.pkg[k]) return json(res, 500, { error: { code: "DATABASE_ERROR", message: "Database error occurred. Contact administrator.", details: [{ message: "ORA-20110: FndEventAction.ITEM_CONNECTED_TO_PKG: The Event Action cannot be deleted, unless removed from the package \"" + st.pkg[k] + "\"." }] } });
        st.actions = st.actions.filter((y) => y !== a);
        return json(res, 204);
      }
    }
    if ((x = /^CustomEventHandling\.svc\/FndEvents\(EventLuName='([^']*)',EventId='([^']*)'\)$/.exec(p)) && m === "DELETE") {
      const e = evOf(x[1], x[2]);
      if (!e) return json(res, 404, { error: { code: "DATABASE_ERROR", message: "The Event does not exist." } });
      if (st.pkg[x[1] + "." + x[2]]) return json(res, 500, { error: { code: "DATABASE_ERROR", message: "Database error occurred. Contact administrator.", details: [{ message: "ORA-20110: FndEvent.ITEM_CONNECTED_TO_PKG: The Event cannot be deleted, unless removed from the package \"" + st.pkg[x[1] + "." + x[2]] + "\"." }] } });
      if (st.actions.some((a) => a.EventLuName === x[1] && a.EventId === x[2])) return json(res, 400, { error: { code: "DATABASE_ERROR", message: "The event has actions." } });
      st.events = st.events.filter((y) => y !== e);
      return json(res, 204);
    }
    if (m === "POST" && p === "CustomEventHandling.svc/RemovePackage") { delete st.pkg[body.EventLuName + "." + body.EventId]; return json(res, 204); }
    if (m === "POST" && p === "EventActionHandling.svc/RemovePackage") {
      if (typeof body.ActionNumber !== "number") return json(res, 400, { error: { code: "ODP_DESERIALIZATION_ERROR", message: "Error while de-serializing contents.", details: [{ message: "Invalid json type: STRING for Edm.Decimal property: ActionNumber" }] } });
      delete st.pkg[body.EventLuName + "." + body.EventId + "." + body.ActionNumber]; return json(res, 204);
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
    if (m === "GET" && p.startsWith("EntityConfigHandling.svc/CustomLusSet?")) return json(res, 200, { value: st.attrs.length ? [Object.assign({ Lu: "CustomerOrder", LuType: "CUSTOM_FIELD", PublishedDb: "FALSE" }, st.cfg)] : [] });
    if (m === "GET" && p.startsWith("EntityConfigHandling.svc/CustomFieldAttributesSet?")) {
      const an = /AttributeName eq '([^']*)'/.exec(p);
      return json(res, 200, { value: st.attrs.filter((a) => !an || a.AttributeName === an[1]) });
    }
    if (m === "POST" && p === "EntityConfigHandling.svc/CustomAttributesVirtuals") { st.stagedAttr = body; return json(res, 201, Object.assign({ Objkey: "CFK1" }, body)); }
    if (m === "POST" && p === "EntityConfigHandling.svc/CustomAttributesVirtuals(Objkey='CFK1')/IfsApp.EntityConfigHandling.CustomAttributesVirtual_CreateCustomAttributes") {
      st.attrs.push({ Lu: st.stagedAttr.Lu, AttributeName: st.stagedAttr.AttributeName, Prompt: st.stagedAttr.Prompt, DataType: st.stagedAttr.DataType, DataLength: st.stagedAttr.DataLength });
      return json(res, 204);
    }
    if (m === "POST" && (x = /^EntityConfigHandling\.svc\/(ApproveAttribute|DisapproveAttribute|Approve|Publish|RemovePackage|CleanUpData)$/.exec(p))) {
      const at = st.attrs.find((a) => a.Lu === body.Lu && a.AttributeName === body.AttributeName);
      if (x[1] === "ApproveAttribute" && at) at.Used = true;
      if (x[1] === "DisapproveAttribute" && at) at.Used = false;
      if (x[1] === "RemovePackage" && at) at.ApplicationPackage = null;
      if (x[1] === "Approve") st.cfg.UsedDb = true;
      if (x[1] === "Publish") { for (const a of st.attrs) if (a.Lu === body.Lu) a.Published = !!a.Used; st.cfg.SynchronizedDb = true; }
      if (x[1] === "CleanUpData") st.cleanedUp = body;
      return json(res, 204);
    }
    if (m === "DELETE" && (x = /^EntityConfigHandling\.svc\/CustomLusSet\(Lu='(\w+)',LuType=IfsApp\.EntityConfigHandling\.CustomObjectsType'CUSTOM_FIELD'\)\/CustomFieldAttributesArray\(Lu='(\w+)',LuType=IfsApp\.EntityConfigHandling\.CustomObjectsType'CUSTOM_FIELD',AttributeName='(\w+)'\)$/.exec(p))) {
      const at = st.attrs.find((a) => a.Lu === x[2] && a.AttributeName === x[3]);
      if (!at) return json(res, 404, { error: { code: "DATABASE_ERROR", message: "No such attribute." } });
      if (at.ApplicationPackage) return json(res, 500, { error: { code: "DATABASE_ERROR", message: "ORA-20110: CustomFieldAttributes.ITEM_CONNECTED_TO_PKG: unless removed from the package \"" + at.ApplicationPackage + "\"." } });
      if (at.Used) return json(res, 400, { error: { code: "DATABASE_ERROR", message: "An approved attribute cannot be removed." } });
      st.attrs = st.attrs.filter((a) => a !== at);
      return json(res, 204);
    }

    // a projection's own description, as IFS answers it (OData CSDL JSON); st.metaEdit(projection, doc)
    // makes it another release's, st.metaStatus[projection] answers 403 or 404 instead
    if (m === "GET" && (x = /^([A-Za-z]+)\.svc\/\$metadata$/.exec(p))) {
      st.metaReads = (st.metaReads || 0) + 1;
      if (st.metaStatus && st.metaStatus[x[1]]) return json(res, st.metaStatus[x[1]], { error: { code: "X", message: "no" } });
      const doc = csdlFor(x[1]);
      if (!doc) return json(res, 404, { error: { code: "NOT_FOUND", message: "Resource not found" } });
      if (st.metaEdit) st.metaEdit(x[1], doc);
      return json(res, 200, doc);
    }

    // admin: permissions and page configurations (test/access.js), ACPs, workflows
    if (/^(PermissionSetHandling|UserHandling|UserGroupHandling|ConfigurationHandling|AurenaPageDesigner)\.svc\//.test(p)) return A.stub(st, m, p, body, res, json, req.headers);
    if (m === "GET" && p.startsWith("AppConfigPackageHandling.svc/AppConfigPackageSet?$filter")) return json(res, 200, { value: [{ PackageId: "C_ORDER_PKG", Description: "Order configuration", Objkey: "k" }] });
    if (m === "GET" && p.startsWith("AppConfigPackageHandling.svc/AppConfigPackageSet")) return json(res, 200, { value: [{ PackageId: "C_ORDER_PKG", Description: "Order configuration" }] });
    if (m === "GET" && p.startsWith("AppConfigPackageHandling.svc/AppConfigPackageItemSet")) return json(res, 200, { value: [{ PackageId: "C_ORDER_PKG", ConfigurationItemId: "C_ORDER_CHECK", ItemTypeDb: "CUSTOM_EVENT", ItemName: "C_ORDER_CHECK" }, { PackageId: "C_ORDER_PKG", ConfigurationItemId: "CustomerOrder-CF$_NOTE", ItemTypeDb: "CUSTOM_FIELD", ItemName: "NOTE" }] });
    if (m === "GET" && p.startsWith("WorkFlowBpmnHandling.svc/WorkflowsDataSet")) return json(res, 200, { value: [{ ProcessKey: "C_ORDER_FLOW", Version: 2, DeployName: "Order flow", EventEnabled: true }] });
    if (m === "GET" && p.startsWith("WorkFlowBpmnHandling.svc/BpmnWorkflowDataSet")) return json(res, 200, { value: [{ ProcessKey: "C_ORDER_FLOW", Version: 1, DeployStatus: "Deployed" }, { ProcessKey: "C_ORDER_FLOW", Version: 2, DeployStatus: "Deployed", LockedStatus: "Locked", LockedUser: "TESTER" }] });
    if (m === "GET" && p.startsWith("WorkFlowBpmnHandling.svc/EventActionDataSet")) return json(res, 200, { value: [{ EventLuName: "CustomerOrder", EventId: "C_ORDER_CHECK", ActionNumber: "3", BpaKey: "C_ORDER_FLOW", BpaTypeLabel: "Workflow", BpaTimingLabel: "After", ActionEnable: true, EventEnable: true }] });

    // the navigator: contains(tolower(Label),'x') and ..., PageType eq '/T' or ..., Id eq N or ...
    if (m === "GET" && p.startsWith("ClientNavigator.svc/NavigatorEntries?")) {
      const words = [...p.matchAll(/contains\(tolower\(Label\),'((?:[^']|'')*)'\)/g)].map((x) => x[1].replace(/''/g, "'"));
      const kinds = [...p.matchAll(/PageType eq '([^']*)'/g)].map((x) => x[1]);
      const ids = [...p.matchAll(/\bId eq (\d+)/g)].map((x) => Number(x[1]));
      const rows = st.nav.filter((e) => words.every((w) => e.Label.toLowerCase().indexOf(w) >= 0) && (!kinds.length || kinds.indexOf(e.PageType) >= 0) && (!ids.length || ids.indexOf(e.Id) >= 0));
      return json(res, 200, { "@odata.count": rows.length, value: rows });
    }

    // quick reports: real state, so the scratch report and user reports live side by side
    if (m === "GET" && p.startsWith("QuickReportHandling.svc/ReportCategorySet")) return json(res, 200, { value: [{ CategoryId: 1, Description: "Sales" }, { CategoryId: 2, Description: "Finance" }] });
    if (m === "GET" && p.startsWith("QuickReportHandling.svc/QuickReportSet?")) {
      const sw = /startswith\(tolower\(Description\),'([^']*)'\)/.exec(p), eq = /tolower\(Description\) eq '([^']*)'/.exec(p);
      return json(res, 200, { value: Object.values(st.reports).filter((r) => (!sw || r.Description.toLowerCase().startsWith(sw[1])) && (!eq || r.Description.toLowerCase() === eq[1])).map((r) => Object.assign(qrTag(r), r)) });
    }
    if ((x = /^QuickReportHandling\.svc\/QuickReportSet\(QuickReportId=(\d+)\)(\?\$select=[A-Za-z,]+)?$/.exec(p))) {
      const r = st.reports[x[1]];
      if (!r) return json(res, 404, { error: { code: "DATABASE_ERROR", message: "The Quick Report does not exist." } });
      const tag = () => qrTag(r);
      if (m === "GET") return st.noReadBack && st.noReadBack === r.Description ? json(res, 503, { error: { code: "DOWN", message: "Not now." } }) : json(res, 200, Object.assign(tag(), r));
      if (m === "DELETE") {
        if (r.inPackage) return json(res, 500, { error: { code: "DATABASE_ERROR", message: "ORA-20110: QuickReport.ITEM_CONNECTED_TO_PKG: The Quick Report cannot be deleted, unless removed from the package \"" + r.inPackage + "\"." } });
        delete st.reports[x[1]];
        return json(res, 200, {});
      }
      if (m === "PATCH") {
        if (/BROKEN/.test(body.SqlExpression || "")) return json(res, 400, { error: { code: "DATABASE_ERROR", message: "ORA-00942: table or view does not exist" } });
        if (st.tagged) {
          const old = () => req.headers["if-match"] !== "*" && req.headers["if-match"] !== tag()["@odata.etag"];
          const refuse = (status, code, what) => { st.refused = (st.refused || 0) + 1; return json(res, status, { error: { code: status === 412 ? "DB_OBJECT_MODIFIED" : "DATABASE_ERROR", message: "Refused.", details: [{ code, message: "ORA-" + code + ": QuickReport." + what }] } }); };
          if (old() || st.alwaysOld) return refuse(412, 20114, "FND_MODIFIED");
          if (r.locked) return refuse(500, 20113, "FND_LOCKED");
          r.locked = true;
          await new Promise((ok) => setTimeout(ok, 5));
          r.locked = false;
          r.version = Math.floor(Date.now() / st.tagged);
        }
        if (st.badSql && st.badSql.test(body.SqlExpression || "")) return json(res, 500, { error: { code: "DATABASE_ERROR", message: "Database error occurred. Contact administrator.", details: [{ message: "ORA-20105: QuickReport.SQL_EXPRESSION: Sql Expression is wrong [" + body.SqlExpression + "]." }] } });
        Object.assign(r, body); st.sql = r.SqlExpression; (st.sqlLog = st.sqlLog || []).push(st.sql);
        // the columns IFS works out from the SQL - given here only for the stale-cache tests
        if (/STALE_TEST/.test(st.sql)) r.DataTypesAttr = "!QUICK_REPORT\n$FRESH_COL=STRING\n";
        else if (/EXPR_TEST/.test(st.sql)) r.DataTypesAttr = "!QUICK_REPORT\n$COUNT(*)=NUMBER\n$'A'||'B'=STRING\n";
        else if (/LEFT_OUT_TEST/.test(st.sql)) r.DataTypesAttr = "!QUICK_REPORT\n" + (/ALONE/.test(st.sql) ? "" : "$ORDER_NO=STRING\n") + "$OBJKEY=STRING\n$OBJID=ROWID\n";
        else delete r.DataTypesAttr;
        return st.tagged ? json(res, 200, Object.assign(tag(), r)) : json(res, 204);
      }
    }
    if (m === "POST" && p === "QuickReportHandling.svc/QuickReportVirtualSet") { const k = "QRK" + (++st.qrStage); st.staged[k] = body; return json(res, 201, Object.assign({ Objkey: k }, body)); }
    if (m === "POST" && p === "QuickReportHandling.svc/SaveNewAction") {
      const b = st.staged[body.Objkey];
      if (!b) return json(res, 400, { error: { code: "DATABASE_ERROR", message: "No staged report." } });
      if (/BROKEN/.test(b.SqlExpression || "")) return json(res, 400, { error: { code: "DATABASE_ERROR", message: "ORA-00942: table or view does not exist" } });
      const id = st.nextQr++;
      if (st.lagNext) { (st.lag = st.lag || {})[id] = st.lagNext; st.lagNext = 0; }
      st.reports[id] = { QuickReportId: id, Description: b.Description, QrType: b.QrType, SqlExpression: b.SqlExpression, Comments: b.Comments || null, CategoryId: b.CategoryId != null ? b.CategoryId : null, ProjectionName: "QuickReports" };
      return json(res, 200, { value: id });
    }
    if (m === "POST" && /QuickReportVirtual_CleanupVirtualEntity$/.test(p)) return st.failCleanup ? json(res, 500, { error: { code: "X", message: "cleanup refused" } }) : json(res, 204);
    if (m === "POST" && p === "QuickReportHandling.svc/PublishAction") { st.published.push(body.QuickReportId); return json(res, 204); }
    // a report IFS has saved but not registered yet: its projection is not there for st.lag[id] reads
    if (m === "GET" && (x = /^QuickReports\.svc\/QuickReport_(\d+)\(/.exec(p)) && st.lag && st.lag[x[1]] > 0) {
      st.lag[x[1]]--;
      return json(res, 400, { error: { code: "REQUEST_ERROR", message: "Malformed Request. | Cannot find EntitySet, Singleton, ActionImport or FunctionImport with name 'QuickReport_" + x[1] + "'." } });
    }
    if (m === "GET" && (x = /^QuickReports\.svc\/QuickReport_(\d+)\(/.exec(p)) && st.reports[x[1]]) {
      st.qrReads = (st.qrReads || 0) + 1;
      // IFS's cache of the metadata lagging the save
      if (st.outdated > 0) { st.outdated--; return json(res, 503, { error: { code: "MI_MODIFIED_ERROR", message: "Cached Service metadata is outdated" } }); }
      // a query that answers its own name, from the projection cached for the report's version;
      // st.onRead: what another program does while the rows are read
      const rep = st.reports[x[1]];
      if (/ECHO/.test(st.sql || "") || (st.tagged && st.cached && st.cached.version === rep.version)) {
        if (!st.cached || st.cached.version !== rep.version || !st.tagged) st.cached = { version: rep.version, sql: rep.SqlExpression };
        const name = (/ECHO (\w+)/.exec(st.cached.sql) || [])[1] || "someone else's";
        await new Promise((ok) => setTimeout(ok, 5));
        if (st.onRead) st.onRead(rep);
        return json(res, 200, { value: [{ C1_TAG: name }] });
      }
      // IFS's cache of the report's projection lagging the PATCH: the previous answer, st.stale.reads times
      if (st.stale && st.stale.reads > 0) { st.stale.reads--; return json(res, 200, { value: st.stale.rows }); }
      if (/STALE_TEST/.test(st.sql || "")) return json(res, 200, { value: [{ "@odata.etag": "e", C1_FRESH_COL: "fresh" }] });
      // the release check: a view's columns asked for no rows, and the module register
      if (/ WHERE 1 = 0$/.test(st.sql || "")) return json(res, 200, { value: [] });
      if (/FROM module WHERE module = 'FNDBAS'/.test(st.sql || "")) return json(res, 200, { value: [{ C1_VERSION: st.release || "25.1.0" }] });
      if (/LEFT_OUT_TEST/.test(st.sql || "")) return /ALONE/.test(st.sql) ? json(res, 400, { error: { code: "REQUEST_ERROR", message: "Malformed Request." } }) : json(res, 200, { value: [{ C1_ORDER_NO: "A1" }] });
      if (/LOGIN_TEST/.test(st.sql || "")) return json(res, 200, { value: st.loginRows });
      if (/EXPR_TEST/.test(st.sql || "")) return json(res, 200, { value: [{ C1_COUNT___: 3, C2__A____B_: "ab" }] });
      // the CSV export: awkward values, an empty answer, and an answer in two pages
      if (/CSV_TEST/.test(st.sql || "")) return json(res, 200, { value: [
        { "@odata.etag": "e", C1_ORDER_NO: "A1", C2_NOTE: "say \"hi\", ok", C3_FORMULA: "=1+1", C4_AMOUNT: -5, C5_TEXT: "-x", C6_EMPTY: null },
        { C1_ORDER_NO: "B2", C2_NOTE: "line1\nline2", C3_FORMULA: "@SUM", C4_AMOUNT: 12.5, C5_TEXT: "-12", C6_EMPTY: "" }] });
      if (/CSV_EMPTY/.test(st.sql || "")) return json(res, 200, { value: [] });
      if (/CSV_PAGED/.test(st.sql || "")) {
        if (/skiptoken=2/.test(p)) return json(res, 200, { value: [{ C1_N: 3 }, { C1_N: 4 }] });
        return json(res, 200, { "@odata.nextLink": st.origin + "/main/ifsapplications/projection/v1/QuickReports.svc/QuickReport_" + x[1] + "()?$skiptoken=2", value: [{ C1_N: 1 }, { C1_N: 2 }] });
      }
      if (/dictionary_sys_/i.test(st.sql || "")) return json(res, 200, { value: require("./describe").dictionary(st.sql) });
      if ((x = /FROM fnd_event e, app_config_package_item i, app_config_package p WHERE .* AND e\.event_lu_name = '(\w+)' AND e\.event_id = '(\w+)' UNION ALL/.exec(st.sql || ""))) {
        if (st.pkgFail) return json(res, 400, { error: { code: "DATABASE_ERROR", message: "ORA-00942: table or view does not exist" } });
        const [, lu, id] = x, rows = [];
        if (st.pkg[lu + "." + id]) rows.push({ C1_KIND: "EVENT", C2_ACTION_NUMBER: null, C3_PACKAGE_NAME: st.pkg[lu + "." + id] });
        for (const a of st.actions) if (a.EventLuName === lu && a.EventId === id && st.pkg[lu + "." + id + "." + a.ActionNumber]) rows.push({ C1_KIND: "ACTION", C2_ACTION_NUMBER: a.ActionNumber, C3_PACKAGE_NAME: st.pkg[lu + "." + id + "." + a.ActionNumber] });
        return json(res, 200, { value: rows });
      }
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
  st.log.push({ method: m, path: "lobby:" + p.split("?")[0], body, tool: calling });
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
    return { page: Object.assign(without(pg, ["groups"]), { Layout: { Groups: { Group: groups } }, DataSources: dsIds.length ? { SQLDataSource: dsIds.map((d) => L.ds[d]) } : {} }) };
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
      // as IFS: every group, a heading's too, has Elements, or the save fails
      if (!g.Elements) return json(res, 500, { errorCode: "OTHER_ERROR", code: "OTHER_ERROR", stackTrace: { stackTrace: [{ methodName: "removeProjectionAndGraphDatasources", fileName: "CompositePage.java", lineNumber: 411 }] } });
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
  fetch(url, { redirect: "manual" }).then((r) => { st.callbackUrl = r.headers.get("location"); return fetch(st.callbackUrl); }).catch((e) => { st.browserError = e.message; });
  return true;
};

// A projection's CSDL JSON as IFS gives it, holding what the tools need of it
// (lib/compat.js) - so a test can take one thing away and see what happens.
// null for a projection no tool uses.
function csdlFor(proj) {
  const ns = "IfsApp." + proj;
  const schema = {}, container = { $Kind: "EntityContainer" };
  const type = (name) => (schema[name] = schema[name] || { $Kind: "EntityType", $Key: ["Objkey"] });
  let any = false;
  for (const n of new Set([].concat(...Object.values(compat.NEEDS)))) {
    const need = compat.parseNeed(n);
    if (need.kind !== "projection" || need.projection !== proj) continue;
    any = true;
    if (need.params.length) {
      schema[need.name] = [{ $Kind: "Action", $Parameter: need.params.map((p) => ({ $Name: p, $Type: "Edm.String" })) }];
      container[need.name] = { $Action: ns + "." + need.name };
      continue;
    }
    const tn = need.name + "Type";
    container[need.name] = { $Collection: true, $Type: ns + "." + tn };
    const ty = type(tn);
    if (!need.member) { for (const pr of need.props) ty[pr] = { $Type: "Edm.String" }; continue; }
    if (need.props.length) {
      ty[need.member] = { $Kind: "NavigationProperty", $Type: ns + "." + need.member + "Type", $Collection: true };
      const target = type(need.member + "Type");
      for (const pr of need.props) target[pr] = { $Type: "Edm.String" };
    } else {
      schema[need.member] = [{ $Kind: "Action", $IsBound: true, $Parameter: [{ $Name: "it", $Type: ns + "." + tn }] }];
    }
  }
  if (!any) return null;
  schema.Container = container;
  return { $Version: "4.01", $EntityContainer: ns + ".Container", [ns]: schema };
}

// A navigator: two folders deep, one screen in two menus, an assistant not
// granted, a lobby, an internal page with its own route, and a folder whose
// label matches (folders are never listed).
function navSeed() {
  const e = (Id, ParentId, Label, PageType, Client, Page, Projection, extra) => Object.assign({ Id, ParentId, Label, PageType, Client: Client || null, Page: Page || null, Projection: Projection || null, EntryGranted: true, HomeForEntity: null, Hidden: false, ScopeId: "global" }, extra || {});
  return [
    e(1, 0, "Sales", null), e(2, 1, "Order", null), e(10, 0, "Service", null),
    e(3, 2, "Customer Order", "/Page", "CustomerOrder", "Form", "CustomerOrderHandling", { HomeForEntity: "CustomerOrder" }),
    e(4, 10, "Customer Order", "/Page", "CustomerOrder", "Form", "CustomerOrderHandling"),
    e(5, 2, "Copy Customer Order", "/Assistant", "CopyCustomerOrder", "Assistant", "CopyCustomerOrder", { EntryGranted: false }),
    e(6, 2, "Order Lobby", "/Lobby", "OrderNavigator", "abc-123", "OrderNavigator"),
    e(7, 2, "Reservations for Customer Order Line", "/Internal", "Res", "page/Res/Form?initcontext=Source:'Line'", "Res"),
    e(8, 1, "Customer Order Analysis", null),
  ];
}

module.exports = async function liveTests(ok, has, lacks) {
  // ---- hosts: PROD and anything unidentified are refused
  ok(checkHost("acme.ifs.cloud").error && /PRODUCTION/.test(checkHost("acme.ifs.cloud").error), "a bare host is PROD and refused");
  ok(checkHost("acme-prod.ifs.cloud").error, "an unknown suffix reads as PROD and is refused");
  ok(checkHost("acme.ifs.cloud", { allowProd: true }).env.id === "prod" && checkHost("acme-cfg.ifs.cloud", { allowProd: true }).env.id === "cfg", "PROD is allowed, as PROD, only when its environment allows it");
  has(checkHost("acme.ifs.cloud").error, "only if you allow it in config.json (\"allow_prod\": true on that environment), and then only reads it", "the refusal says how PROD can be read");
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
  const hub = new Hub({ environments: { CFG: { host: "acme-cfg.ifs.cloud", port: 0 } } }, { originFor: () => st.origin, openBrowser: browser(st), saveGapMs: 0, qrRunWaitMs: 0 });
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

    // a reload of the "Signed in" tab still gets an answer, and does not spend the code again
    const tokensBefore = st.log.filter((e) => e.method === "TOKEN").length;
    const reload = await fetch(st.callbackUrl);
    const reloadText = await reload.text();
    ok(reload.status === 200 && /Already signed in to CFG as TESTER@example\.com/.test(reloadText), "a reload of the callback after the sign-in says so instead of 'refused to connect'", reload.status + " " + reloadText);
    ok(st.log.filter((e) => e.method === "TOKEN").length === tokensBefore, "and exchanges no code");

    // no browser opened: the call that starts the sign-in hands back its address soon; a later call waits longer
    const quiet = new Hub({ environments: { CFG: { host: "acme-cfg.ifs.cloud", port: 0 } } }, { originFor: () => st.origin, openBrowser: () => true, waits: { first: 60, next: 400 } });
    let t0 = Date.now(), msg = "";
    try { await L.login(quiet, {}); } catch (e) { msg = e.message; }
    const firstMs = Date.now() - t0;
    ok(/Waiting for the sign-in to CFG in your browser\. .* or it opened in the wrong browser or profile, open this address in the one where you use IFS: http:\/\/127\.0\.0\.1:\d+\/auth\/realms\/\w+\/protocol\/openid-connect\/auth\?/.test(msg) && firstMs < 350, "a sign-in nobody finishes hands back its address after the first, short wait, for the right browser", firstMs + "ms " + msg);
    has(L.status(quiet), "sign-in open in the browser", "status says the sign-in is open");
    t0 = Date.now(); msg = "";
    try { await L.login(quiet, {}); } catch (e) { msg = e.message; }
    ok(/open this address/.test(msg) && Date.now() - t0 >= 350, "the next call waits the longer time for the same sign-in", (Date.now() - t0) + "ms");
    // the person cancels it in the browser: the listener answers, the login fails, a reload says it is over
    const qs = quiet.session("CFG"), qurl = new URL(qs.pending.url), qstate = qurl.searchParams.get("state");
    const qcb = new URL(qurl.searchParams.get("redirect_uri"));
    qcb.searchParams.set("state", qstate); qcb.searchParams.set("error", "access_denied");
    const cancelled = await fetch(qcb);
    ok(cancelled.status === 400 && /Sign-in failed - access_denied/.test(await cancelled.text()) && !qs.pending, "a cancelled sign-in ends it", cancelled.status);
    const again = await fetch(qcb);
    has(await again.text(), "This sign-in is over. Ask your AI assistant to sign in to CFG again.", "and a reload says it is over");
    ok((await fetch(st.callbackUrl).catch(() => ({ status: "refused" }))).status === "refused", "a new sign-in closed the earlier one's lingering listener");

    {
      // ---- IFS's sign-in details: asked once more when IFS does not answer, and then what was wrong is said
      const O = "https://acme-cfg.ifs.cloud", I = O + "/auth/realms/acme", OLD = "/auth/realms/", NEW = "/realms/";
      const reply = (status, body, headers) => new Response(body || "", { status, headers: headers || {} });
      const doc = (issuer) => reply(200, JSON.stringify({ issuer, authorization_endpoint: issuer + "/a", token_endpoint: issuer + "/t" }));
      const named = () => reply(401, "", { "www-authenticate": "Bearer realm=\"x@" + I + "/\"" }), off = () => { throw Object.assign(new TypeError("fetch failed"), { cause: new Error("connect ETIMEDOUT") }); };
      // gate: what the projections answer; page(prefix, try): what is at the realm's address there
      const details = async (gate, page, realm) => {
        let round = 0; const asked = [];
        const s = new Session({ name: "CFG", host: "acme-cfg.ifs.cloud", origin: O, realm }, { waits: { retry: 7 }, fetch: async (u) => {
          if (u.endsWith("/projection/v1/")) { round++; asked.push("gate"); return gate(round); }
          const p = u.includes(OLD) ? OLD : NEW; asked.push(p); return page(p, round);
        } });
        const real = globalThis.setTimeout, paused = [];
        globalThis.setTimeout = (f, ms, ...rest) => { if (ms === 7) paused.push(ms); return real(f, ms, ...rest); };   // others set timers too
        try { const o = await s.discover(); return { found: o.issuer, asked, paused, kept: s.oidc === o }; } catch (e) { return { why: e.message, asked, paused }; } finally { globalThis.setTimeout = real; }
      };
      const TWICE = " (tried twice). Try again in a minute; if it stays, see whether IFS opens in the browser.", JUST_NOW = "acme-cfg.ifs.cloud does not give its sign-in details just now: ";
      let d = await details(named, (p) => (p === OLD ? doc(I) : reply(404)));
      ok(d.found === I && d.kept && d.asked.join() === "gate," + OLD && !d.paused.length, "found at once: nothing is asked again", JSON.stringify(d));
      d = await details(named, (p) => (p === NEW ? doc(O + "/realms/acme") : reply(404)));
      ok(d.found === O + "/realms/acme" && d.asked.join() === ["gate", OLD, NEW].join() && !d.paused.length, "a newer sign-in server has it at the other address", JSON.stringify(d));
      for (const [what, first] of [["HTTP 503", () => reply(503)], ["HTTP 429", () => reply(429)], ["no answer", off], ["an answer that breaks off", () => reply(200, new ReadableStream({ start(c) { c.error(new Error("terminated")); } }))]]) {
        d = await details(named, (p, round) => (round === 1 ? first() : p === OLD ? doc(I) : reply(404)));
        ok(d.found === I && d.paused.join() === "7", what + " the first time: asked once more after a pause", JSON.stringify(d));
      }
      d = await details((round) => (round === 1 ? off() : named()), () => doc(I));
      ok(d.found === I && d.paused.join() === "7", "also when the first address does not answer", JSON.stringify(d));
      d = await details(off, () => doc(I));
      ok(d.why === "Cannot reach acme-cfg.ifs.cloud: connect ETIMEDOUT" + TWICE && d.asked.join() === "gate,gate", "IFS cannot be reached: said, after two tries", JSON.stringify(d));
      d = await details(named, off);
      ok(d.why === "Cannot reach acme-cfg.ifs.cloud: connect ETIMEDOUT" + TWICE && d.asked.join() === ["gate", OLD, "gate", OLD].join(), "nor a moment later, and the second address is not waited for", JSON.stringify(d));
      d = await details(named, (p) => reply(p === OLD ? 503 : 404));
      ok(d.why === JUST_NOW + "HTTP 503" + TWICE, "IFS is busy or starting: its answer is said, not that the realm is wrong", d.why);
      d = await details(() => reply(502), () => reply(404));
      ok(d.why === JUST_NOW + "HTTP 502" + TWICE, "also at the first address", d.why);
      d = await details(named, (p) => (p === OLD ? reply(200, "<html>") : doc(I)));
      ok(d.why === "Realm acme on acme-cfg.ifs.cloud has no sign-in details (/auth/realms/ no sign-in details in the answer, /realms/ details of another realm)." && !d.paused.length, "what each address gave, and no second try", JSON.stringify(d));
      d = await details(() => reply(401), () => doc(I));
      ok(d.why === "acme-cfg.ifs.cloud did not name its sign-in realm (HTTP 401, no realm in WWW-Authenticate). Set \"realm\" for CFG in config.json." && d.asked.join() === "gate", "IFS names no realm", JSON.stringify(d));
      d = await details(() => reply(401), (p) => (p === OLD ? doc(I) : reply(404)), "acme");
      ok(d.found === I, "the one of config.json is used then", JSON.stringify(d));
      d = await details(() => reply(401), () => reply(404), "acem");
      ok(d.why === "Realm acem on acme-cfg.ifs.cloud has no sign-in details (/auth/realms/ HTTP 404, /realms/ HTTP 404). Its name comes from \"realm\" for CFG in config.json.", "and a wrong one there is said", d.why);
      d = await details(named, () => reply(200, JSON.stringify({ issuer: I, authorization_endpoint: I + "/a", token_endpoint: "https://elsewhere.test/t" })));
      ok(d.why === "The discovery document's token_endpoint is on https://elsewhere.test, not " + O + " - refusing it.", "an address on another host is refused", d.why);

      // ---- a sign-in is renewed without the browser: kept while IFS does not answer, given up only when IFS refuses
      const fresh = (n) => reply(200, JSON.stringify({ access_token: "new-" + n, refresh_token: "r-" + n, expires_in: 300 }));
      const renewal = async (answers, calls) => {
        let tabs = 0; const asked = [], paused = [];
        const s = new Session({ name: "CFG", host: "acme-cfg.ifs.cloud", origin: O, clientId: "IFS_Cloud_MCP", port: 0 }, { waits: { first: 60, next: 60, retry: 7 }, openBrowser: () => { tabs++; },
          fetch: async (u, o) => { asked.push(new URLSearchParams(o.body).get("refresh_token")); const a = answers[Math.min(asked.length, answers.length) - 1], n = asked.length; await null; return a(n); } });
        s.oidc = { realm: "acme", issuer: I, authUrl: I + "/a", tokenUrl: I + "/t" };
        s.tok = { access: "old", refresh: "r-0", exp: 0, until: null, user: "TESTER" };
        const real = globalThis.setTimeout;
        globalThis.setTimeout = (f, ms, ...rest) => { if (ms === 7) paused.push(ms); return real(f, ms, ...rest); };
        let got;
        try { got = await Promise.all(Array.from({ length: calls || 1 }, () => s.token().catch((x) => x.message))); } finally { globalThis.setTimeout = real; }
        if (s.pending) {   // the person cancels it: its listener closes
          const at = new URL(s.pending.url), back = new URL(at.searchParams.get("redirect_uri"));
          back.searchParams.set("state", at.searchParams.get("state")); back.searchParams.set("error", "access_denied");
          await (await fetch(back)).text();
        }
        const next = async (answer) => { s.io.fetch = answer; return s.token().catch((x) => x.message); };
        return { got, tabs, asked, paused: paused.length, kept: !!s.tok, s, next };
      };
      const said = (x) => JSON.stringify([x.got, x.tabs, x.asked, x.paused, x.kept]);
      let n = await renewal([fresh]);
      ok(n.got[0] === "new-1" && !n.tabs && !n.paused && n.asked.join() === "r-0" && !!n.s.tok && n.s.tok.refresh === "r-1", "renewed at once", said(n));
      for (const [what, first] of [["no answer", off], ["HTTP 503", () => reply(503)], ["a page that is no token", () => reply(200, "<html>")]]) {
        n = await renewal([first, fresh]);
        ok(n.got[0] === "new-2" && !n.tabs && n.paused === 1, what + " once while renewing: asked again, and no sign-in tab", said(n));
      }
      n = await renewal([off]);
      ok(n.got[0] === "Cannot renew the sign-in to CFG just now: no answer from acme-cfg.ifs.cloud (connect ETIMEDOUT), tried twice. The sign-in is kept: try again in a minute." && !n.tabs && n.kept && n.asked.length === 2, "still no answer: said, without a tab", said(n));
      ok(await n.next(async () => fresh(9)) === "new-9", "and the next call renews the sign-in that was kept");
      n = await renewal([() => reply(502)]);
      ok(n.got[0] === "Cannot renew the sign-in to CFG just now: HTTP 502, tried twice. The sign-in is kept: try again in a minute." && !n.tabs && n.kept, "the same when IFS says that it is busy", said(n));
      n = await renewal([() => reply(400, "{\"error\":\"invalid_grant\"}")]);
      ok(/^Waiting for the sign-in to CFG in your browser/.test(n.got[0]) && n.tabs === 1 && !n.paused && !n.kept && n.asked.length === 1, "IFS refuses: the sign-in opens, once", said(n));
      n = await renewal([off, () => reply(400)]);
      ok(n.tabs === 1 && !n.kept && n.asked.length === 2, "also when it refuses the second time", said(n));
      n = await renewal([fresh, () => reply(400)], 3);
      ok(n.got.join() === "new-1,new-1,new-1" && n.asked.join() === "r-0" && !n.tabs, "calls side by side share one renewal: IFS may take a refresh token once", said(n));
      if (n.s.tok) n.s.tok.exp = 0;
      ok(await n.next(async (u, o) => (new URLSearchParams(o.body).get("refresh_token") === "r-1" ? fresh(2) : reply(400))) === "new-2", "and the next renewal is a new one, with the newer token");
      n = await renewal([() => reply(400)], 3);
      ok(n.tabs === 1 && n.asked.length === 1, "refused for calls side by side: one tab", said(n));
    }

    // ---- which browser a sign-in opens, and the address without one
    const opened = [];
    const spy = (url, program) => { opened.push(program); return true; };
    const signIn = async (url) => { const r1 = await fetch(url, { redirect: "manual" }); return (await fetch(r1.headers.get("location"))).text(); };
    const addr = (text) => text.slice(text.indexOf("http"));
    // browser "none": nothing opens, and the first call answers at once with the address
    const none = new Hub({ environments: { CFG: { host: "acme-cfg.ifs.cloud", port: 0, browser: "none" } } }, { originFor: () => st.origin, openBrowser: spy, waits: { first: 5000, next: 5000 } });
    t0 = Date.now(); msg = "";
    try { await L.login(none, {}); } catch (e) { msg = e.message; }
    ok(/^To sign in to CFG, open this address in the browser where you use IFS .* It works for 10 minutes: http:\/\/127\.0\.0\.1:\d+\/auth\/realms\//.test(msg) && Date.now() - t0 < 2000 && opened.length === 0,
      "browser none: no browser opens, and the first call hands back the address at once", (Date.now() - t0) + "ms, opened " + opened.length + ": " + msg.slice(0, 120));
    has(await signIn(addr(msg)), "Signed in to CFG as TESTER@example.com", "the address signs in from whichever browser opens it");
    has(await L.login(none, {}), "Signed in to CFG (acme-cfg.ifs.cloud) as TESTER@example.com", "and the next call finds the sign-in done");
    // link_only: the default browser is configured, but nothing opens
    const dflt = new Hub({ environments: { CFG: { host: "acme-cfg.ifs.cloud", port: 0 } } }, { originFor: () => st.origin, openBrowser: spy, waits: { first: 60, next: 60 } });
    t0 = Date.now();
    r = await L.login(dflt, { link_only: true });
    ok(/^To sign in to CFG, open this address in the browser where you use IFS/.test(r) && opened.length === 0 && Date.now() - t0 < 2000, "link_only answers at once with the address and opens no browser", (Date.now() - t0) + "ms " + r.slice(0, 80));
    has(await signIn(addr(r)), "Signed in to CFG as TESTER@example.com", "and that address signs in");
    has(await L.login(dflt, { link_only: true }), "Signed in to CFG (acme-cfg.ifs.cloud) as TESTER@example.com", "link_only when already signed in says so");
    // a sign-in already open in the (wrong) default browser: link_only gives that same address
    const d2 = new Hub({ environments: { CFG: { host: "acme-cfg.ifs.cloud", port: 0 } } }, { originFor: () => st.origin, openBrowser: spy, waits: { first: 60, next: 60 } });
    msg = "";
    try { await L.login(d2, {}); } catch (e) { msg = e.message; }
    ok(opened.length === 1 && opened[0] === null, "the default browser is opened with no program of its own", JSON.stringify(opened));
    r = await L.login(d2, { link_only: true });
    ok(addr(r) === addr(msg) && /^To sign in to CFG, open this address/.test(r) && opened.length === 1, "link_only during an open sign-in hands back its address and opens nothing more", r.slice(0, 80));
    has(await signIn(addr(r)), "Signed in to CFG as TESTER@example.com", "and the sign-in finishes through it");
    // browser: a program with its arguments, at the top for every environment, or one environment's own
    const progHub = new Hub({ browser: ["C:/Browsers/chrome.exe", "--profile-directory=Profile 1"], environments: {
      CFG: { host: "acme-cfg.ifs.cloud", port: 0 }, UAT: { host: "acme-uat.ifs.cloud", browser: "default" },
      DEV: { host: "acme-dev.ifs.cloud", browser: "C:/Browsers/edge.exe" }, TST: { host: "acme-test.ifs.cloud", browser: 5 } } },
      { originFor: () => st.origin, openBrowser: spy, waits: { first: 60, next: 60 } });
    ok(progHub.session("UAT").env.browser === null && JSON.stringify(progHub.session("DEV").env.browser) === '["C:/Browsers/edge.exe"]',
      "an environment's own browser setting wins over the one at the top", JSON.stringify([progHub.session("UAT").env.browser, progHub.session("DEV").env.browser]));
    let bad = "";
    try { progHub.session("TST"); } catch (e) { bad = e.message; }
    has(bad, "TST: browser in config.json is \"none\", a program, or [program, its arguments...]", "a browser setting of another kind is refused, saying what it may be");
    msg = "";
    try { await L.login(progHub, { env: "CFG" }); } catch (e) { msg = e.message; }
    ok(JSON.stringify(opened[opened.length - 1]) === '["C:/Browsers/chrome.exe","--profile-directory=Profile 1"]', "the sign-in opens the configured program with its arguments", JSON.stringify(opened[opened.length - 1]));
    has(await signIn(addr(msg)), "Signed in to CFG as TESTER@example.com", "and finishes");
    // a program that is not there: reported in the answer, never a crash
    const { openBrowser } = require(path.join(HOME, "lib/auth"));
    const missing = path.join(os.tmpdir(), "no-such-browser-" + crypto.randomBytes(4).toString("hex") + ".exe");
    const failed = await new Promise((res) => { openBrowser("http://127.0.0.1:1/x", [missing], (e) => res(e.code || e.message)); setTimeout(() => res("no error"), 3000); });
    ok(failed === "ENOENT", "openBrowser reports a program that does not exist instead of crashing", failed);
    const gone = new Hub({ environments: { CFG: { host: "acme-cfg.ifs.cloud", port: 0, browser: [missing] } } }, { originFor: () => st.origin, openBrowser, waits: { first: 400, next: 400 } });
    msg = "";
    try { await L.login(gone, {}); } catch (e) { msg = e.message; }
    has(msg, "(The browser could not be started: ", "the wait's answer says the browser could not be started, with the address");
    has(await signIn(addr(msg).replace(/ \(The browser could not.*$/, "")), "Signed in to CFG as TESTER@example.com", "and the address still signs in");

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
    // a REST action holds its login and keys in the open, and ActionParameters holds them again
    const rest = { EventLuName: "CustomerOrder", EventId: "C_ORDER_CHECK", ActionNumber: "2", FndEventActionType: "RestCall", ActionEnable: true, Description: "Send",
      Method: "POST", RestEndPoint: "https://svc_url:pw-url@acme.test/in?code=code-1&x=1", Authentication: "Basic", AdditionalHeaderParams: "Accept: text/xml, X-Api-Key: key-3\nCookie: id=ck-1", QueryParams: "a=1&token=tok-1", ValidatedPayload: "{}",
      BaseLogin: "svc_acme", BasePassword: "pw-1", AuthApiKey: "key-1", AuthAzureApiKey: "key-2", ClientId: "client-1", ClientSecret: "sec-1", TokenEndPoint: "https://token.acme.test", TokenEndPointParams: "scope=sc-1", RestResource: "res-1",
      UserId: "user-1", RopcPassword: "pw-2", RopcTokenEndPoint: "https://ropc.acme.test", RopcTokenEndPointParams: "scope=sc-2", SomeNewApiKey: "key-4", ActionParameters: "!X\n$AUTH_OPTIONS=Authorization=Basic YWNtZQ==\n" };
    const mail = { EventLuName: "CustomerOrder", EventId: "C_ORDER_CHECK", ActionNumber: "3", FndEventActionType: "EMail", ActionEnable: false, Description: "Tell", ToEmail: "SALES", Subject: "Order", Authentication: null, BaseLogin: null, ClientSecret: "", ActionParameters: "!X\n$TO=SALES\n" };
    st.actions.push(rest, mail);
    r = await L.events(hub, { event: "C_ORDER_CHECK" });
    for (const v of ["svc_url", "pw-url", "code-1", "key-1", "key-2", "key-3", "key-4", "ck-1", "tok-1", "svc_acme", "pw-1", "pw-2", "client-1", "sec-1", "token.acme.test", "ropc.acme.test", "sc-1", "sc-2", "res-1", "user-1", "YWNtZQ"]) ok(!r.includes(v), "a REST action's login is not shown: " + v, r);
    has(r, "RestEndPoint: https://(hidden)@acme.test/in?code=(hidden)&x=1", "its address without them");
    has(r, "Accept: text/xml, X-Api-Key: (hidden)", "its headers without them");
    has(r, "QueryParams: a=1&token=(hidden)", "its query without them");
    has(r, "Authentication: Basic", "how it signs in is shown");
    has(r, "ValidatedPayload: {}", "and what it sends");
    ok(r.split("not shown here").length === 2, "it says once that something is not shown", r);
    has(r, "ToEmail: SALES", "an e-mail action as before");
    has(r, "$TO=SALES", "with its parameters");
    r = await L.events(hub, { search: "order" });
    ok(!r.includes("svc_acme") && r.includes("2 RestCall - Send"), "nor in a search", r);
    // the same in a plain read (ifs_env_get)
    const g = await L.get(hub, { path: "EventActionHandling.svc/FndEventActions?$filter=EventLuName eq 'CustomerOrder' and EventId eq 'C_ORDER_CHECK'" });
    for (const v of ["svc_url", "pw-url", "code-1", "key-1", "key-2", "key-3", "key-4", "ck-1", "tok-1", "svc_acme", "pw-1", "pw-2", "client-1", "sec-1", "token.acme.test", "ropc.acme.test", "sc-1", "sc-2", "res-1", "user-1", "YWNtZQ"]) ok(!g.includes(v), "a plain read does not show " + v, g);
    has(g, '"BasePassword": "(hidden)"', "a plain read says that there is one");
    has(g, '"RestEndPoint": "https://(hidden)@acme.test/in?code=(hidden)&x=1"', "a plain read: the address without them");
    has(g, '"QueryParams": "a=1&token=(hidden)"', "a plain read: the query without them");
    has(g, "$TO=SALES", "a plain read: an e-mail action as before");
    has(g, "(the login and keys of an event's REST action are not shown; they are on the action's page in IFS)", "a plain read says so");
    lacks(g, "(hidden) stands for", "a plain read says it once");
    {
      const H = (path, body) => L.hideLogins(path, body), raw = "!X\n$AUTH_OPTIONS=Authorization=Basic YWNtZQ==\n", A = "EventActionHandling.svc/FndEventActions";
      const untouched = (path, body, what) => { const got = H(path, body); ok(!got.note && JSON.stringify(got.body) === JSON.stringify(body), "a plain read is left as it is: " + what, JSON.stringify(got)); };
      // two other projections return the actions with the login in ActionParameters only
      for (const p of ["AppConfigPackageHandling.svc/FndEventActions?$select=ActionParameters", "EventActionSubscriptionHandling.svc/FndEventActions", "AppConfigPackageHandling.svc/GetCustomEventActions()"]) {
        const got = H(p, { value: [{ EventId: "C_COND", ActionParameters: raw }] });
        ok(got.body.value[0].ActionParameters === "(hidden)" && got.body.value[0].EventId === "C_COND" && /FndEventActionType/.test(got.note), "ActionParameters without the kind of action is not shown: " + p, JSON.stringify(got));
      }
      ok(H("AppConfigPackageHandling.svc/AppConfigPackageItemSet?$expand=CustomEventActionRef", { value: [{ ItemName: "C_COND", CustomEventActionRef: { EventId: "C_COND", ActionParameters: raw } }] }).body.value[0].CustomEventActionRef.ActionParameters === "(hidden)", "nor one read along with another record");
      ok(H("X.svc/Y", { value: [{ FndEventActionType: "RestCall", ClientSecret: "sec-1", UserId: "me-1" }] }).body.value[0].ClientSecret === "(hidden)", "nor in a projection not known here");
      ok(H(A + "?$select=ClientSecret,UserId", { value: [{ ClientSecret: "sec-1", UserId: "me-1" }] }).body.value[0].UserId === "(hidden)", "nor with those fields alone");
      for (const [p, b] of [["/BasePassword", { value: "pw-1" }], ["/BasePassword/$value", "pw-1"], ["/RestEndPoint", { value: "https://me:pw-1@acme.test" }], ["/BaseLogin", { value: "pw-1" }], ["/ActionParameters/$value", "!X pw-1"]]) { const got = H(A + "(EventLuName='CustomerOrder',EventId='C_COND',ActionNumber='8')" + p, b); ok(!JSON.stringify(got).includes("pw-1") && !!got.note, "nor one field on its own: " + p, JSON.stringify(got)); }
      ok(H(A, { value: [{ FndEventActionType: "RestCall", SomeNewApiKey: "key-2", Authentication: "Basic", ValidatedPayload: "{}" }] }).body.value[0].SomeNewApiKey === "(hidden)", "nor a field not known here");
      untouched(A, { value: [{ FndEventActionType: "RestCall", ActionNumber: "8", Authentication: "Basic", ValidatedPayload: "{}", BasePassword: null, ClientSecret: "", RestEndPoint: "https://acme.test/in?x=1" }] }, "a REST action without a login");
      untouched(A, { value: [{ FndEventActionType: "EMail", ToEmail: "SALES", ActionParameters: "!X\n$TO=SALES\n" }, { FndEventActionType: "ExecuteOnlineSQL", SqlStatement: "BEGIN NULL; END;", ActionParameters: "!X\n" }] }, "the other kinds of action");
      untouched("EventActionHandling.svc/FndUsers", { value: [{ Identity: "ALAIN", UserId: "ALAIN" }] }, "users read through the same projection");
      untouched("UserHandling.svc/UserSet", { value: [{ UserId: "ALAIN", ClientId: "A", AuthorizeCode: "7", SessionId: "1", Code: "X", Url: "https://acme.test/?id=1" }] }, "any other record");
      untouched("UserHandling.svc/UserSet(Identity='ALAIN')/UserId", { value: "ALAIN" }, "one field of any other record");
      untouched("X.svc/$metadata", "<edmx/>", "a text");
      untouched("X.svc/Y", null, "nothing");
    }
    st.actions.splice(st.actions.indexOf(rest), 1); st.actions.splice(st.actions.indexOf(mail), 1);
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

    // ---- removing an event: its actions first, then the event; a package holds nothing that is deleted
    const rmCalls = () => st.log.filter((l) => l.method === "DELETE" || /RemovePackage|DisapproveAttribute|CleanUpData|\/Publish$|\/Approve$/.test(l.path)).length;
    st.events.push({ EventLuName: "CustomerOrder", EventId: "C_RM_TEST", EventDescription: "To remove", EventEnable: true, EventTableName: "CUSTOMER_ORDER_TAB", NewRow: true, ModifyRow: false, RemoveRow: false });
    st.actions.push({ EventLuName: "CustomerOrder", EventId: "C_RM_TEST", ActionNumber: "1", FndEventActionType: "ExecuteOnlineSQL", ActionEnable: true, Description: "First", SqlStatement: "BEGIN NULL; END;" },
      { EventLuName: "CustomerOrder", EventId: "C_RM_TEST", ActionNumber: "2", FndEventActionType: "ExecuteOnlineSQL", ActionEnable: false, Description: "Second", SqlStatement: "BEGIN NULL; END;" });
    st.pkg["CustomerOrder.C_RM_TEST"] = "ACME-CFG-01"; st.pkg["CustomerOrder.C_RM_TEST.2"] = "ACME-CFG-01";
    before = rmCalls();
    r = await L.removeEvent(hub, { lu: "CustomerOrder", event_id: "c_rm_test" });
    has(r, "Nothing removed: action 2 is in package ACME-CFG-01; the event is in package ACME-CFG-01. IFS deletes nothing a configuration package holds. To take it out of the package first, pass from_package: true", "a packaged event is refused, naming the package");
    ok(rmCalls() === before, "and nothing is sent");
    r = await L.removeEvent(hub, { lu: "CustomerOrder", event_id: "C_RM_TEST", from_package: true });
    has(r, "Dry run", "remove event dry run");
    has(r, "Event CustomerOrder.C_RM_TEST - enabled, fires on new of CUSTOMER_ORDER_TAB; it goes with its 2 action(s).", "says what goes");
    has(r, "1. delete action 1 (ExecuteOnlineSQL - First)\n   DELETE EventActionHandling.svc/FndEventActions(EventLuName='CustomerOrder',EventId='C_RM_TEST',ActionNumber='1')", "an action without a package is deleted at once");
    has(r, "2. take action 2 out of package ACME-CFG-01\n   POST EventActionHandling.svc/RemovePackage  {\"EventLuName\":\"CustomerOrder\",\"EventId\":\"C_RM_TEST\",\"ActionNumber\":2}", "a packaged action leaves its package first, its number sent as a number");
    has(r, "4. take the event out of package ACME-CFG-01", "then the event leaves its package");
    has(r, "5. delete the event\n   DELETE CustomEventHandling.svc/FndEvents(EventLuName='CustomerOrder',EventId='C_RM_TEST')", "and is deleted last");
    ok(rmCalls() === before, "a dry run deletes nothing");
    // one action only
    r = await L.removeEvent(hub, { lu: "CustomerOrder", event_id: "C_RM_TEST", action_number: "1", apply: true });
    has(r, "Removed action 1 of CustomerOrder.C_RM_TEST on CFG:", "one action removed");
    lacks(r, "delete the event", "the event is left alone"); lacks(r, "out of package", "and so is its package");
    ok(st.actions.filter((a) => a.EventId === "C_RM_TEST").map((a) => a.ActionNumber).join() === "2" && st.events.some((e) => e.EventId === "C_RM_TEST"), "only that action went");
    has(await L.removeEvent(hub, { lu: "CustomerOrder", event_id: "C_RM_TEST", action_number: "7" }), "has no action 7 - nothing to remove", "an unknown action");
    // the package lookup failing: IFS's own refusal stops the run and names the package
    st.pkgFail = true;
    r = await L.removeEvent(hub, { lu: "CustomerOrder", event_id: "C_RM_TEST", apply: true });
    st.pkgFail = false;
    has(r, "Which packages hold them could not be read", "a failed lookup is said");
    has(r, "delete action 2 (ExecuteOnlineSQL - Second) - FAILED (500", "IFS refuses the packaged action");
    has(r, "ITEM_CONNECTED_TO_PKG: The Event Action cannot be deleted, unless removed from the package \"ACME-CFG-01\"", "with IFS's own message");
    has(r, "Stopped at the first failure", "and the run stops");
    ok(st.events.some((e) => e.EventId === "C_RM_TEST"), "the event is still there");
    // all of it
    before = st.log.length;
    r = await L.removeEvent(hub, { lu: "CustomerOrder", event_id: "C_RM_TEST", from_package: true, apply: true });
    has(r, "Removed event CustomerOrder.C_RM_TEST on CFG:", "event removed");
    const eseq = st.log.slice(before).filter((l) => l.method === "DELETE" || /RemovePackage$/.test(l.path)).map((l) => l.method + " " + l.path.split("(")[0]);
    ok(eseq.join(" | ") === "POST EventActionHandling.svc/RemovePackage | DELETE EventActionHandling.svc/FndEventActions | POST CustomEventHandling.svc/RemovePackage | DELETE CustomEventHandling.svc/FndEvents", "the removal sequence", eseq.join(" | "));
    ok(!st.events.some((e) => e.EventId === "C_RM_TEST") && !st.actions.some((a) => a.EventId === "C_RM_TEST"), "the event and its actions are gone");
    has(await L.removeEvent(hub, { lu: "CustomerOrder", event_id: "C_RM_TEST" }), "No event CustomerOrder.C_RM_TEST - nothing to remove", "removing it again");
    has(await L.removeEvent(hub, { lu: "CustomerOrder", event_id: "BAD ID" }), "Give lu and event_id", "an event id is checked");

    // ---- publishing custom fields
    st.attrs.push({ Lu: "CustomerOrder", LuType: "CUSTOM_FIELD", AttributeName: "PICK_NOTE", Prompt: "Pick note", Used: true, Published: false });
    st.cfg = { UsedDb: false, SynchronizedDb: false };
    before = rmCalls();
    r = await L.publishCustomFields(hub, { lu: "CustomerOrder" });
    has(r, "Dry run", "publish dry run");
    has(r, "CustomerOrder: approved, not published yet: PICK_NOTE; the configuration differs from the database.", "what publishing would bring");
    has(r, "with every change approved on it - not only yours", "warns that it publishes everyone's changes");
    has(r, "1. approve CustomerOrder's configuration", "approves the configuration first when it is not");
    has(r, "2. publish CustomerOrder's custom fields\n   POST EntityConfigHandling.svc/Publish  {\"Lu\":\"CustomerOrder\",\"LuType\":\"CUSTOM_FIELD\"}", "then publishes");
    ok(rmCalls() === before, "a dry run sends nothing");
    r = await L.publishCustomFields(hub, { lu: "CustomerOrder", apply: true });
    has(r, "Published CustomerOrder's custom fields on CFG:", "published");
    ok(st.attrs.find((a) => a.AttributeName === "PICK_NOTE").Published === true, "the field is published");
    has(await L.publishCustomFields(hub, { lu: "CustomerOrder" }), "published as approved - nothing to publish", "nothing left to publish");

    // ---- removing a custom field: disapprove, publish without it, out of its package, delete; its data only when asked
    st.attrs.find((a) => a.AttributeName === "PICK_NOTE").ApplicationPackage = "ACME-CFG-01";
    before = rmCalls();
    r = await L.removeCustomField(hub, { lu: "CustomerOrder", attribute: "pick_note" });
    has(r, "Nothing removed: CustomerOrder.PICK_NOTE is in package ACME-CFG-01.", "a packaged field is refused");
    r = await L.removeCustomField(hub, { lu: "CustomerOrder", attribute: "pick_note", from_package: true });
    has(r, "CustomerOrder.PICK_NOTE \"Pick note\" (column CF$_PICK_NOTE) - approved, published, in package ACME-CFG-01.", "says where it stands");
    has(r, "also publishes any other change approved on CustomerOrder", "warns about publishing");
    has(r, "1. disapprove the attribute\n   POST EntityConfigHandling.svc/DisapproveAttribute  {\"Lu\":\"CustomerOrder\",\"LuType\":\"CUSTOM_FIELD\",\"AttributeName\":\"PICK_NOTE\"}", "disapproves first");
    has(r, "2. publish CustomerOrder's custom fields without it", "publishes without it");
    has(r, "3. take it out of package ACME-CFG-01", "leaves its package");
    has(r, "4. delete the attribute\n   DELETE EntityConfigHandling.svc/CustomLusSet(Lu='CustomerOrder',LuType=IfsApp.EntityConfigHandling.CustomObjectsType'CUSTOM_FIELD')/CustomFieldAttributesArray(Lu='CustomerOrder',LuType=IfsApp.EntityConfigHandling.CustomObjectsType'CUSTOM_FIELD',AttributeName='PICK_NOTE')", "deletes it under its configuration");
    has(r, "Column CF$_PICK_NOTE and its data stay", "the data stays unless asked");
    lacks(r, "CleanUpData", "no clean-up without drop_data");
    ok(rmCalls() === before, "a dry run sends nothing");
    r = await L.removeCustomField(hub, { lu: "CustomerOrder", attribute: "PICK_NOTE", from_package: true, drop_data: true, apply: true });
    has(r, "Removed CustomerOrder.PICK_NOTE on CFG:", "field removed");
    has(r, "5. drop the columns no attribute of CustomerOrder uses (CF$_PICK_NOTE with its data, and any an earlier removal left) - done", "its data dropped when asked");
    ok(!st.attrs.some((a) => a.AttributeName === "PICK_NOTE") && st.cleanedUp && st.cleanedUp.CanCleanupAll === false, "gone, and Clean Up Data ran for unused columns only", JSON.stringify(st.cleanedUp));
    // approved, never published: no publish, nothing to drop
    st.attrs.push({ Lu: "CustomerOrder", LuType: "CUSTOM_FIELD", AttributeName: "DRAFT_NOTE", Prompt: "Draft", Used: true, Published: false });
    r = await L.removeCustomField(hub, { lu: "CustomerOrder", attribute: "DRAFT_NOTE", drop_data: true });
    has(r, "approved, not published, in no package", "a field never published");
    lacks(r, "publish CustomerOrder", "is not published to remove it");
    has(r, "drop_data: nothing to drop - it was never published", "and has no column to drop");
    r = await L.removeCustomField(hub, { lu: "CustomerOrder", attribute: "DRAFT_NOTE", apply: true });
    has(r, "Removed CustomerOrder.DRAFT_NOTE on CFG:", "removed");
    has(await L.removeCustomField(hub, { lu: "CustomerOrder", attribute: "DRAFT_NOTE" }), "No custom field DRAFT_NOTE on CustomerOrder - nothing to remove", "removing it again");
    st.cfg = {};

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

    // IFS's cache of the scratch report's projection still holding the previous SQL (two saves in
    // one second share a version): the answer is checked against DataTypesAttr, and saved again
    const saves = () => st.sqlLog.length;
    st.stale = { reads: 1, rows: [{ C1_ORDER_NO: "A1", C2_STATE: "Released" }] };
    let reads0 = st.qrReads, saves0 = saves();
    r = await L.sql(hub, { sql: "SELECT 'fresh' fresh_col FROM dual WHERE 'STALE_TEST' IS NOT NULL" });
    ok(/FRESH_COL\nfresh/.test(r) && !/ORDER_NO/.test(r) && st.qrReads - reads0 === 2 && saves() - saves0 === 2, "an answer with the previous query's columns makes the SQL be saved and read again", (st.qrReads - reads0) + " reads, " + (saves() - saves0) + " saves: " + r);
    st.stale = { reads: 99, rows: [{ C1_ORDER_NO: "A1", C2_STATE: "Released" }] };
    saves0 = saves();
    r = await L.sql(hub, { sql: "SELECT 'fresh' fresh_col FROM dual WHERE 'STALE_TEST' IS NOT NULL" });
    has(r, "IFS answered with an earlier query's result (columns ORDER_NO,STATE, not FRESH_COL) even after 3 saves of the SQL", "and never shown as this query's if it stays stale");
    ok(saves() - saves0 === 3, "three saves at most", saves() - saves0);
    lacks(r, "A1", "no stale rows are shown");
    st.stale = null;
    // the cause, avoided: a save waits until the gap since the last one has passed
    hub.session("CFG").io.saveGapMs = 300;
    let t1 = Date.now();
    await L.sql(hub, { sql: "SELECT 1 FROM dual" });
    await L.sql(hub, { sql: "SELECT 2 FROM dual" });
    ok(Date.now() - t1 >= 300, "two queries in a row are saved at least the gap apart (IFS versions a Quick Report's projection to the second)", (Date.now() - t1) + " ms");
    hub.session("CFG").io.saveGapMs = 0;
    reads0 = st.qrReads;
    r = await L.sql(hub, { sql: "SELECT COUNT(*), 'a' || 'b' FROM dual WHERE 'EXPR_TEST' IS NOT NULL" });
    ok(/COUNT___\t_A____B_\n3\tab/.test(r) && st.qrReads - reads0 === 1, "an unaliased expression's column name matches IFS's (COUNT(*) is COUNT___) at the first read", (st.qrReads - reads0) + " reads: " + r);
    // columns IFS leaves out are no sign of a stale answer
    reads0 = st.qrReads;
    r = await L.sql(hub, { sql: "SELECT order_no, objkey, objid FROM t WHERE 'LEFT_OUT_TEST' IS NOT NULL" });
    ok(/1 rows \(\d+ ms\):\nIFS leaves out a column named OBJID or OBJKEY\. To see it, give it another name, e\.g\. objid AS my_objid\.\nORDER_NO\nA1$/.test(r) && st.qrReads - reads0 === 1, "a column IFS leaves out is named, and the others are shown at the first read", r);
    has(await L.sql(hub, { sql: "SELECT objkey, objid FROM t WHERE 'LEFT_OUT_TEST ALONE' IS NOT NULL" }), "IFS leaves out a column named OBJID or OBJKEY.", "... also when IFS then has no column left to answer with");
    await L.sql(hub, { sql: "SELECT 1 FROM dual", params: { COMPANY: "1% & 'x'/y" } });
    ok(st.log.some((l) => l.path === "QuickReports.svc/QuickReport_77(COMPANY='1% & ''x''/y')?$top=51"), "a value is encoded in the URL and its quotes doubled", st.log.map((l) => l.path).filter((p) => /QuickReport_77/.test(p)).pop());

    {
      // ---- the scratch report shared: this server's queries at once, and another program's
      // (st.tagged: the stub's "second" in ms, to which IFS versions a report and caches its projection)
      const io = hub.session("CFG").io;
      const echo = (n) => "SELECT tag FROM t WHERE 'ECHO " + n + "' IS NOT NULL";
      const ask = (h, n) => L.sql(h, { sql: echo(n) });
      const own = (list, names) => list.every((x, i) => x.endsWith("TAG\n" + names[i]));
      const brief = (list) => list.map((x) => x.split("\n").slice(1).join(" ").slice(0, 160)).join(" / ");
      st.tagged = 100; io.saveGapMs = 110; io.catchUpMs = [1, 1, 1];
      let names = ["a1", "a2", "a3", "a4", "a5", "a6"], all;
      saves0 = saves();
      all = await Promise.all(names.map((n) => ask(hub, n)));
      ok(own(all, names), "queries asked at the same time each get their own rows", brief(all));
      ok(saves() - saves0 === 6 && !st.refused, "one after another: one save each, none refused", (saves() - saves0) + " saves, " + st.refused + " refused");
      // a second AI app of the same user: its own server, the same scratch report
      const hub2 = new Hub({ environments: { CFG: { host: "acme-cfg.ifs.cloud", port: 0 } } }, { originFor: () => st.origin, openBrowser: browser(st), saveGapMs: 110, catchUpMs: [1, 1, 1] });
      names = ["b1", "c1", "b2", "c2", "b3", "c3", "b4", "c4"];
      all = await Promise.all(names.map((n) => ask(n[0] === "b" ? hub : hub2, n)));
      ok(own(all, names), "two programs at the same time: each query gets its own rows", brief(all));
      ok(st.refused > 0, "IFS refused the saves that would have gone over the other program's", st.refused);
      ok(hub2.session("CFG").scratch === hub.session("CFG").scratch, "and both used the one report");
      // another program that asks for no tag (an older version) saves while the rows are read
      let times = 1;
      st.onRead = (rep) => { if (times-- > 0) { rep.SqlExpression = echo("other"); rep.version++; } };
      saves0 = saves();
      r = await ask(hub, "d1");
      ok(own([r], ["d1"]) && saves() - saves0 === 2, "another program's save while the rows are read: the query runs again", (saves() - saves0) + " saves: " + r);
      times = 99;
      saves0 = saves();
      r = await ask(hub, "d2");
      has(r, "Another program saved the scratch Quick Report while this query ran (a second AI app signed in as you?), 3 times in a row, so its rows are not shown. Ask again.", "every time: said, after 3 saves");
      ok(saves() - saves0 === 3 && !/TAG/.test(r), "and no rows are shown", r);
      st.onRead = null;
      // it can't get its save in at all
      st.alwaysOld = true; io.saveGapMs = 1;
      saves0 = saves();
      has(await ask(hub, "d3"), "Another program keeps saving the scratch Quick Report the queries run through (a second AI app signed in as you?), so this query did not run. Ask again.", "a save refused every time ends, and is said");
      ok(saves() === saves0, "and nothing was saved over the other program's");
      st.alwaysOld = false; io.saveGapMs = 110;
      // a query IFS refuses holds up no other
      all = await Promise.all([L.sql(hub, { sql: "SELECT BROKEN FROM x" }), ask(hub, "e1")]);
      ok(/The query was refused: .*ORA-00942/.test(all[0]) && own([all[1]], ["e1"]), "a refused query ends its turn, and the next one runs", brief(all));
      // 503 MI_MODIFIED_ERROR: every read is sent twice (lib/client.js), then waited for
      st.outdated = 4;
      r = await ask(hub, "f1");
      ok(own([r], ["f1"]) && st.outdated === 0, "metadata IFS calls outdated right after a save is waited out", r);
      st.outdated = 99;
      has(await ask(hub, "f2"), "The query failed: HTTP 503 on GET QuickReports.svc/QuickReport_77(): MI_MODIFIED_ERROR: Cached Service metadata is outdated", "and said when it stays");
      st.outdated = 0;
      // pages belong to the query's turn: the next query saves only after the last one
      const pageDir = fs.mkdtempSync(path.join(os.tmpdir(), "ifs-cloud-mcp-pages-"));
      try {
        const f = path.join(pageDir, "paged.csv");
        all = await Promise.all([L.exportCsv(hub, { sql: "SELECT n FROM x WHERE 'CSV_PAGED' IS NOT NULL", csv_file: f }), ask(hub, "g1")]);
        ok(/saved 4 rows/.test(all[0]) && fs.readFileSync(f, "utf8") === "\uFEFFN\r\n1\r\n2\r\n3\r\n4\r\n" && own([all[1]], ["g1"]), "a paged answer is read to its end before the next query is saved", brief(all));
      } finally { fs.rmSync(pageDir, { recursive: true, force: true }); }
      // the scratch report deleted in IFS: made again, and waited for until IFS knows it
      delete st.reports[hub.session("CFG").scratch];
      st.lagNext = 2;
      r = await ask(hub, "h1");
      ok(own([r], ["h1"]) && Object.keys(st.reports).join() === "78" && hub.session("CFG").scratch === "78", "a deleted scratch report is made again, and read once IFS has registered it", Object.keys(st.reports).join() + ": " + r);
      // an environment that gives no tags (nothing to compare with) works as before; its report is 77 again for the tests below
      st.tagged = 0; st.cached = null; io.saveGapMs = 0;
      st.reports = { 77: Object.assign(st.reports[78], { QuickReportId: 77 }) };
      hub.session("CFG").scratch = "77"; hub.session("CFG").scratchTag = null;
      ok(own([await ask(hub, "i1")], ["i1"]), "without version tags a query still runs");
      st.nextQr = 78;
      await L.sql(hub, { sql: "SELECT 1 FROM dual" });
    }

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

    // ---- removing a Quick Report
    has(await L.quickReport(hub, { remove: true }), "remove needs quick_report_id", "removal names the report");
    has(await L.quickReport(hub, { quick_report_id: "79", remove: true, title: "x" }), "give it with quick_report_id alone", "removal changes nothing else");
    has(await L.quickReport(hub, { quick_report_id: "77", remove: true }), "is a scratch report", "the scratch report is never removed");
    r = await L.quickReport(hub, { quick_report_id: "79", remove: true });
    has(r, "Dry run", "remove dry run");
    has(r, "Quick Report 79 \"Cleanup check\": SELECT 1 FROM dual - users no longer find it in Quick Reports.", "says what goes");
    has(r, "1. delete the report\n   DELETE QuickReportHandling.svc/QuickReportSet(QuickReportId=79)", "the call IFS's page sends");
    ok(st.reports[79], "a dry run deletes nothing");
    st.reports[79].inPackage = "ACME-CFG-01";
    r = await L.quickReport(hub, { quick_report_id: "79", remove: true, apply: true });
    has(r, "delete the report - FAILED (500", "a packaged report is refused by IFS");
    has(r, "unless removed from the package \"ACME-CFG-01\"", "which names the package");
    delete st.reports[79].inPackage;
    r = await L.quickReport(hub, { quick_report_id: "79", remove: true, apply: true });
    has(r, "Removed Quick Report 79 on CFG:", "report removed"); has(r, "1. delete the report - done (200", "with the DELETE done");

    // ---- a new report's first run, before IFS has registered it
    st.lagNext = 2;
    r = await L.quickReport(hub, { title: "Lag check", sql: "SELECT order_no FROM customer_order", apply: true });
    has(r, "Created Quick Report 80 \"Lag check\"", "created");
    has(r, "test run: it answers", "the run is read again until IFS has the report");
    ok(st.log.filter((l) => /^QuickReports\.svc\/QuickReport_80\(/.test(l.path)).length === 3, "two early answers, then the rows");
    st.lagNext = 99;
    r = await L.quickReport(hub, { title: "Lag check two", sql: "SELECT order_no FROM customer_order", apply: true });
    has(r, "test run: IFS had not registered the new report yet", "it stops after a few tries");
    lacks(r, "test run failed", "and does not call that a failure");
    ok(st.log.filter((l) => /^QuickReports\.svc\/QuickReport_81\(/.test(l.path)).length === 5, "five reads at most");
    st.lag = {};
    ok(!st.reports[79], "and is gone");
    st.outdated = 4;   // each read is sent twice (lib/client.js)
    r = await L.quickReport(hub, { title: "Lag check three", sql: "SELECT order_no FROM customer_order", apply: true });
    ok(/test run: it answers/.test(r) && st.outdated === 0, "metadata IFS calls outdated after a save is read again too", r);

    // ---- a REST action's login in the rows of a query, a CSV file, a Quick Report's test run and a plain read
    {
      const nl = "\r\n", msg = ["!FNDSER.EVENT_ACTION_PARAM", "$SENDER=REST1", "$END_POINT=https://me:pw-1@acme.test/in?code=key-1&x=1", "$AUTH_METHOD=Basic", "$AUTH_OPTIONS=Authorization=Basic bG9naW4t", "-cGFydC0y", "$ADDITIONAL_HEADER_PARAM=Accept: text/xml, X-Api-Key: key-2", "$QUERY_PARAMS=a=1&token=key-3", "$REST_MESSAGE={}", ""].join(nl);
      const alone = "Authorization=ClientCredentials client_id:id-1 client_secret:c2Vj" + nl + "cmV0 endpoint:https://t.acme.test";
      const sql = "SELECT action_parameters FROM fnd_event_action WHERE 'LOGIN_TEST' IS NOT NULL", secrets = ["pw-1", "key-1", "key-2", "key-3", "bG9naW4t", "cGFydC0y", "id-1", "c2Vj", "cmV0", "t.acme.test"];
      const NOTE = "(the login and keys of an event's REST action are ", clean = (text, what) => { for (const v of secrets) ok(!text.includes(v), what + " does not show " + v, text); };
      st.loginRows = [{ C1_ACTION_PARAMETERS: msg, C2_FOUND: alone, C3_NO: 7 }, { C1_ACTION_PARAMETERS: msg.replace(/[\r\n]+/g, " "), C2_FOUND: "AUTH_OPTIONS=" + alone, C3_NO: 8 }];
      r = await L.sql(hub, { sql });
      clean(r, "a query");
      has(r, NOTE + "not shown; they are on the action's page in IFS)", "a query says so");
      const shown = "$END_POINT=https://(hidden)@acme.test/in?code=(hidden)&x=1 $AUTH_METHOD=Basic $AUTH_OPTIONS=(hidden) $ADDITIONAL_HEADER_PARAM=Accept: text/xml, X-Api-Key: (hidden) $QUERY_PARAMS=a=1&token=(hidden) $REST_MESSAGE={}";
      ok(r.split(shown).length === 3, "a query: the rest is shown, on lines or on one", r);
      has(r, "Authorization=ClientCredentials (hidden)\t7", "a query: the login on its own");
      const fsx = require("fs"), dirx = fsx.mkdtempSync(require("path").join(require("os").tmpdir(), "ifs-login-")), file = require("path").join(dirx, "a.csv");
      try {
        r = await L.exportCsv(hub, { sql, csv_file: file });
        clean(r + fsx.readFileSync(file, "utf8"), "a CSV file");
        has(r, NOTE + "hidden in the file; they are on the action's page in IFS)", "a CSV file: it says so");
        ok(fsx.readFileSync(file, "utf8").includes("$AUTH_OPTIONS=(hidden)\r\n$ADDITIONAL_HEADER_PARAM="), "a CSV file: the rest is kept", fsx.readFileSync(file, "utf8"));
      } finally { fsx.rmSync(dirx, { recursive: true, force: true }); }
      st.loginRows = [{ C1_FOUND: "Authorization=Basic bG9naW4t" }];
      r = await L.quickReport(hub, { title: "Login check", sql, apply: true });
      has(r, "Authorization=Basic (hidden)", "a Quick Report's test run");
      clean(r, "a Quick Report's test run");
      has(r, NOTE + "not shown", "a Quick Report's test run says so");
      st.sql = sql; st.loginRows = [{ C1_ACTION_PARAMETERS: msg, C2_FOUND: alone }];
      r = await L.get(hub, { path: "QuickReports.svc/QuickReport_77()" });
      clean(r, "a plain read of a Quick Report");
      has(r, NOTE + "not shown", "a plain read of a Quick Report says so");
      // what is no login stays as it is
      const plain = ["$AUTH_OPTIONS=" + nl + "$END_POINT=https://acme.test/in?x=1", "  Set_Clob_Attribute(param_, 'AUTH_OPTIONS', 'Authorization=Basic ');", "Authorization: see the manual", "Authorization=Yes", "$TO=SALES" + nl + "$URL=https://acme.test/?id=1", "x?id=1&view=2", "WHERE action_parameters LIKE '%AUTH_OPTIONS=%'"];
      st.loginRows = plain.map((t) => ({ C1_T: t }));
      r = await L.sql(hub, { sql });
      ok(!r.includes(NOTE) && !r.includes("(hidden)") && plain.every((t) => r.includes(t.replace(/\s+/g, " ").trim())), "a text without a login is left as it is", r);
    }

    // ---- passwords and keys in what is read
    await require("./secrets")(ok, has, lacks, { st, hub, L, writes });

    // ---- lobbies
    const lw = () => st.log.filter((l) => l.path.startsWith("lobby:") && l.method !== "GET");
    r = await L.lobby(hub, {});
    has(r, "1 lobby pages", "lobby list");
    has(r, "Sales overview", "lists the page's title");
    r = await L.lobby(hub, { page_id: LB.pg1 });
    has(r, "Lobby page \"Sales overview\" " + LB.pg1, "show a page");
    has(r, "open: " + st.origin + "/main/ifsapplications/web/lobby/" + LB.pg1, "with its link");
    has(r, "Counter \"OPEN ORDERS\" " + LB.el1 + " · data source " + LB.ds1, "and its elements");
    has(r, "data source \"Open orders count\" " + LB.ds1 + " (SQLDataSource, customer_order)", "and their data sources");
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

    // a sort column given by its number: the column itself is sent, or nothing at all
    const sorted = (order_by) => L.lobby(hub, { title: "Sorted", elements: [{ type: "BarChart", title: "Orders by state", sql: { view: "customer_order", columns: [{ column: "objstate", name: "State" }, { column: "COUNT(*)", name: "Orders" }], group_by: "objstate", order_by } }] });
    has(await sorted("3"), "sql.order_by 3 names no column: there are 2.", "a number past the last column");
    await sorted("DECODE(objstate, 'a, b', 1, 2), 1 desc nulls last, 2");
    ok(st.log.some((l) => l.method === "PATCH" && l.body && String(l.body.SqlExpression).endsWith(" ORDER BY DECODE(objstate, 'a, b', 1, 2), objstate desc nulls last, COUNT(*)")), "only a number on its own is a column");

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
    ok(tests.indexOf("SELECT objstate AS c1, COUNT(*) AS c2 FROM customer_order GROUP BY objstate ORDER BY COUNT(*) DESC") >= 0, "a chart's test SQL, the column in place of its number", tests.join(" || "));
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
      ok(d2.GroupBy === "objstate" && d2.OrderBy === "COUNT(*) DESC" && d2.Select.DataColumn[0].DataType === "Text" && d2.Select.DataColumn[1].DataType === "Number", "the chart's data source: keywords stripped, a column's number replaced by the column, types by position", JSON.stringify(d2));
      ok(e2.keyType === "BarChart" && e2.XYDataSeries.XColumn.Name === "objstate" && e2.XYDataSeries.YColumn.Name === "COUNT(*)" && e2.XYDataSeries.YColumn.DisplayName === "Orders" && e2.ColumnSpan === 2 && e2.Column === 2 && e2.Orientation === "HORIZONTAL",
        "the bar chart body", JSON.stringify(e2));
      const gs = pg.Layout.Groups.Group;
      ok(pg.AurenaLobby === true && pg.PageTitle === "Order desk" && lws[4].path === "lobby:save/" + pg.PageId && gs.length === 2 && gs[0].IsSeparator === true && gs[0].SeparatorTitle === "ORDERS" && JSON.stringify(gs[0].Elements) === "{}" &&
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

    // ---- the navigator
    r = await L.navigator(hub, { search: "customer order" });
    has(r, "3 screen(s) in the navigator with \"customer order\" in the label:", "navigator: one line per screen, folders left out");
    ok(/label:\n\nCustomer Order - page CustomerOrder\/Form, projection CustomerOrderHandling\n   menu: Sales > Order > Customer Order\n   menu: Service > Customer Order\n   the home page of entity CustomerOrder\n   open: http:\/\/127\.0\.0\.1:\d+\/main\/ifsapplications\/web\/page\/CustomerOrder\/Form/.test(r),
      "navigator: the exact label first, every menu it is in, its entity and its link", r);
    has(r, "Copy Customer Order - assistant CopyCustomerOrder/Assistant, projection CopyCustomerOrder  (NOT granted to you)", "navigator: an assistant the user may not open");
    has(r, "an assistant: its steps can call other projections than CopyCustomerOrder", "navigator: an assistant's warning");
    has(r, "/main/ifsapplications/web/assistant/CopyCustomerOrder/Assistant", "navigator: an assistant's route");
    has(r, "/main/ifsapplications/web/page/Res/Form?initcontext=Source:'Line'", "navigator: an internal page's own route");
    lacks(r, "Customer Order Analysis", "navigator: a folder is not a screen");
    r = await L.navigator(hub, { search: "order lobby" });
    has(r, "Order Lobby - lobby abc-123", "navigator: a lobby");
    has(r, "/main/ifsapplications/web/lobby/abc-123", "navigator: a lobby's link");
    r = await L.navigator(hub, { search: "copy order" });
    has(r, "with \"copy order\" in the label (every word, anywhere in the label)", "navigator: no full match falls back to every word");
    has(r, "Copy Customer Order", "navigator: and finds it");
    has(await L.navigator(hub, { search: "nothing like it" }), "No screen in CFG's navigator has \"nothing like it\" in its label", "navigator: nothing found");
    has(await L.navigator(hub, { search: "x" }), "search is 2-80 characters", "navigator: too short");
    has(await L.navigator(hub, { search: "a<script>" }), "search is 2-80 characters", "navigator: odd characters are refused");

    // ---- the CSV export
    const csvDir = fs.mkdtempSync(path.join(os.tmpdir(), "ifs-cloud-mcp-csv-"));
    try {
      const out = path.join(csvDir, "orders.csv");
      r = await L.exportCsv(hub, { sql: "SELECT * FROM x WHERE 'CSV_TEST' IS NOT NULL", csv_file: out });
      has(r, "saved 2 rows of 6 columns to " + out, "export: the count and the file");
      has(r, "Columns: ORDER_NO, NOTE, FORMULA, AMOUNT, TEXT, EMPTY\nThe rows were written to the file only, not shown here.", "export: the columns, and no rows in the answer");
      lacks(r, "say", "export: no value reaches the conversation");
      const csv = fs.readFileSync(out, "utf8");
      ok(csv === "\uFEFFORDER_NO,NOTE,FORMULA,AMOUNT,TEXT,EMPTY\r\nA1,\"say \"\"hi\"\", ok\",'=1+1,-5,'-x,\r\nB2,\"line1\nline2\",'@SUM,12.5,-12,\r\n",
        "export: BOM, quoting, formula cells defused, numbers and negative numbers as they are", JSON.stringify(csv));
      ok(st.log.some((l) => /QuickReport_77\(\)\?\$top=10001$/.test(l.path)), "export: 10000 rows by default", st.log.map((l) => l.path).filter((p) => /QuickReport_77/.test(p)).pop());
      has(await L.exportCsv(hub, { sql: "SELECT * FROM x WHERE 'CSV_TEST' IS NOT NULL", csv_file: out }), "exists already - pass overwrite: true", "export: an existing file is not replaced by default");
      has(await L.exportCsv(hub, { sql: "SELECT * FROM x WHERE 'CSV_TEST' IS NOT NULL", csv_file: out, overwrite: true, max_rows: 1 }), "saved 1 rows of 6 columns", "export: overwrite replaces it");
      ok(fs.readFileSync(out, "utf8").split("\r\n").length === 3, "export: max_rows is kept to");
      has(await L.exportCsv(hub, { sql: "SELECT * FROM x WHERE 'CSV_TEST' IS NOT NULL", csv_file: out, overwrite: true, max_rows: 1 }), "More rows exist: raise max_rows (up to 100000)", "export: says when more rows exist");
      const paged = path.join(csvDir, "paged.csv");
      has(await L.exportCsv(hub, { sql: "SELECT n FROM x WHERE 'CSV_PAGED' IS NOT NULL", csv_file: paged }), "saved 4 rows of 1 columns", "export: a paged answer is followed to its end");
      ok(fs.readFileSync(paged, "utf8") === "\uFEFFN\r\n1\r\n2\r\n3\r\n4\r\n", "export: every page's rows, in order", fs.readFileSync(paged, "utf8"));
      const none = path.join(csvDir, "none.csv");
      has(await L.exportCsv(hub, { sql: "SELECT * FROM x WHERE 'CSV_EMPTY' IS NOT NULL", csv_file: none }), "0 rows", "export: an empty answer");
      ok(!fs.existsSync(none), "export: writes no file for it");
      before = st.log.length;
      has(await L.exportCsv(hub, { sql: "SELECT 1 FROM dual", csv_file: "orders.csv" }), "csv_file is the full path of a .csv file", "export: a relative path is refused");
      has(await L.exportCsv(hub, { sql: "SELECT 1 FROM dual", csv_file: path.join(csvDir, "orders.txt") }), "csv_file is the full path of a .csv file", "export: only .csv");
      has(await L.exportCsv(hub, { sql: "SELECT 1 FROM dual", csv_file: path.join(csvDir, "no-such-folder", "x.csv") }), "does not exist", "export: the folder must exist");
      has(await L.exportCsv(hub, { sql: "DELETE FROM x", csv_file: path.join(csvDir, "d.csv") }), "Only a SELECT or WITH query", "export: queries only");
      ok(st.log.length === before, "export: and nothing was sent for those");
      r = await L.sql(hub, { sql: "SELECT * FROM x WHERE 'CSV_TEST' IS NOT NULL", csv_file: path.join(csvDir, "sneaky.csv") });
      ok(/ORDER_NO\tNOTE/.test(r) && !fs.existsSync(path.join(csvDir, "sneaky.csv")), "ifs_env_sql never writes a file, whatever it is passed", r);
    } finally { fs.rmSync(csvDir, { recursive: true, force: true }); }

    // ---- a read-only environment: apply stays a dry run
    const roHub = new Hub({ environments: { CFG: { host: "acme-cfg.ifs.cloud", port: 0, read_only: true } } }, { originFor: () => st.origin, openBrowser: browser(st), saveGapMs: 0 });
    has(L.status(roHub), "(CFG, client IFS_Cloud_MCP, read-only)", "status marks a read-only environment");
    const savesBefore = st.log.filter((l) => l.path === "QuickReportHandling.svc/SaveNewAction").length;
    r = await L.quickReport(roHub, { title: "Read only test", sql: "SELECT 1 FROM dual", apply: true });
    has(r, "Nothing was written: CFG is read-only (read_only in config.json, or IFS_READ_ONLY), so apply does not apply there. The calls it would make:", "apply on a read-only environment is refused, with the plan");
    ok(st.log.filter((l) => l.path === "QuickReportHandling.svc/SaveNewAction").length === savesBefore, "and nothing was saved");
    r = await L.sql(roHub, { sql: "SELECT order_no, state FROM customer_order" });
    has(r, "2 rows", "queries still run on a read-only environment");

    // ---- PROD, where config.json allows it: read only - queries and reads run, nothing that changes IFS does
    {
      const prodHub = new Hub({ environments: { PROD: { host: "acme.ifs.cloud", port: 0, allow_prod: true } } }, { originFor: () => st.origin, openBrowser: browser(st), saveGapMs: 0, qrRunWaitMs: 0 });
      const from = st.log.length;
      has(L.status(prodHub), "acme.ifs.cloud  (PROD, client IFS_Cloud_MCP, production: read only, nothing that changes IFS runs here)", "status marks an allowed PROD as read only");
      const pe = prodHub.session("PROD").env;
      ok(pe.prod === true && pe.readOnly === true, "PROD is marked production and read-only, whatever read_only says", JSON.stringify(pe));
      ok(new Hub({ environments: { PROD: { host: "acme.ifs.cloud", allow_prod: true, read_only: false } } }).session("PROD").env.readOnly === true, "read_only: false does not make PROD writable");
      r = await L.sql(prodHub, { sql: "SELECT order_no, state FROM customer_order" });
      has(r, "2 rows", "PROD: a query runs");
      has(r, "· production, read only]", "PROD: every answer says it is production");
      has(await L.get(prodHub, { path: "Widgets.svc/WidgetSet?$select=WidgetNo" }), "2 rows", "PROD: a projection read runs");
      has(await L.quickReport(prodHub, { quick_report_id: "78" }), "Open orders", "PROD: a Quick Report is shown");
      has(await L.lobby(prodHub, {}), "Sales overview", "PROD: lobby pages are listed");
      has(await L.permissions(prodHub, { permission_set: "order_clerk" }), "ORDER_CLERK", "PROD: a permission set is read");
      const refused = "Not started - PROD is production (PROD), which ifs-cloud-mcp only reads, so ";
      has(await L.createEvent(prodHub, { lu: "CustomerOrder", event_id: "C_PROD_EV", table: "CUSTOMER_ORDER_TAB", fire_on: ["new"], action: { sql: "BEGIN NULL; END;", enabled: false }, apply: true }), refused + "ifs_env_create_event does not run there - not even as a dry run", "PROD: no event is created, not even a dry run");
      has(await L.setAction(prodHub, { lu: "CustomerOrder", event_id: "C_ORDER_CHECK", action_number: "1", sql: "BEGIN NULL; END;", apply: true }), refused + "ifs_env_set_action", "PROD: no action is changed");
      has(await L.removeEvent(prodHub, { lu: "CustomerOrder", event_id: "C_ORDER_CHECK", apply: true }), refused + "ifs_env_remove_event", "PROD: no event is removed");
      has(await L.createCustomField(prodHub, { lu: "CustomerOrder", attribute: "PROD_NOTE", prompt: "Prod note", data_type: "STRING", apply: true }), refused + "ifs_env_create_custom_field", "PROD: no custom field is created");
      has(await L.quickReport(prodHub, { title: "Prod report", sql: "SELECT 1 FROM dual", apply: true }), refused + "ifs_env_quick_report", "PROD: no Quick Report is created");
      has(await L.quickReport(prodHub, { quick_report_id: "78", sql: "SELECT 2 FROM dual", apply: true }), refused + "ifs_env_quick_report", "PROD: no Quick Report is changed");
      has(await L.lobby(prodHub, { page_id: LB.pg1, remove: true, apply: true }), refused + "ifs_env_lobby", "PROD: no lobby page is removed");
      has(await L.permissions(prodHub, { permission_set: "report_viewer", grant: { projections: ["InvoiceHandling"] }, apply: true }), refused + "ifs_env_permissions", "PROD: nothing is granted");
      await L.publishCustomFields(prodHub, { lu: "CustomerOrder", apply: true });
      await L.removeCustomField(prodHub, { lu: "CustomerOrder", attribute: "pick_note", apply: true });
      r = await L.check(prodHub, { fresh: true });
      has(r, "Production, read only: ifs_env_create_event, ifs_env_set_action, ifs_env_remove_event, ifs_env_create_custom_field, ifs_env_publish_custom_fields, ifs_env_remove_custom_field refuse it", "PROD: the check names the tools that refuse it");
      ok(/Ready here \(\d+\): [^\n]*ifs_env_sql/.test(r) && !/Ready here[^\n]*ifs_env_create_event/.test(r), "PROD: the check offers the reads, not the writes", r);
      // what reached PROD: reads, and the user's own scratch report (made once, its SQL replaced)
      const ps = prodHub.session("PROD");
      const sent = st.log.slice(from).filter((l) => l.method !== "GET" && l.method !== "TOKEN");
      const scratchOnly = (l) => (l.method === "POST" && /^QuickReportHandling\.svc\/(QuickReportVirtualSet|SaveNewAction|QuickReportVirtualSet\(Objkey='[^']*'\)\/IfsApp\.QuickReportHandling\.QuickReportVirtual_CleanupVirtualEntity)$/.test(l.path))
        || (l.method === "PATCH" && l.path === "QuickReportHandling.svc/QuickReportSet(QuickReportId=" + ps.scratch + ")" && Object.keys(l.body || {}).join() === "SqlExpression");
      ok(sent.length > 0 && sent.every(scratchOnly), "PROD: nothing but reads and the scratch report's saves was sent", sent.map((l) => l.method + " " + l.path).join("; "));
      // and below the tools: the planner and the client refuse it too
      let threw = "";
      try { new FNS.helpers.Run(ps, true); } catch (e) { threw = e.message; }
      has(threw, "PROD is production (PROD), which ifs-cloud-mcp only reads, so a write does not run there", "PROD: the planner refuses it");
      const cl = require(path.join(HOME, "lib/client"));
      const n0 = st.log.length;
      const refuses = async (req, what) => { let m = ""; try { await cl.call(ps, req); } catch (e) { m = e.message; } has(m, "PROD is production (PROD), which ifs-cloud-mcp only reads: it did not send", what); };
      await refuses({ method: "POST", path: "CustomEventHandling.svc/FndEvents", body: {} }, "PROD: the client sends no write");
      await refuses({ method: "DELETE", path: "QuickReportHandling.svc/QuickReportSet(QuickReportId=78)" }, "PROD: the client sends no delete");
      await refuses({ method: "PATCH", path: "QuickReportHandling.svc/QuickReportSet(QuickReportId=78)", scratch: true, body: { SqlExpression: "SELECT 1 FROM dual" } }, "PROD: only the user's own scratch report's SQL is saved");
      await refuses({ method: "PATCH", path: "QuickReportHandling.svc/QuickReportSet(QuickReportId=" + ps.scratch + ")", scratch: true, body: { SqlExpression: "SELECT 1 FROM dual", Description: "x" } }, "PROD: and only its SQL");
      await refuses({ method: "POST", path: "QuickReportHandling.svc/QuickReportVirtualSet", scratch: true, body: { Description: "Open orders", QrType: "SQLStatement" } }, "PROD: a report other than the scratch one is not made");
      await refuses({ method: "POST", path: "QuickReportHandling.svc/PublishAction", scratch: true, body: { QuickReportId: 78 } }, "PROD: a scratch flag opens nothing else");
      ok(st.log.length === n0, "PROD: and none of those reached IFS", st.log.length - n0);
    }

    // ---- admin: ACPs and workflows
    has(await L.acp(hub, {}), "C_ORDER_PKG", "ACP list");
    r = await L.acp(hub, { package: "C_ORDER_PKG" });
    has(r, "CUSTOM_EVENT: C_ORDER_CHECK", "ACP items by type");
    has(r, "CUSTOM_FIELD: CustomerOrder-CF$_NOTE (NOTE)", "ACP item names");
    has(await L.acp(hub, { item: "note" }), "C_ORDER_PKG", "which ACP holds an item");
    r = await L.workflows(hub, { workflow: "C_ORDER_FLOW" });
    has(r, "Workflow C_ORDER_FLOW - 2 versions", "workflow versions");
    has(r, "CustomerOrder.C_ORDER_CHECK action 3 - Workflow, After", "the event actions that run it");
    has(await L.workflows(hub, {}), "C_ORDER_FLOW", "workflow list");

    // ---- admin: permissions and page configurations (test/access.js)
    await A.tests(ok, has, lacks, { hub, st, stubIfs, browser, Hub, P: Object.assign({}, require(path.join(HOME, "lib/permissions")), { permissions: L.permissions }),
      PC: Object.assign({}, require(path.join(HOME, "lib/pageconfig")), { pageConfig: L.pageConfig }) });

    // ---- ifs_env_check: every tool against the environment's own descriptions
    r = await L.check(hub, { fresh: true });
    has(r, "IFS Cloud 25.1.0 - this server is built and tested on 25.1.x.", "the check names the release");
    has(r, "Ready here (" + Object.keys(compat.NEEDS).length + "): ifs_env_sql, ", "every tool is ready on a 25.1 environment");
    ok(!/NOT ready|open an issue/.test(r), "nothing is missing, nothing to report", r);
    has(r, "Not checkable: ifs_env_lobby - ", "it says what it cannot see");
    let metaBefore = st.metaReads;
    await L.check(hub, {});
    ok(st.metaReads === metaBefore, "a second check reads no description again", st.metaReads - metaBefore);

    // another release: a field gone from one entity set
    st.release = "23.1.4";
    st.metaEdit = (proj, doc) => { if (proj === "EntityConfigHandling") delete doc["IfsApp.EntityConfigHandling"].CustomAttributesVirtualsType.TextFormat; };
    r = await L.check(hub, { fresh: true });
    has(r, "IFS Cloud 23.1.4 - this server is built and tested on 25.1.x; this release is not, so the check below is what is known about it.", "an untested release is named as such");
    has(r, "NOT ready here (1):\n  ifs_env_create_custom_field:\n    - EntityConfigHandling: CustomAttributesVirtuals has no TextFormat", "a missing field makes its tool not ready");
    has(r, "Ready here (" + (Object.keys(compat.NEEDS).length - 1) + "):", "and only that tool");
    has(r, "open an issue at https://github.com/TharshanSM/ifs-cloud-mcp/issues with this (no host names in it):\n  IFS Cloud 23.1.4\n  ifs_env_create_custom_field: EntityConfigHandling.svc/CustomAttributesVirtuals{", "the answer ends with the text to report");
    before = writes();
    const cfGap = { lu: "CustomerOrder", attribute: "gap_note", prompt: "Gap note", length: 20 };
    r = await L.createCustomField(hub, cfGap);
    has(r, "Not started - ifs_env_create_custom_field needs what this environment does not have:\n  - EntityConfigHandling: CustomAttributesVirtuals has no TextFormat\nNothing was sent.", "a write that is not ready refuses, even its dry run");
    r = await L.createCustomField(hub, Object.assign({ apply: true }, cfGap));
    has(r, "Not started - ifs_env_create_custom_field", "and its apply");
    ok(writes() === before, "nothing was written", writes() - before);
    has(await L.createEvent(hub, { lu: "CustomerOrder", event_id: "C_GAP_TEST", table: "CUSTOMER_ORDER_TAB", fire_on: ["modify"], action: { sql: "BEGIN NULL; END;", enabled: false } }), "Dry run", "other writes still run");
    // a permission change runs the same check before it starts
    st.metaEdit = (proj, doc) => { if (proj === "PermissionSetHandling") delete doc["IfsApp.PermissionSetHandling"].Container.GrantUsers; };
    has(await L.check(hub, { fresh: true }), "ifs_env_permissions:\n    - PermissionSetHandling: GrantUsers is not there", "a missing action makes the permissions tool not ready");
    before = writes();
    r = await L.permissions(hub, { permission_set: "ORDER_CLERK", grant: { users: ["DAVE"] } });
    has(r, "Not started - ifs_env_permissions needs what this environment does not have:\n  - PermissionSetHandling: GrantUsers is not there\nNothing was sent.", "a permission change that is not ready refuses, even its dry run");
    ok(writes() === before, "and sends nothing", writes() - before);
    has(await L.permissions(hub, { projection: "CustomerOrderHandling" }), "Projection CustomerOrderHandling", "its reads still answer");

    // not granted, not there, a view IFS refuses
    st.metaEdit = null;
    st.metaStatus = { NewEventActionHandling: 403, ClientNavigator: 404 };
    st.badSql = /dictionary_sys_tab_columns/;
    r = await L.check(hub, { fresh: true });
    has(r, "  ifs_env_create_event (not granted to you - a permission set, not the release):\n    - you are not granted projection NewEventActionHandling", "403: not granted");
    has(r, "  ifs_env_navigator:\n    - projection ClientNavigator is not on this environment", "404: not there");
    has(r, "  ifs_env_describe:\n    - view dictionary_sys_tab_columns: IFS refuses the query - the view, or one of these columns, is not there", "a view's columns IFS refuses");
    ok(r.indexOf("ifs_env_create_event: ") < 0, "what is not granted is not in the report text", r);
    before = writes();
    r = await L.createEvent(hub, { lu: "CustomerOrder", event_id: "C_GAP_TEST", table: "CUSTOMER_ORDER_TAB", fire_on: ["modify"], action: { sql: "BEGIN NULL; END;", enabled: false }, apply: true });
    has(r, "you are not granted projection NewEventActionHandling\nAsk your IFS administrator for a permission set that grants it. Nothing was sent.", "a write not granted says whom to ask");
    ok(writes() === before, "and sends nothing", writes() - before);

    st.release = null; st.metaStatus = null; st.badSql = null;
    has(await L.check(hub, { fresh: true }), "Ready here (" + Object.keys(compat.NEEDS).length + "):", "fresh reads it all again");

    // ---- every call a tool sent is in its NEEDS (lib/compat.js): the check, and
    // a write's own check before it starts, look at nothing else
    const needsOf = {};
    for (const [tool, list] of Object.entries(compat.NEEDS)) needsOf[tool] = list.map(compat.parseNeed).filter((n) => n.kind === "projection");
    const uncovered = new Set();
    let seen = 0;
    for (const l of st.log) {
      if (!l.tool || l.method === "TOKEN" || /^lobby:/.test(l.path) || /\/\$metadata$/.test(l.path) || /^QuickReports\.svc\//.test(l.path)) continue;   // a Quick Report's own projection is one per report
      seen++;
      const qi = l.path.indexOf("?");
      const query = qi < 0 ? "" : l.path.slice(qi + 1);
      const m = /^(\w+)\.svc\/(\w+)(\([^)]*\))?(?:\/(?:IfsApp\.\w+\.)?(\w+)(?:\([^)]*\))?)?$/.exec(qi < 0 ? l.path : l.path.slice(0, qi));
      const what = l.tool + ": " + l.method + " " + l.path.split("?")[0].replace(/\(.*\)/, "(…)");
      if (!m) { uncovered.add(what); continue; }
      const [, proj, name, , member] = m;
      const fields = new Set();
      const sel = /(?:^|&)\$select=([^&]*)/.exec(query);
      if (sel) sel[1].split(",").forEach((x) => fields.add(x));
      if (l.body && typeof l.body === "object" && !Array.isArray(l.body)) Object.keys(l.body).forEach((x) => fields.add(x));
      const mine = needsOf[l.tool].filter((n) => n.projection === proj && n.name === name && (n.member || null) === (member || null));
      if (!mine.length) { uncovered.add(what); continue; }
      const known = new Set([].concat(...mine.map((n) => n.props.concat(n.params))));
      for (const x of fields) if (!known.has(x)) uncovered.add(what + " " + x);
    }
    ok(seen > 50 && !uncovered.size, "every call a tool sends is in its NEEDS in lib/compat.js", seen + " calls; not covered: " + [...uncovered].join("; "));
    if (uncovered.size) console.log("     not covered:\n       " + [...uncovered].join("\n       "));
  } finally {
    server.close();
  }
};
