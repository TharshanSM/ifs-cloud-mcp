"use strict";
// ifs_env_permissions and ifs_env_page_config (the "admin" group) against
// the stub IFS in live.js: PermissionSetHandling, UserHandling and UserGroupHandling with real
// state (grants, the structure, users, groups, action grants), and Page
// Designer's models and configured artifacts. Every name and value here is
// made up.

const path = require("path");
const HOME = path.resolve(__dirname, "..");
const P0 = require(path.join(HOME, "lib/permissions"));
const PC0 = require(path.join(HOME, "lib/pageconfig"));

// ------------------------------------------------------------------ seed data
function permSeed() {
  return {
    roles: {
      ORDER_CLERK: { Description: "Order clerk", FndRoleDeliveryType: "Custom", FndRoleType: "Role", SecurityRoleType: "EndUser" },
      ORDER_BASE: { Description: "Order base", FndRoleDeliveryType: "Custom", FndRoleType: "Role", SecurityRoleType: "EndUser" },
      REPORT_VIEWER: { Description: "Report viewer", FndRoleDeliveryType: "Custom", FndRoleType: "Role", SecurityRoleType: "EndUser" },
      FND_ENDUSER: { Description: "IFS end user", FndRoleDeliveryType: "IFSManaged", FndRoleType: "Role", SecurityRoleType: "EndUser" },
    },
    projections: { CustomerOrderHandling: "Customer orders", CustomerHandling: "Customers", OrderReportHandling: "Order reports", FrameworkServices: "Framework", InvoiceHandling: "Invoices", RefusedHandling: "Refused by the stub", SalesDeskHandling: "Sales desk" },
    grants: { ORDER_CLERK: { CustomerOrderHandling: "Full", SalesDeskHandling: "Full" }, ORDER_BASE: { CustomerHandling: "ReadOnly", OrderReportHandling: "Full" }, REPORT_VIEWER: { OrderReportHandling: "ReadOnly" }, FND_ENDUSER: { FrameworkServices: "Full" } },
    includes: { ORDER_CLERK: ["ORDER_BASE"] },
    privileges: { "DEFINE SQL": "Define SQL", "LOBBY DATASOURCE DESIGNER": "Lobby data source designer" },
    privGrants: { ORDER_BASE: ["DEFINE SQL"] },
    users: { ALICE: { Description: "Alice Smith", Active: true }, BOB: { Description: "Bob Jones", Active: true }, CAROL: { Description: "Carol White", Active: false }, DAVE: { Description: "Dave Brown", Active: true } },
    userRoles: { ALICE: ["ORDER_CLERK"], BOB: ["REPORT_VIEWER"], DAVE: ["ORDER_CLERK"] },
    groups: { "G-0001-XYZ": "Sales team", "G-0002-ABC": "Finance" },
    groupUsers: { "G-0001-XYZ": ["BOB"] },
    groupRoles: { "G-0001-XYZ": ["ORDER_CLERK"] },
    actions: {
      "CustomerOrderHandling|ORDER_CLERK": { proj: [{ Action: "ReleaseOrders", Granted: true }], ent: [{ Entity: "CustomerOrder", Action: "Release", Granted: true }, { Entity: "CustomerOrder", Action: "Cancel", Granted: false }, { Entity: "CustomerOrderLine", Action: "Release", Granted: false }] },
      "SalesDeskHandling|ORDER_CLERK": { proj: [], ent: [{ Entity: "SalesOrder", Action: "Release", Granted: true }] },
    },
    etag: 1,
    pagedUsers: true,
  };
}

const MODEL = "ClientMetadata.client:SalesDesk";
function pageSeed() {
  const cols = (extra) => [{ name: "OrderNo", label: "Order" }, { name: "Customer", label: "Customer" }].concat(extra || []);
  const original = {
    projection: { name: "SalesDeskHandling", entities: {} },
    layout: {
      pages: { Form: { name: "Form", label: "Sales Desk" } },
      lists: { OrderList: { name: "OrderList", label: "Orders", columns: cols([{ name: "Region", label: "Region" }]) } },
      commands: {
        ReleaseCommand: { label: "Release", entity: "SalesOrder", execute: [{ call: { method: "if", args: {} }, result: { TRUE: [{ call: { method: "action", args: { name: "Release", projection: "SalesDeskHandling", bound: true } } }] } }] },
        PrintCommand: { label: "[#[translatesys:Command:SalesDesk.command.Print:WEB:Print order]#]", execute: [{ call: { method: "action", args: { name: "OrderReport", projection: "OrderReportHandling", params: { ReportAttr: "REPORT_ID\u001fSALES_ORDER_REP\u001e" } } } }, { call: { method: "printdialog", args: {} } }] },
        OpenCustomer: { label: "Customer", execute: [{ call: { method: "navigate", args: { url: "page/Customer/Form?$filter=CustomerNo eq $[CustomerNo]" } } }] },
      },
    },
  };
  // what the code was when global's list was configured: no Region, another label
  const baseList = { name: "OrderList", label: "Orders", columns: [{ name: "OrderNo", label: "Order" }, { name: "Customer", label: "Customer No" }] };
  const globalList = { name: "OrderList", label: "Orders", columns: [{ name: "OrderNo", label: "Order no" }, { name: "Customer", label: "Customer No" }], orderby: [{ OrderNo: "asc" }] };
  const globalForm = { name: "Form", label: "[#[translatesys:Page:SalesDesk.page.Form:CONFIGCLIENT:Sales Desk]#]" };
  const acmeList = { name: "OrderList", label: "Orders", columns: [{ name: "OrderNo", label: "Order no" }], orderby: [{ OrderNo: "asc" }] };
  return {
    original, baseList,
    pages: [
      { ModelId: MODEL, ScopeId: "global", Name: "SalesDesk", Status: "Published", PageType: "Standard", ProjectionName: "SalesDeskHandling", BaselineStatus: "Behind" },
      { ModelId: MODEL, ScopeId: "ACME", Name: "SalesDesk", Status: "Draft", PageType: "Standard", ProjectionName: "SalesDeskHandling", BaselineStatus: "UpToDate" },
      { ModelId: "ClientMetadata.client:Customer", ScopeId: "global", Name: "Customer", Status: "Published", PageType: "Standard", ProjectionName: "CustomerHandling", BaselineStatus: "UpToDate" },
    ],
    data: [
      { ModelId: MODEL, ScopeId: "global", DataId: "list:OrderList", LayerNo: "90", Status: "Published", BaselineStatus: "Behind", Artifact: "list", Content: JSON.stringify(globalList) },
      { ModelId: MODEL, ScopeId: "global", DataId: "page:Form", LayerNo: "90", Status: "Published", BaselineStatus: "UpToDate", Artifact: "page", Content: JSON.stringify(globalForm) },
      { ModelId: MODEL, ScopeId: "ACME", DataId: "list:OrderList", LayerNo: "90", Status: "Draft", BaselineStatus: "UpToDate", Artifact: "list", Content: JSON.stringify(acmeList) },
    ],
  };
}

// ------------------------------------------------------------------ the stub
const clone = (o) => JSON.parse(JSON.stringify(o));
const lc = (v) => String(v || "").toLowerCase();

function stub(st, m, p, body, res, json, hdr) {
  if (/^(ConfigurationHandling|AurenaPageDesigner)\.svc\//.test(p)) return pageStub(st, m, p, body, res, json);
  const S = st.perm;
  let x;
  const eff = (r, seen) => { seen = seen || new Set(); if (seen.has(r)) return []; seen.add(r); return [r].concat(...(S.includes[r] || []).map((y) => eff(y, seen))); };
  const ownGrants = (r) => S.grants[r] || (S.grants[r] = {});
  const contains = (attr) => { const mm = new RegExp("contains\\(tolower\\(" + attr + "\\),'([^']*)'\\)").exec(p); return mm ? mm[1] : null; };
  const like = (v, attr) => { const t = contains(attr); return t == null || lc(v).indexOf(t) >= 0; };
  const roleOk = (r) => S.roles[r];
  const managed = (r) => /IFSManaged/.test((S.roles[r] || {}).FndRoleDeliveryType || "");
  const refuse = (msg) => json(res, 400, { error: { code: "DATABASE_ERROR", message: msg } });
  const value = (rows) => json(res, 200, { value: rows });
  const groupsOf = (u) => Object.keys(S.groupUsers).filter((g) => (S.groupUsers[g] || []).indexOf(u) >= 0);

  // ---- headers and searches
  if (m === "GET" && (x = /^PermissionSetHandling\.svc\/PermissionSets\(Role='([^']*)'\)(\?|$)/.exec(p))) {
    const r = S.roles[x[1]];
    if (!r) return json(res, 404, { error: { code: "DATABASE_ERROR", message: "The PermissionSet does not exist." } });
    return json(res, 200, Object.assign({ Role: x[1], NumGrantedProjections: Object.keys(ownGrants(x[1])).length, NumGrantedSystemPrivileges: (S.privGrants[x[1]] || []).length }, r));
  }
  if (m === "GET" && p.startsWith("PermissionSetHandling.svc/PermissionSets?")) return value(Object.keys(S.roles).filter((r) => like(r, "Role") || like(S.roles[r].Description, "Description")).sort().map((r) => ({ Role: r, Description: S.roles[r].Description })));
  if (m === "GET" && (x = /^PermissionSetHandling\.svc\/Projections\(ProjectionName='([^']*)'\)(\?|$)/.exec(p))) {
    if (!S.projections[x[1]]) return json(res, 404, { error: { code: "DATABASE_ERROR", message: "The Projection does not exist." } });
    return json(res, 200, { ProjectionName: x[1], Description: S.projections[x[1]], Component: "ORDER" });
  }
  if (m === "GET" && p.startsWith("PermissionSetHandling.svc/Projections?")) return value(Object.keys(S.projections).filter((n) => like(n, "ProjectionName")).sort().map((n) => ({ ProjectionName: n, Description: S.projections[n] })));
  if (m === "GET" && (x = /^UserHandling\.svc\/Users\(Identity='([^']*)'\)$/.exec(p))) {
    const u = S.users[x[1]];
    return u ? json(res, 200, Object.assign({ Identity: x[1] }, u)) : json(res, 404, { error: { code: "DATABASE_ERROR", message: "The User does not exist." } });
  }
  if (m === "GET" && p.startsWith("UserHandling.svc/Users?")) return value(Object.keys(S.users).filter((u) => like(u, "Identity") || like(S.users[u].Description, "Description")).map((u) => Object.assign({ Identity: u }, S.users[u])));
  if (m === "GET" && p.startsWith("UserGroupHandling.svc/UserGroups?")) return value(Object.keys(S.groups).filter((g) => like(S.groups[g], "Name") || like(g, "UserGroupId")).map((g) => ({ UserGroupId: g, Name: S.groups[g], Status: "Active" })));

  // ---- a projection's navigations
  if (m === "GET" && (x = /^PermissionSetHandling\.svc\/Projections\(ProjectionName='([^']*)'\)\/(\w+)(\?.*)?$/.exec(p))) {
    const pr = x[1], nav = x[2], qs = x[3] || "";
    const who = /GrantedUser eq '([^']*)'/.exec(qs);
    if (nav === "PermissionSetsGrantingProjection") return value(Object.keys(S.grants).filter((r) => S.grants[r][pr]).map((r) => ({ Role: r, Projection: pr, AccessLevel: S.grants[r][pr], PermissionSetDescription: S.roles[r].Description, FndRoleDeliveryType: S.roles[r].FndRoleDeliveryType })));
    if (nav === "GrantedUsers") {
      const rows = [];
      for (const u of Object.keys(S.userRoles)) for (const h of S.userRoles[u]) for (const r of eff(h)) if ((S.grants[r] || {})[pr]) rows.push({ Projection: pr, PermSetGrantingProj: r, PermSetGrantedToUser: h, GrantedUser: u, AccessLevel: S.grants[r][pr] });
      if (who) return value(rows.filter((r) => r.GrantedUser === who[1]));
      // one row a page, the next link absolute - as a long list comes back
      const at = Number((/\$skiptoken=(\d+)/.exec(qs) || [])[1] || 0);
      if (!S.pagedUsers || at + 1 >= rows.length) return value(rows.slice(at));
      return json(res, 200, { value: rows.slice(at, at + 1), "@odata.nextLink": st.origin + "/main/ifsapplications/projection/v1/PermissionSetHandling.svc/Projections(ProjectionName='" + pr + "')/GrantedUsers?$skiptoken=" + (at + 1) });
    }
    if (nav === "GrantedUserGroupUsers") {
      const rows = [];
      for (const g of Object.keys(S.groupRoles)) for (const h of S.groupRoles[g]) for (const r of eff(h)) if ((S.grants[r] || {})[pr]) for (const u of S.groupUsers[g] || []) rows.push({ Projection: pr, PermSetGrantingProj: r, GrantedUser: u, UserGroupName: S.groups[g], AccessLevel: S.grants[r][pr] });
      return value(who ? rows.filter((r) => r.GrantedUser === who[1]) : rows);
    }
    if (nav === "Pages") return value(pr === "CustomerOrderHandling" ? [{ ProjectionName: pr, Client: "CustomerOrder", Name: "Form", Label: "Customer Order", PageType: "Form", InNavigator: true }] : []);
  }

  // ---- a permission set's navigations
  if (m === "GET" && (x = /^PermissionSetHandling\.svc\/PermissionSets\(Role='([^']*)'\)\/(\w+)(\?.*)?$/.exec(p))) {
    const R = x[1], nav = x[2], qs = x[3] || "";
    if (!roleOk(R)) return json(res, 404, { error: { code: "DATABASE_ERROR", message: "No set" } });
    const fp = /Projection eq '([^']*)'/.exec(qs);
    const all = (fn) => { const rows = []; for (const r of eff(R)) rows.push(...fn(r).map((o) => Object.assign({ Root: R, Role: r, SourcePermissionSet: r === R ? "This" : "Other" }, o))); return rows; };
    if (nav === "ProjectionGrants") return value(Object.keys(ownGrants(R)).map((n) => ({ Role: R, Projection: n, AccessLevel: ownGrants(R)[n] })));
    if (nav === "AllGrantedProjections") { let rows = all((r) => Object.keys(S.grants[r] || {}).map((n) => ({ Projection: n, AccessLevel: S.grants[r][n] }))); if (fp) rows = rows.filter((r) => r.Projection === fp[1]); const top = /\$top=(\d+)/.exec(qs); return value(top ? rows.slice(0, Number(top[1])) : rows); }
    if (nav === "SystemPrivilegeGrants") return value((S.privGrants[R] || []).map((id) => ({ Role: R, PrivilegeId: id, SystemPrivilegeRef: { Description: S.privileges[id] } })));
    if (nav === "AllGrantedSystemPrivileges") return value(all((r) => (S.privGrants[r] || []).map((id) => ({ PrivilegeId: id }))));
    if (nav === "UserGrants") return value(Object.keys(S.userRoles).filter((u) => S.userRoles[u].indexOf(R) >= 0).map((u) => ({ Identity: u, Role: R })));
    if (nav === "AllGrantedUsers") { const rows = []; for (const u of Object.keys(S.userRoles)) for (const h of S.userRoles[u]) if (eff(h).indexOf(R) >= 0) rows.push({ Root: R, Identity: u, Role: h, SourcePermissionSet: h === R ? "This" : "Other" }); return value(rows); }
    if (nav === "AllGrantedGroups") return value(Object.keys(S.groupRoles).filter((g) => S.groupRoles[g].indexOf(R) >= 0).map((g) => ({ Role: R, Name: S.groups[g], UserGroupId: g })));
    if (nav === "GrantedPermissionSets") return value((S.includes[R] || []).map((y) => ({ Role: R, Grantee: R, GrantedRole: y, Description: S.roles[y].Description })));
    if (nav === "Grantees") return value(Object.keys(S.includes).filter((y) => S.includes[y].indexOf(R) >= 0).map((y) => ({ Role: y, GrantedRole: R, Description: S.roles[y].Description })));
    if (nav === "AllAvailablePages") return value(all((r) => Object.keys(S.grants[r] || {}).filter((n) => n === "CustomerOrderHandling").map((n) => ({ Projection: n, Client: "CustomerOrder", Page: "Form", Label: "Customer Order" }))));
    if (nav === "AllGrantedLobbyPages") return value(R === "ORDER_CLERK" ? [{ Root: R, Role: R, LobbyId: "LOBBY-1", SourcePermissionSet: "This" }] : []);
  }

  // ---- what IFS offers to grant
  if (m === "GET" && (x = /^PermissionSetHandling\.svc\/NotGranted(\w+)\(Role='([^']*)'\)/.exec(p))) {
    const kind = x[1], R = x[2];
    if (kind === "Projections") return value(Object.keys(S.projections).filter((n) => !ownGrants(R)[n] && like(n, "ProjectionName")).map((n) => ({ ProjectionName: n, Description: S.projections[n] })));
    if (kind === "SystemPrivileges") return value(Object.keys(S.privileges).filter((id) => (S.privGrants[R] || []).indexOf(id) < 0).map((id) => ({ PrivilegeId: id, Description: S.privileges[id] })));
    if (kind === "PermissionSets") return value(Object.keys(S.roles).filter((y) => y !== R && (S.includes[R] || []).indexOf(y) < 0 && eff(y).indexOf(R) < 0 && like(y, "Role")).map((y) => ({ Role: y, Description: S.roles[y].Description })));
    if (kind === "Users") return value(Object.keys(S.users).filter((u) => (S.userRoles[u] || []).indexOf(R) < 0 && like(u, "Identity")).map((u) => Object.assign({ Identity: u }, S.users[u])));
    if (kind === "Groups") return value(Object.keys(S.groups).filter((g) => (S.groupRoles[g] || []).indexOf(R) < 0 && (like(S.groups[g], "Name") || like(g, "UserGroupId"))).map((g) => ({ UserGroupId: g, Name: S.groups[g] })));
  }

  // ---- users and groups
  if (m === "GET" && (x = /^UserHandling\.svc\/Users\(Identity='([^']*)'\)\/(\w+)/.exec(p))) {
    const u = x[1], nav = x[2], direct = S.userRoles[u] || [];
    if (nav === "DirectGrants") return value(direct.map((r) => ({ Identity: u, Role: r, Description: S.roles[r].Description })));
    if (nav === "AllUserGroups") return value(groupsOf(u).map((g) => ({ Identity: u, UserGroupId: g, UserGroupRef: { Name: S.groups[g] } })));
    if (nav === "UserGroupPermGrants") { const rows = []; for (const g of groupsOf(u)) for (const r of S.groupRoles[g] || []) rows.push({ Identity: u, Role: r, Name: S.groups[g] }); return value(rows); }
    if (nav === "AllGrants") {
      const rows = [], seen = new Set();
      const add = (r, t) => { if (!seen.has(r)) { seen.add(r); rows.push({ Identity: u, Role: r, GrantType: t, Description: S.roles[r].Description }); } };
      for (const h of direct) { add(h, "Direct"); for (const r of eff(h).slice(1)) add(r, "Indirect"); }
      for (const g of groupsOf(u)) for (const h of S.groupRoles[g] || []) for (const r of eff(h)) add(r, "Group");
      return value(rows);
    }
  }
  if (m === "GET" && (x = /^UserGroupHandling\.svc\/UserGroups\(UserGroupId='([^']*)'\)\/(\w+)/.exec(p))) {
    if (x[2] === "GroupPermissionArray") return value((S.groupRoles[x[1]] || []).map((r) => ({ UserGroupId: x[1], Role: r, Description: S.roles[r].Description })));
    if (x[2] === "UsersArray") return value((S.groupUsers[x[1]] || []).map((u) => ({ UserGroupId: x[1], UserId: u, UserRef: { Active: S.users[u].Active } })));
  }

  // ---- a grant row, its action grants and its access actions
  if ((x = /^PermissionSetHandling\.svc\/ProjectionGrants\(Projection='([^']*)',Role='([^']*)'\)(\/.*)?$/.exec(p))) {
    const pr = x[1], R = x[2], rest = x[3] || "";
    if (m === "GET" && !rest) return ownGrants(R)[pr] ? json(res, 200, { "@odata.etag": "W/\"pg-" + S.etag + "\"", Projection: pr, Role: R, AccessLevel: ownGrants(R)[pr] }) : json(res, 404, { error: { message: "no grant" } });
    if (m === "GET" && rest === "/ProjectionActionGrants") return value(((S.actions[pr + "|" + R] || {}).proj || []).map((a) => Object.assign({ Projection: pr, Role: R }, a)));
    if (m === "GET" && rest === "/EntityActionGrants") return value(((S.actions[pr + "|" + R] || {}).ent || []).map((a) => Object.assign({ Projection: pr, Role: R }, a)));
    if (m === "POST" && (x = /^\/IfsApp\.PermissionSetHandling\.ProjectionGrant_(GrantReadOnly|GrantFull)$/.exec(rest))) {
      if (!ownGrants(R)[pr]) return json(res, 404, { error: { message: "no grant" } });
      if (hdr["if-match"] !== "W/\"pg-" + S.etag + "\"") return json(res, 412, { error: { code: "OBJ_MODIFIED", message: "If-Match " + hdr["if-match"] } });
      ownGrants(R)[pr] = x[1] === "GrantReadOnly" ? "ReadOnly" : "Full";
      S.etag++;
      return json(res, 204);
    }
  }

  // ---- writes: stage, grant, clean up; revoke
  if (m === "POST" && (x = /^PermissionSetHandling\.svc\/Add(\w+?)Virtuals$/.exec(p))) {
    const k = "VK" + (st.permStageN = (st.permStageN || 0) + 1);
    (st.permStaged = st.permStaged || {})[k] = x[1];
    return json(res, 201, Object.assign({ Objkey: k }, body));
  }
  if (m === "POST" && (x = /^PermissionSetHandling\.svc\/Add(\w+?)Virtuals\(Objkey='([^']*)'\)\/IfsApp\.PermissionSetHandling\.Add(\w+?)Virtual_CleanupVirtualEntity$/.exec(p))) {
    (st.cleaned = st.cleaned || []).push(x[2]);
    return json(res, 204);
  }
  const sel = (s2, k) => String(s2 || "").split(";").map((t) => (new RegExp("^" + k + "=(.*)\\^$").exec(t) || [])[1]).filter(Boolean);
  if (m === "POST" && p === "PermissionSetHandling.svc/GrantProjections") {
    if (managed(body.Role)) return refuse("IFS_MANAGED: It is not allowed to edit IFS Managed Permission Sets");
    const names = sel(body.Projections, "PROJECTION_NAME");
    if (names.some((n) => /^Refused/.test(n))) return refuse("The stub refuses " + names.join(","));
    for (const n of names) ownGrants(body.Role)[n] = "Full";
    return json(res, 204);
  }
  if (m === "POST" && p === "PermissionSetHandling.svc/GrantSystemPrivileges") { for (const id of sel(body.SysPrivileges, "PRIVILEGE_ID")) (S.privGrants[body.Role] = S.privGrants[body.Role] || []).push(id); return json(res, 204); }
  if (m === "POST" && p === "PermissionSetHandling.svc/GrantPermissionSets") { for (const y of sel(body.RolesToGrant, "ROLE")) (S.includes[body.Role] = S.includes[body.Role] || []).push(y); return json(res, 204); }
  if (m === "POST" && p === "PermissionSetHandling.svc/GrantUsers") { for (const u of sel(body.Grantees, "IDENTITY")) (S.userRoles[u] = S.userRoles[u] || []).push(body.Role); return json(res, 204); }
  if (m === "POST" && p === "PermissionSetHandling.svc/GrantGroups") { for (const g of sel(body.Grantees, "USER_GROUP_ID")) (S.groupRoles[g] = S.groupRoles[g] || []).push(body.Role); return json(res, 204); }
  const drop = (arr, v) => { const i = (arr || []).indexOf(v); if (i >= 0) arr.splice(i, 1); return i >= 0; };
  if (m === "POST" && p === "PermissionSetHandling.svc/RevokeProjection") { if (!ownGrants(body.Role)[body.Projection]) return refuse("not granted"); delete ownGrants(body.Role)[body.Projection]; return json(res, 204); }
  if (m === "POST" && p === "PermissionSetHandling.svc/RevokeSystemPrivilege") return drop(S.privGrants[body.Role], body.PrivilegeId) ? json(res, 204) : refuse("not granted");
  if (m === "POST" && p === "PermissionSetHandling.svc/RevokePermissionSet") return drop(S.includes[body.Role], body.RoleToRevoke) ? json(res, 204) : refuse("not granted");
  if (m === "POST" && p === "PermissionSetHandling.svc/RevokeUser") return drop(S.userRoles[body.Grantee], body.Role) ? json(res, 204) : refuse("not granted");
  if (m === "POST" && p === "PermissionSetHandling.svc/RevokeGroup") return drop(S.groupRoles[body.Grantee], body.Role) ? json(res, 204) : refuse("not granted");
  return json(res, 404, { error: { code: "NOT_STUBBED", message: m + " " + p } });
}

function pageStub(st, m, p, body, res, json) {
  const C = st.pc;
  let x;
  const model = (keepProjection) => { const o = clone(C.original); if (!keepProjection) delete o.projection; return o; };
  const lay = (o, rows) => { for (const r of rows) { const [type, name] = r.DataId.split(":"); o.layout[type + "s"][name] = JSON.parse(r.Content); } return o; };
  const valueOf = (o) => json(res, 200, { "@odata.context": "x", value: JSON.stringify(o) });
  if (m === "GET" && p.startsWith("ConfigurationHandling.svc/QueryConfiguredPagesSet")) {
    const eq = /ModelId eq '([^']*)'/.exec(p), has = /contains\(tolower\(ModelId\),'([^']*)'\)/.exec(p);
    return json(res, 200, { value: C.pages.filter((r) => (!eq || r.ModelId === eq[1]) && (!has || lc(r.ModelId).indexOf(has[1]) >= 0)) });
  }
  if (m === "GET" && p.startsWith("ConfigurationHandling.svc/ConfigModelData")) {
    const md = /ModelId eq '([^']*)'/.exec(p), sc = /ScopeId eq '([^']*)'/.exec(p), di = /DataId eq '([^']*)'/.exec(p), content = /\$select=[^&]*Content/.test(p);
    return json(res, 200, { value: C.data.filter((r) => (!md || r.ModelId === md[1]) && (!sc || r.ScopeId === sc[1]) && (!di || r.DataId === di[1])).map((r) => { const o = Object.assign({}, r); if (!content) delete o.Content; return o; }) });
  }
  if (m === "GET" && (x = /^AurenaPageDesigner\.svc\/GetUsedContexts\(ModelId='([^']*)'\)$/.exec(p))) return json(res, 200, { value: JSON.stringify([...new Set(C.data.filter((r) => r.ModelId === x[1]).map((r) => r.ScopeId).concat(["global"]))].sort()) });
  if (m === "GET" && (x = /^AurenaPageDesigner\.svc\/GetPublishStatus\(ModelId='([^']*)',ScopeId='([^']*)'\)$/.exec(p))) {
    const rows = C.data.filter((r) => r.ModelId === x[1] && r.ScopeId === x[2]);
    return json(res, 200, { HasPublishedNodes: rows.some((r) => r.Status !== "Draft"), HasUnpublishedNodes: rows.some((r) => r.Status !== "Published") });
  }
  if (m === "GET" && (x = /^AurenaPageDesigner\.svc\/GetOriginalMetadata\(ModelId='([^']*)',ExcludeProjection=(true|false)\)$/.exec(p))) return x[1] === MODEL ? valueOf(model(x[2] === "false")) : json(res, 200, { value: null });
  if (m === "GET" && (x = /^AurenaPageDesigner\.svc\/GetPublishedMetadata\(ModelId='([^']*)',ScopeId='([^']*)',ExcludeProjection=(true|false)\)$/.exec(p))) {
    const rows = C.data.filter((r) => r.ModelId === x[1] && r.ScopeId === x[2] && r.Status !== "Draft");
    if (x[1] !== MODEL || !rows.length) { res.writeHead(204); return res.end(); }
    return valueOf(lay(model(x[3] === "false"), rows));
  }
  if (m === "GET" && (x = /^AurenaPageDesigner\.svc\/GetBaselineMetadata\(ModelId='([^']*)',ScopeId='([^']*)',ExcludeProjection=true\)$/.exec(p))) {
    const o = model(false);
    if (x[2] === "global") o.layout.lists.OrderList = clone(C.baseList);
    return valueOf(o);
  }
  return json(res, 404, { error: { code: "NOT_STUBBED", message: m + " " + p } });
}

// ------------------------------------------------------------------ the tests
async function tests(ok, has, lacks, ctx) {
  const { hub, st, stubIfs, browser, Hub } = ctx;
  const P = ctx.P || P0, PC = ctx.PC || PC0;   // live.js passes them wrapped, to tag each call with its tool
  const writes = () => st.log.filter((e) => e.method !== "GET" && e.method !== "TOKEN").length;
  const S = st.perm;
  let r;

  // ---- who can use a projection
  r = await P.permissions(hub, { projection: "customerorderhandling" });
  has(r, "Projection CustomerOrderHandling - Customer orders", "a projection in any case is found by its name");
  ok(/ORDER_CLERK\s+Full\s+Custom\s+Order clerk/.test(r), "the sets that grant it, with access", r);
  ok(/ALICE\s+ORDER_CLERK \(Full\)/.test(r) && /BOB\s+group Sales team -> ORDER_CLERK \(Full\)/.test(r), "users directly and through a group", r);
  ok(/Sales team\s+1\s+ORDER_CLERK \(Full\)/.test(r), "groups that give it", r);
  has(r, "users who can use it (3)", "the users' list followed IFS's next links to the end");
  ok(st.log.some((l) => /GrantedUsers\?\$skiptoken=1$/.test(l.path)), "and IFS's next link was read");
  has(r, "Customer Order  CustomerOrder/Form", "pages that run on it");
  r = await P.permissions(hub, { projection: "CustomerHandling", user: "alice" });
  has(r, "ALICE can use it through:\n  ORDER_CLERK -> ORDER_BASE (ReadOnly)", "a person's path through an included set");
  r = await P.permissions(hub, { projection: "CustomerOrderHandling", user: "ALICE", action: "CustomerOrder.Release" });
  has(r, "ORDER_CLERK (Full): entity action CustomerOrder.Release - granted", "an entity action's grant");
  has(r, "Yes: ALICE can run it, through ORDER_CLERK.", "and the answer");
  lacks(r, "CustomerOrderLine", "an action of the same name on another entity is not it");
  has(await P.permissions(hub, { projection: "CustomerOrderHandling", user: "ALICE", action: "CustomerOrderLine.Release" }), "No: none of the sets that give ALICE this projection grants that action.", "the entity decides which action");
  r = await P.permissions(hub, { projection: "CustomerOrderHandling", user: "BOB", action: "cancel" });
  has(r, "No: none of the sets that give BOB this projection grants that action.", "an action not granted");
  has(await P.permissions(hub, { projection: "CustomerOrderHandling", user: "ALICE", action: "Nope" }), "Its actions: CustomerOrder.Cancel, CustomerOrder.Release, CustomerOrderLine.Release, ReleaseOrders", "an unknown action lists the real ones");
  r = await P.permissions(hub, { projection: "CustomerOrderHandling", user: "carol" });
  has(r, "user CAROL is INACTIVE", "an inactive user is said to be one");
  has(r, "No: CAROL cannot use CustomerOrderHandling", "and has no path");
  has(await P.permissions(hub, { projection: "CustomerHandling", permission_set: "order_clerk" }), "ORDER_CLERK grants it: through ORDER_BASE (ReadOnly)", "a set's path to a projection");
  has(await P.permissions(hub, { projection: "NoSuch" }), "No projection NoSuch.", "an unknown projection");
  has(await P.permissions(hub, { projection: "CustomerOrderHandling", action: "Release" }), "action needs user or permission_set", "action needs whose access");

  // ---- a permission set, a user, a group, a search, a comparison
  r = await P.permissions(hub, { permission_set: "order_clerk" });
  has(r, "Permission set ORDER_CLERK - Order clerk", "set header");
  ok(/ORDER_BASE\s+Order base/.test(r), "what it includes", r);
  ok(/DEFINE SQL\s+Define SQL\s+via ORDER_BASE/.test(r), "a privilege it inherits, with its description", r);
  ok(/user groups granted it \(1\):\n\s+group\n\s+Sales team/.test(r), "groups by name", r);
  ok(/CustomerOrderHandling\s+Full\s+direct/.test(r) && /CustomerHandling\s+ReadOnly\s+via ORDER_BASE/.test(r), "projections, direct and inherited", r);
  lacks(r, "G-0001-XYZ", "a group id is not shown");
  r = await P.permissions(hub, { permission_set: "ORDER_CLERK", section: "lobbies" });
  has(r, "LOBBY-1", "a section in full");
  lacks(r, "projections it grants", "and only that section");
  r = await P.permissions(hub, { permission_set: "ORDER_CLERK", filter: "invoice" });
  lacks(r, "CustomerOrderHandling", "filter keeps only matching rows");
  has(await P.permissions(hub, { permission_set: "FND_ENDUSER" }), "IFS-managed: IFS refuses changes", "an IFS-managed set says so");
  has(await P.permissions(hub, { permission_set: "ORDER" }), "No permission set ORDER. Names containing it: ORDER_BASE (Order base), ORDER_CLERK (Order clerk).", "an unknown set suggests names");
  r = await P.permissions(hub, { user: "bob" });
  ok(/REPORT_VIEWER\s+Direct/.test(r) && /ORDER_CLERK\s+Group \(group Sales team\)/.test(r) && /ORDER_BASE\s+Group/.test(r), "a user's sets and how each is held", r);
  r = await P.permissions(hub, { group: "sales TEAM" });
  has(r, "User group Sales team", "a group by its name in any case");
  ok(/ORDER_CLERK\s+Order clerk/.test(r) && /BOB/.test(r), "its sets and users", r);
  r = await P.permissions(hub, { search: "order" });
  ok(/permission sets \(2\)/.test(r) && /projections \(2\):\n  CustomerOrderHandling/.test(r), "search finds sets and projections", r);
  r = await P.permissions(hub, { permission_set: "ORDER_CLERK", compare_with: "REPORT_VIEWER" });
  has(r, "only in ORDER_CLERK (2): CustomerOrderHandling (Full), SalesDeskHandling (Full)", "compare: only in A");
  has(r, "only in REPORT_VIEWER (1): OrderReportHandling (ReadOnly)", "compare: only in B");

  // ---- grants: a dry run sends nothing
  const before = writes();
  r = await P.permissions(hub, { permission_set: "report_viewer", read_only: true, grant: { projections: ["invoicehandling", "OrderReportHandling", "NoSuchHandling"], system_privileges: ["define sql"], users: ["alice", "carol"], groups: ["Finance"], permission_sets: ["order_base"] } });
  has(r, "Dry run - nothing was written to CFG", "a grant is a dry run");
  ok(writes() === before, "and sent nothing", writes() - before);
  has(r, "projection OrderReportHandling is already granted to REPORT_VIEWER (ReadOnly).", "an existing grant with the asked access is left");
  has(r, "projection NoSuchHandling: No projection NoSuchHandling.", "an unknown projection is named");
  has(r, "user CAROL is inactive", "an inactive user is granted, with a note");
  has(r, "POST PermissionSetHandling.svc/AddProjectionsVirtuals  {\"Role\":\"REPORT_VIEWER\"}", "the projection grant is staged");
  has(r, "POST PermissionSetHandling.svc/GrantProjections  {\"Projections\":\"PROJECTION_NAME=InvoiceHandling^\",\"Role\":\"REPORT_VIEWER\"}", "in IFS's spelling, as IFS's selection string");
  has(r, "AddProjectionsVirtuals(Objkey='%3CObjkey%20from%20step%201%3E')/IfsApp.PermissionSetHandling.AddProjectionsVirtual_CleanupVirtualEntity", "and cleaned up");
  has(r, "{\"SysPrivileges\":\"PRIVILEGE_ID=DEFINE SQL^\",\"Role\":\"REPORT_VIEWER\"}", "system privilege");
  has(r, "{\"Role\":\"REPORT_VIEWER\",\"Grantees\":\"IDENTITY=ALICE^;IDENTITY=CAROL^\"}", "two users in one call");
  has(r, "{\"Role\":\"REPORT_VIEWER\",\"Grantees\":\"USER_GROUP_ID=G-0002-ABC^\"}", "a group by its id, found by its name");
  has(r, "{\"PermissionSetName\":\"REPORT_VIEWER\"}", "a permission set grant is staged with PermissionSetName");
  has(r, "{\"Role\":\"REPORT_VIEWER\",\"RolesToGrant\":\"ROLE=ORDER_BASE^\"}", "and granted as ROLE=");
  has(r, "make InvoiceHandling read-only (IFS grants a projection with full access", "read_only follows the grant");
  has(r, "Not yet proven live: changing a grant's access", "and says it is not proven");

  // ---- apply
  const n0 = st.log.length;
  r = await P.permissions(hub, { permission_set: "REPORT_VIEWER", read_only: true, grant: { projections: ["InvoiceHandling"], system_privileges: ["DEFINE SQL"], users: ["ALICE", "CAROL"], groups: ["Finance"], permission_sets: ["ORDER_BASE"] }, apply: true });
  has(r, "Changed REPORT_VIEWER on CFG:", "applied");
  const seq = st.log.slice(n0).filter((l) => l.method === "POST").map((l) => l.path.replace(/^PermissionSetHandling\.svc\//, "").replace(/\(Objkey='[^']*'\)\/IfsApp\.PermissionSetHandling\.\w+_CleanupVirtualEntity/, " cleanup").replace(/^ProjectionGrants\([^)]*\)\/IfsApp\.PermissionSetHandling\./, ""));
  ok(seq.join(" | ") === "AddProjectionsVirtuals | GrantProjections | AddProjectionsVirtuals cleanup | AddSystemPrivilegesVirtuals | GrantSystemPrivileges | AddSystemPrivilegesVirtuals cleanup | AddPermissionSetVirtuals | GrantPermissionSets | AddPermissionSetVirtuals cleanup | AddUsersVirtuals | GrantUsers | AddUsersVirtuals cleanup | AddGroupsVirtuals | GrantGroups | AddGroupsVirtuals cleanup | ProjectionGrant_GrantReadOnly", "stage, grant, clean up per kind, then the access", seq.join(" | "));
  ok(S.grants.REPORT_VIEWER.InvoiceHandling === "ReadOnly" && S.privGrants.REPORT_VIEWER.indexOf("DEFINE SQL") >= 0 && S.userRoles.ALICE.indexOf("REPORT_VIEWER") >= 0 && S.userRoles.CAROL.indexOf("REPORT_VIEWER") >= 0 && S.groupRoles["G-0002-ABC"].indexOf("REPORT_VIEWER") >= 0 && S.includes.REPORT_VIEWER.indexOf("ORDER_BASE") >= 0, "all of it is in IFS", JSON.stringify(S.grants.REPORT_VIEWER));
  const ro = st.log.slice(n0).find((l) => /GrantReadOnly/.test(l.path));
  ok(ro && /^W\/"pg-\d+"$/.test(ro.ifMatch), "the access action carries the grant's ETag", ro && ro.ifMatch);
  has(r, "projection InvoiceHandling: granted (ReadOnly)", "read back: the projection and its access");
  has(r, "user group Finance: granted", "read back: the group, by name");
  has(r, "permission set ORDER_BASE: granted", "read back: the structure");

  // already granted, other access
  r = await P.permissions(hub, { permission_set: "REPORT_VIEWER", read_only: false, grant: { projections: ["OrderReportHandling"] }, apply: true });
  has(r, "give OrderReportHandling full access (it is ReadOnly", "an existing grant's access is changed");
  ok(S.grants.REPORT_VIEWER.OrderReportHandling === "Full", "to full", S.grants.REPORT_VIEWER.OrderReportHandling);

  // nothing to do; the IFS-managed refusal; a refused grant still cleans up
  has(await P.permissions(hub, { permission_set: "REPORT_VIEWER", grant: { users: ["ALICE"] } }), "Nothing to change on REPORT_VIEWER:\n  user ALICE is already granted to REPORT_VIEWER.", "nothing to change");
  const n1 = writes();
  r = await P.permissions(hub, { permission_set: "FND_ENDUSER", grant: { projections: ["InvoiceHandling"] }, apply: true });
  has(r, "FND_ENDUSER is IFS-managed: IFS refuses changes to its projections (InvoiceHandling left alone)", "an IFS-managed set's projections are refused first");
  ok(writes() === n1, "and nothing is sent", writes() - n1);
  has(await P.permissions(hub, { permission_set: "FND_ENDUSER", grant: { users: ["BOB"] } }), "\"Grantees\":\"IDENTITY=BOB^\"", "but it can be granted to users");
  const cleaned = (st.cleaned || []).length;
  r = await P.permissions(hub, { permission_set: "ORDER_BASE", grant: { projections: ["RefusedHandling"] }, apply: true });
  has(r, "FAILED (400", "a refused grant fails");
  has(r, "The stub refuses RefusedHandling", "with IFS's reason");
  ok((st.cleaned || []).length === cleaned + 1, "and its staging row is still cleaned up", (st.cleaned || []).length - cleaned);
  has(r, "projection RefusedHandling: NOT granted", "read back says so");

  // ---- revokes
  r = await P.permissions(hub, { permission_set: "REPORT_VIEWER", revoke: { projections: ["InvoiceHandling", "CustomerHandling", "FrameworkServices"], system_privileges: ["DEFINE SQL"], users: ["alice"], groups: ["finance"], permission_sets: ["ORDER_BASE"] } });
  has(r, "projection CustomerHandling is not REPORT_VIEWER's own grant: it comes from ORDER_BASE", "an inherited grant is not revoked here");
  has(r, "projection FrameworkServices is not granted to REPORT_VIEWER - nothing to revoke.", "a grant it does not have");
  has(r, "POST PermissionSetHandling.svc/RevokeProjection  {\"Role\":\"REPORT_VIEWER\",\"Projection\":\"InvoiceHandling\"}", "revoke a projection");
  has(r, "POST PermissionSetHandling.svc/RevokeSystemPrivilege  {\"PrivilegeId\":\"DEFINE SQL\",\"Role\":\"REPORT_VIEWER\"}", "revoke a privilege");
  has(r, "POST PermissionSetHandling.svc/RevokePermissionSet  {\"Role\":\"REPORT_VIEWER\",\"RoleToRevoke\":\"ORDER_BASE\"}", "revoke from the structure");
  has(r, "POST PermissionSetHandling.svc/RevokeUser  {\"Role\":\"REPORT_VIEWER\",\"Grantee\":\"ALICE\"}", "revoke a user");
  has(r, "POST PermissionSetHandling.svc/RevokeGroup  {\"Role\":\"REPORT_VIEWER\",\"Grantee\":\"G-0002-ABC\"}", "revoke a group by its id");
  r = await P.permissions(hub, { permission_set: "REPORT_VIEWER", revoke: { projections: ["InvoiceHandling"], system_privileges: ["DEFINE SQL"], users: ["alice"], groups: ["finance"], permission_sets: ["ORDER_BASE"] }, apply: true });
  ok(/projection InvoiceHandling: revoked/.test(r) && /user ALICE: revoked/.test(r) && /user group Finance: revoked/.test(r) && /permission set ORDER_BASE: revoked/.test(r) && /system privilege DEFINE SQL: revoked/.test(r), "every revoke read back", r);
  ok(!S.grants.REPORT_VIEWER.InvoiceHandling && S.userRoles.ALICE.indexOf("REPORT_VIEWER") < 0 && S.groupRoles["G-0002-ABC"].indexOf("REPORT_VIEWER") < 0 && S.includes.REPORT_VIEWER.indexOf("ORDER_BASE") < 0, "and gone from IFS");
  has(await P.permissions(hub, { grant: { users: ["ALICE"] } }), "give permission_set", "grant needs the set");
  has(await P.permissions(hub, { permission_set: "REPORT_VIEWER", grant: { roles: ["X"] } }), "grant and revoke take projections, system_privileges, permission_sets, users, groups", "an unknown kind is refused");

  // ---- page configurations: helpers
  ok(PC.modelOf("page/SalesDesk/Form").client === "SalesDesk" && PC.modelOf("https://x/main/ifsapplications/web/page/SalesDesk/Form?x=1").id === MODEL && PC.modelOf("ClientMetadata.client:SalesDesk").client === "SalesDesk" && PC.modelOf("not a page!") === null, "a page by name, route, URL or model id");
  ok(PC.jdiff({ a: "[#[translatesys:X:WEB:Hello]#]", b: [] }, { a: "Hello" }, 9).list.length === 0, "a translation marker compares by its text; [] is not set");
  const dn = PC.jdiff({ cols: [{ name: "A", w: 1 }, { name: "B" }] }, { cols: [{ name: "B" }, { name: "A", w: 2 }, { name: "C" }] }, 9).list.map((d) => d.path).join();
  ok(dn === "cols[A].w,cols[C]", "named items are matched by name, not position", dn);

  // ---- the configured pages
  r = await PC.pageConfig(hub, {});
  has(r, "2 configured pages:", "the configured pages");
  has(r, "- SalesDesk (Standard, SalesDeskHandling): global Published, BEHIND; ACME Draft, up to date", "each with its contexts and state");
  r = await PC.pageConfig(hub, { behind: true });
  has(r, "1 configured page with a context BEHIND the code:", "behind: true");
  lacks(r, "Customer (", "only the ones behind");
  has(await PC.pageConfig(hub, { search: "cust" }), "- Customer (Standard, CustomerHandling): global Published, up to date", "search");

  // ---- one page
  r = await PC.pageConfig(hub, { page: "SalesDesk" });
  has(r, "Page SalesDesk (ClientMetadata.client:SalesDesk)", "page header");
  has(r, "- global: Published, BEHIND - 2 artifacts", "global's state");
  has(r, "- ACME: Draft, up to date - 1 artifact; unpublished changes; never published", "ACME's state");
  has(r, "    list:OrderList  Published, BEHIND", "an artifact behind the code");
  has(await PC.pageConfig(hub, { page: "Nowhere" }), "Not configured in any context: it runs on the code.", "a page nobody configured");

  // ---- one context: what it is behind
  r = await PC.pageConfig(hub, { page: "SalesDesk", context: "global" });
  has(r, "published; no unpublished changes", "publish state");
  has(r, "changed in the code since it was configured:", "what it is behind");
  has(r, "columns[Customer].label: \"Customer No\" -> \"Customer\"", "a label the code changed");
  has(r, "columns[Region]: (not set) -> {\"name\":\"Region\",\"label\":\"Region\"}", "a column the code added");
  has(r, "Mark as resolved in Page Designer only moves the base", "what to do about it");
  r = await PC.pageConfig(hub, { page: "SalesDesk", context: "ACME" });
  has(r, "never published; has unpublished changes", "a draft context");
  lacks(r, "changed in", "nothing behind there");

  // ---- one artifact
  r = await PC.pageConfig(hub, { page: "SalesDesk", artifact: "list:OrderList" });
  has(r, "What the configuration changes, against the code:", "what the configuration changes");
  has(r, "columns[OrderNo].label: \"Order\" -> \"Order no\"", "a changed label");
  has(r, "columns[Region]: {\"name\":\"Region\",\"label\":\"Region\"} -> (not set)", "the column it hides");
  has(r, "orderby: (not set) -> [{\"OrderNo\":\"asc\"}]", "a sort order it adds");
  has(r, "BEHIND:", "and what it is behind");
  r = await PC.pageConfig(hub, { page: "SalesDesk", context: "ACME", artifact: "list:OrderList" });
  has(r, "against the published global configuration:", "a context is laid over global");
  has(r, "columns[Customer]: {\"name\":\"Customer\",\"label\":\"Customer No\"} -> (not set)", "and compared with it");
  has(await PC.pageConfig(hub, { page: "SalesDesk", context: "ACME", artifact: "page:Form" }), "Not configured in context ACME. Its configured artifacts: list:OrderList.", "an artifact not configured there");
  has(await PC.pageConfig(hub, { page: "SalesDesk", artifact: "page:Form" }), "It is the same as the code - the configuration changes nothing in it.", "a label marker with the same text is no change");

  // ---- commands
  r = await PC.pageConfig(hub, { page: "SalesDesk", commands: true });
  has(r, "Commands of SalesDesk in context global, from published (projection SalesDeskHandling): 3", "commands of the published model");
  has(r, "- ReleaseCommand \"Release\" on SalesOrder: action SalesDeskHandling.Release (bound)", "an action inside a branch");
  has(r, "- PrintCommand \"Print order\": action OrderReportHandling.OrderReport report SALES_ORDER_REP; print dialog", "a report and its print dialog");
  has(r, "- OpenCustomer \"Customer\": navigate page/Customer/Form", "a navigation");
  has(await PC.pageConfig(hub, { page: "SalesDesk", context: "ACME", commands: true }), "from the code (context ACME was never published)", "a never-published context runs on the code");
  r = await PC.pageConfig(hub, { page: "SalesDesk", commands: true, filter: "report" });
  lacks(r, "OpenCustomer", "commands filter");

  // ---- who can use the page
  r = await PC.pageConfig(hub, { page: "SalesDesk", access: true });
  has(r, "Page SalesDesk runs on projection SalesDeskHandling.", "the page's projection");
  ok(/ORDER_CLERK\s+Full/.test(r) && /ALICE/.test(r), "and who can use it", r);
  r = await PC.pageConfig(hub, { page: "SalesDesk", user: "bob", command: "release" });
  has(r, "Command ReleaseCommand \"Release\" runs: action SalesDeskHandling.Release (bound)", "a command by its label");
  has(r, "Yes: BOB can run it, through ORDER_CLERK.", "and whether a user may run it");
  has(await PC.pageConfig(hub, { page: "SalesDesk", permission_set: "REPORT_VIEWER", command: "ReleaseCommand" }), "No: permission set REPORT_VIEWER does not grant SalesDeskHandling", "a set that cannot");

  // ---- two contexts, two environments
  r = await PC.pageConfig(hub, { page: "SalesDesk", compare_context: "ACME" });
  has(r, "CFG · global compared with CFG · ACME", "two contexts");
  has(r, "- list:OrderList: differs (CFG · global Published, BEHIND; CFG · ACME Draft):", "an artifact in both that differs");
  has(r, "- page:Form: only in CFG · global (Published)", "an artifact in one only");
  has(await PC.pageConfig(hub, { page: "SalesDesk", compare_context: "global" }), "must name another context or environment", "comparing a context with itself");
  const { st: st2, server: server2 } = await stubIfs();
  try {
    st2.pc.data = st2.pc.data.filter((d) => d.ScopeId === "global").map((d) => (d.DataId === "page:Form" ? Object.assign({}, d, { Content: JSON.stringify({ name: "Form", label: "Sales Desk (UAT)" }) }) : d));
    const hub2 = new Hub({ environments: { CFG: { host: "acme-cfg.ifs.cloud", port: 0 }, UAT: { host: "acme-uat.ifs.cloud", port: 0 } } }, { originFor: (n) => (n === "UAT" ? st2.origin : st.origin), openBrowser: (u) => (u.indexOf(st2.origin) === 0 ? browser(st2) : browser(st))(u), saveGapMs: 0 });
    r = await PC.pageConfig(hub2, { env: "CFG", page: "SalesDesk", compare_env: "uat" });
    has(r, "CFG · global compared with UAT · global", "two environments");
    has(r, "- page:Form: differs", "an artifact that differs between them");
    has(r, "label: \"Sales Desk\" -> \"Sales Desk (UAT)\"", "with the value on each side");
    has(r, "1 the same.", "and the rest the same");
  } finally {
    server2.close();
  }
  has(await PC.pageConfig(hub, { context: "global" }), "Give page", "context without page");
}

module.exports = { permSeed, pageSeed, stub, tests };
