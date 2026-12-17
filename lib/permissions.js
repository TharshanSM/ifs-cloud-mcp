"use strict";
// Permission sets, users, groups and projections in a live environment, and
// the grants between them: the reads and writes IFS's own Permission Sets
// pages make, checked against the 25.1.3 PermissionSetHandling, UserHandling
// and UserGroupHandling projections and PermissionSetHandling's .plsvc:
// - a grant is: stage the assistant's virtual (Add…Virtuals), call the
//   unbound Grant… action, clean the virtual up - the cleanup runs whether
//   the grant worked or not;
// - Grant… takes IFS's selection string, KEY=value^ joined by ; (the .plsvc
//   tokenizes on ;), so several of one kind go in one call;
// - GrantProjections grants Full access (Fnd_Projection_Grant_API.Grant_All);
//   read-only is ProjectionGrant's own GrantReadOnly action, GrantFull the
//   way back;
// - a revoke is one unbound action per grant, and only a DIRECT grant can be
//   revoked from a set: an inherited one belongs to the set that holds it;
// - IFS refuses changes to an IFS-managed set's projections, privileges and
//   structure (IFS_MANAGED) and a Limited Task User set's projections and
//   privileges (LTU); granting such a set to users and groups is allowed.
// Rows of the effective (All…) lists carry SourcePermissionSet 'This' for the
// set's own grants; any other value means it comes from Role, a set this one
// includes.

const { call, errText, q, key, filter } = require("./client");
const { Run, rowsOf, val, one, table, cap, head, objkeyOf, preflight } = require("./tools").helpers;

const PS = "PermissionSetHandling.svc/";
const UH = "UserHandling.svc/";
const UG = "UserGroupHandling.svc/";
const MAX_ROWS = 5000;
const SHOW = 25;
const setPath = (r) => PS + "PermissionSets(Role='" + key(r) + "')";
const projPath = (p) => PS + "Projections(ProjectionName='" + key(p) + "')";
const userPath = (u) => UH + "Users(Identity='" + key(u) + "')";
const stopped = () => Object.assign(new Error("stopped"), { stopped: true });
const lc = (v) => String(v == null ? "" : v).toLowerCase();
const has = (attr, text) => "contains(tolower(" + attr + ")," + q(lc(text)) + ")";
const isManaged = (t) => /^IFS[ _]?Managed/i.test(String(t || ""));
const own = (r) => r.SourcePermissionSet === "This";
const path = (r) => (own(r) ? "direct" : "via " + r.Role);
const list = (v) => [].concat(v == null ? [] : v).map((x) => String(x == null ? "" : x).trim()).filter(Boolean);
const uniq = (arr) => { const seen = new Set(); return arr.filter((x) => { const k = lc(x); if (seen.has(k)) return false; seen.add(k); return true; }); };

// Any text field of the row contains the text.
const matches = (row, text) => !text || Object.keys(row || {}).some((k) => k[0] !== "@" && (typeof row[k] === "string" || typeof row[k] === "number") && lc(row[k]).indexOf(lc(text)) >= 0);

// A next link as a path under the projections, or null outside them.
function continuation(link) {
  const raw = String(link || ""), marker = "/main/ifsapplications/projection/v1/";
  if (/^https?:\/\//i.test(raw)) { const u = new URL(raw); const at = u.pathname.indexOf(marker); return at < 0 ? null : u.pathname.slice(at + marker.length) + u.search; }
  const at = raw.indexOf(marker);
  return at < 0 ? raw.replace(/^\/+/, "") : raw.slice(at + marker.length);
}

// Every row of a list, following IFS's next links, up to max: { rows, more } or { error }.
async function readAll(s, p, max) {
  const out = [], seen = new Set();
  let next = p;
  while (next && out.length < (max || MAX_ROWS)) {
    seen.add(next);
    const r = await call(s, { method: "GET", path: next });
    if (!r.ok) return { error: errText(r), rows: out };
    out.push(...rowsOf(r));
    const link = r.body && r.body["@odata.nextLink"];
    next = link ? continuation(link) : null;
    if (next && seen.has(next)) next = null;
  }
  return { rows: out.slice(0, max || MAX_ROWS), more: !!next || out.length > (max || MAX_ROWS) };
}

// A list for the answer: its rows, or the reason it could not be read.
async function rowsOrNote(s, p, max) {
  const r = await readAll(s, p, max);
  return r.error ? { rows: [], note: "could not be read - " + r.error } : { rows: r.rows, more: r.more };
}

// "title (n):" and up to limit rows; the rest are counted.
function section(out, title, got, rows, cols, limit, hint) {
  if (got.note) { out.push(title + ": " + got.note); return; }
  out.push(title + " (" + rows.length + (got.more ? "+" : "") + ")" + (rows.length ? ":" : ""));
  if (!rows.length) return;
  out.push(...table(rows.slice(0, limit), cols));
  if (rows.length > limit) out.push("  … " + (rows.length - limit) + " more" + (hint ? " - " + hint : ""));
  else if (got.more) out.push("  … more exist" + (hint ? " - " + hint : ""));
}

// ------------------------------------------------------------------ names
async function roleHeader(s, name) {
  const r = await call(s, { method: "GET", path: setPath(String(name).trim().toUpperCase()) + "?$select=Role,Description,SecurityRoleType,FndRoleType,FndRoleDeliveryType,NumGrantedProjections,NumGrantedSystemPrivileges" });
  if (r.ok) return { row: r.body };
  if (r.status !== 404) return { error: errText(r) };
  const near = await call(s, { method: "GET", path: PS + "PermissionSets?$select=Role,Description&" + filter(has("Role", name) + " or " + has("Description", name)) + "&$orderby=Role&$top=20" });
  return { missing: "No permission set " + name + "." + nearText(rowsOf(near), "Role", "Description") };
}

function nearText(rows, k, d) {
  return rows.length ? " Names containing it: " + rows.map((r) => r[k] + (d && r[d] ? " (" + one(r[d], 50) + ")" : "")).join(", ") + "." : "";
}

async function projectionName(s, name) {
  const r = await call(s, { method: "GET", path: projPath(String(name).trim()) + "?$select=ProjectionName,Description,Component,Categories" });
  if (r.ok) return { row: r.body };
  if (r.status !== 404) return { error: errText(r) };
  const near = await call(s, { method: "GET", path: PS + "Projections?$select=ProjectionName,Description&" + filter(has("ProjectionName", name)) + "&$orderby=ProjectionName&$top=20" });
  const hits = rowsOf(near), exact = hits.find((x) => lc(x.ProjectionName) === lc(String(name).trim()));
  if (exact) return { row: exact };
  return { missing: "No projection " + name + "." + nearText(hits, "ProjectionName") };
}

async function userHeader(s, name) {
  const id = String(name).trim().toUpperCase();
  const r = await call(s, { method: "GET", path: userPath(id) });
  if (r.ok) return { row: r.body };
  if (r.status !== 404) return { error: errText(r) };
  const near = await call(s, { method: "GET", path: UH + "Users?$select=Identity,Description,Active&" + filter(has("Identity", name) + " or " + has("Description", name)) + "&$orderby=Identity&$top=20" });
  return { missing: "No user " + id + "." + nearText(rowsOf(near), "Identity", "Description") };
}

// A group by its name (what people see) or its id.
async function groupHeader(s, name) {
  const r = await call(s, { method: "GET", path: UG + "UserGroups?$select=UserGroupId,Name,Status&" + filter(has("Name", name) + " or " + has("UserGroupId", name)) + "&$orderby=Name&$top=50" });
  if (!r.ok) return { error: errText(r) };
  const rows = rowsOf(r), t = lc(String(name).trim());
  const exact = rows.filter((x) => lc(x.Name) === t || lc(x.UserGroupId) === t);
  if (exact.length === 1) return { row: exact[0] };
  if (exact.length > 1) return { missing: "Several user groups are called " + name + ": " + exact.map((x) => x.Name + " (id " + x.UserGroupId + ")").join(", ") + ". Give the id." };
  return { missing: "No user group " + name + "." + nearText(rows, "Name") };
}

// ------------------------------------------------------------------ a permission set
const ROLE_SECTIONS = ["projections", "privileges", "users", "groups", "structure", "pages", "lobbies"];

async function roleView(s, a) {
  const h = await roleHeader(s, a.permission_set);
  if (h.error || h.missing) return head(s) + "\n" + (h.error || h.missing);
  const R = h.row.Role, base = setPath(R), f = a.filter ? String(a.filter) : "";
  const sec = a.section ? lc(a.section) : "";
  if (sec && ROLE_SECTIONS.indexOf(sec) < 0) return "section is one of " + ROLE_SECTIONS.join(", ") + ".";
  const full = (n) => !!f || sec === n;
  const want = (n) => !sec || sec === n;
  const limit = (n) => (full(n) ? MAX_ROWS : SHOW);
  const keep = (rows) => rows.filter((r) => matches(r, f));
  const out = [head(s) + " Permission set " + R + (h.row.Description ? " - " + h.row.Description : "")];
  out.push("  " + [h.row.FndRoleType && "type " + h.row.FndRoleType, h.row.FndRoleDeliveryType && "delivery " + h.row.FndRoleDeliveryType, h.row.SecurityRoleType && "security type " + h.row.SecurityRoleType].filter(Boolean).join(", "));
  out.push("  its own grants: " + val(h.row.NumGrantedProjections == null ? "?" : h.row.NumGrantedProjections) + " projections, " + val(h.row.NumGrantedSystemPrivileges == null ? "?" : h.row.NumGrantedSystemPrivileges) + " system privileges");
  if (isManaged(h.row.FndRoleDeliveryType)) out.push("  IFS-managed: IFS refuses changes to its projections, privileges and structure (duplicate it to change a copy)");
  if (f) out.push("  rows containing \"" + f + "\" only");

  if (want("structure")) {
    const g = await rowsOrNote(s, base + "/GrantedPermissionSets", limit("structure"));
    const e = await rowsOrNote(s, base + "/Grantees?$select=Role,Description", limit("structure"));
    section(out, "includes these permission sets (their grants reach " + R + "'s users)", g, keep(g.rows).map((r) => ({ set: r.GrantedRole || r.Role, description: r.Description || "" })), ["set", "description"], limit("structure"));
    section(out, "is included in", e, keep(e.rows).map((r) => ({ set: r.Role, description: r.Description || "" })), ["set", "description"], limit("structure"));
  }
  if (want("privileges")) {
    const all = await rowsOrNote(s, base + "/AllGrantedSystemPrivileges", MAX_ROWS);
    const mine = await rowsOrNote(s, base + "/SystemPrivilegeGrants?$expand=" + encodeURIComponent("SystemPrivilegeRef($select=Description)"), MAX_ROWS);
    const cat = await rowsOrNote(s, PS + "NotGrantedSystemPrivileges(Role='" + key(R) + "')?$select=PrivilegeId,Description", MAX_ROWS);
    const desc = {};
    for (const r of cat.rows) desc[r.PrivilegeId] = r.Description;
    for (const r of mine.rows) desc[r.PrivilegeId] = (r.SystemPrivilegeRef && r.SystemPrivilegeRef.Description) || desc[r.PrivilegeId];
    const rows = all.note ? mine.rows.map((r) => ({ PrivilegeId: r.PrivilegeId, SourcePermissionSet: "This", Role: R })) : all.rows;
    section(out, "system privileges", all.note && mine.note ? all : {}, keep(rows.map((r) => ({ privilege: r.PrivilegeId, description: desc[r.PrivilegeId] || "", path: path(r) }))), ["privilege", "description", "path"], limit("privileges"));
  }
  if (want("groups")) {
    const g = await rowsOrNote(s, base + "/AllGrantedGroups", limit("groups"));
    section(out, "user groups granted it", g, keep(g.rows).map((r) => ({ group: r.Name || r.UserGroupId })), ["group"], limit("groups"), "section: \"groups\"");
  }
  if (want("users")) {
    if (full("users")) {
      const u = await rowsOrNote(s, base + "/AllGrantedUsers", MAX_ROWS);
      section(out, "users who hold it (directly, or through a set that includes it)", u, keep(u.rows).map((r) => ({ user: r.Identity, path: path(r) })), ["user", "path"], MAX_ROWS);
    } else {
      const u = await rowsOrNote(s, base + "/UserGrants", MAX_ROWS);
      section(out, "users granted it directly", u, keep(u.rows).map((r) => ({ user: r.Identity })), ["user"], SHOW, "section: \"users\" lists them all, with those who hold it through another set");
    }
  }
  if (want("projections")) {
    const p = await rowsOrNote(s, base + "/AllGrantedProjections" + (full("projections") ? "" : "?$top=" + (SHOW + 1)), full("projections") ? MAX_ROWS : SHOW + 1);
    if (!full("projections") && p.rows.length > SHOW) { p.more = true; p.rows = p.rows.slice(0, SHOW); }
    section(out, "projections it grants", p, keep(p.rows).map((r) => ({ projection: r.Projection, access: r.AccessLevel || "", path: path(r) })), ["projection", "access", "path"], limit("projections"), "section: \"projections\" lists them all; filter finds one");
  }
  if (sec === "pages" || (f && !sec)) {
    const p = await rowsOrNote(s, base + "/AllAvailablePages", MAX_ROWS);
    section(out, "pages it opens", p, keep(p.rows).map((r) => ({ page: r.Label || r.Page, route: (r.Client || "") + "/" + (r.Page || ""), projection: r.Projection, path: path(r) })), ["page", "route", "projection", "path"], MAX_ROWS);
  }
  if (sec === "lobbies" || (f && !sec)) {
    const l = await rowsOrNote(s, base + "/AllGrantedLobbyPages", MAX_ROWS);
    section(out, "lobby pages", l, keep(l.rows).map((r) => ({ lobby: r.LobbyId, path: path(r) })), ["lobby", "path"], MAX_ROWS);
  }
  if (!sec && !f) out.push("(section: projections, privileges, users, groups, structure, pages or lobbies lists one in full; filter finds rows in all of them)");
  return cap(out.join("\n"));
}

// ------------------------------------------------------------------ a projection: who can use it
async function projectionView(s, a) {
  const h = await projectionName(s, a.projection);
  if (h.error || h.missing) return head(s) + "\n" + (h.error || h.missing);
  const P = h.row.ProjectionName, base = projPath(P), f = a.filter ? String(a.filter) : "";
  const keep = (rows) => rows.filter((r) => matches(r, f));
  const out = [head(s) + " Projection " + P + (h.row.Description ? " - " + h.row.Description : "") + (h.row.Component ? " (" + h.row.Component + ")" : "")];
  if (f) out.push("  rows containing \"" + f + "\" only");
  const roles = await rowsOrNote(s, base + "/PermissionSetsGrantingProjection", MAX_ROWS);
  section(out, "permission sets that grant it", roles, keep(roles.rows).map((r) => ({ set: r.Role, access: r.AccessLevel || "", delivery: r.FndRoleDeliveryType || "", description: r.PermissionSetDescription || "" })), ["set", "access", "delivery", "description"], f ? MAX_ROWS : 60, "filter narrows them");
  const users = await rowsOrNote(s, base + "/GrantedUsers", MAX_ROWS);
  const gusers = await rowsOrNote(s, base + "/GrantedUserGroupUsers", MAX_ROWS);
  const byUser = {};
  for (const r of users.rows) (byUser[r.GrantedUser] = byUser[r.GrantedUser] || []).push(userPathText(r));
  for (const r of gusers.rows) (byUser[r.GrantedUser] = byUser[r.GrantedUser] || []).push(userPathText(r));
  const urows = keep(Object.keys(byUser).sort().map((u) => ({ user: u, through: uniq(byUser[u]).join("; ") })));
  section(out, "users who can use it", users.note ? users : { more: users.more || gusers.more }, urows, ["user", "through"], f ? MAX_ROWS : SHOW, "pass user for one person's paths, or filter");
  const byGroup = {};
  for (const r of gusers.rows) { const g = byGroup[r.UserGroupName] = byGroup[r.UserGroupName] || { users: new Set(), sets: new Set() }; g.users.add(r.GrantedUser); g.sets.add(r.PermSetGrantingProj + " (" + (r.AccessLevel || "?") + ")"); }
  section(out, "user groups that give it", gusers, keep(Object.keys(byGroup).sort().map((g) => ({ group: g, users: byGroup[g].users.size, through: [...byGroup[g].sets].join(", ") }))), ["group", "users", "through"], f ? MAX_ROWS : SHOW);
  const pages = await rowsOrNote(s, base + "/Pages", MAX_ROWS);
  section(out, "pages that run on it", pages, keep(pages.rows).map((r) => ({ page: r.Label || r.Name, route: (r.Client || "") + "/" + (r.Name || ""), type: r.PageType || "", navigator: r.InNavigator ? "yes" : "" })), ["page", "route", "type", "navigator"], f ? MAX_ROWS : SHOW);
  out.push("(pass user, or permission_set, with action, to check whether someone can run one of its actions)");
  return cap(out.join("\n"));
}

function userPathText(r) {
  const acc = r.AccessLevel ? " (" + r.AccessLevel + ")" : "";
  if (r.UserGroupName) return "group " + r.UserGroupName + " -> " + r.PermSetGrantingProj + acc;
  if (!r.PermSetGrantedToUser || r.PermSetGrantedToUser === r.PermSetGrantingProj) return r.PermSetGrantingProj + acc;
  return r.PermSetGrantedToUser + " -> " + r.PermSetGrantingProj + acc;
}

// One person's (or one set's) way to a projection, and whether an action of
// it is granted. The action grants are read per set that holds the grant.
async function projectionAccess(s, a) {
  const h = await projectionName(s, a.projection);
  if (h.error || h.missing) return head(s) + "\n" + (h.error || h.missing);
  const P = h.row.ProjectionName, base = projPath(P);
  const out = [head(s) + " " + P];
  let holders = []; // { role, access, how }
  let who = "";
  if (a.user) {
    const u = await userHeader(s, a.user);
    if (u.error || u.missing) return head(s) + "\n" + (u.error || u.missing);
    const id = u.row.Identity;
    who = id;
    if (u.row.Active === false) out.push("  user " + id + " is INACTIVE - they cannot sign in at all");
    // Narrowed by IFS when it takes the filter, and always checked here too.
    const narrowed = async (nav) => {
      let r = await readAll(s, base + "/" + nav + "?" + filter("GrantedUser eq " + q(id)), MAX_ROWS);
      if (r.error) r = await readAll(s, base + "/" + nav, MAX_ROWS);
      if (r.error) throw new Error(r.error);
      return r.rows.filter((x) => lc(x.GrantedUser) === lc(id));
    };
    const rows = (await narrowed("GrantedUsers")).concat(await narrowed("GrantedUserGroupUsers"));
    if (!rows.length) return out.concat("No: " + id + " cannot use " + P + " - no permission set they hold (directly, through another set or a group) grants it.").join("\n");
    out.push(id + " can use it through:");
    for (const r of rows) out.push("  " + userPathText(r));
    for (const r of rows) if (!holders.find((x) => x.role === r.PermSetGrantingProj)) holders.push({ role: r.PermSetGrantingProj, access: r.AccessLevel || "" });
  } else {
    const rh = await roleHeader(s, a.permission_set);
    if (rh.error || rh.missing) return head(s) + "\n" + (rh.error || rh.missing);
    const R = rh.row.Role;
    who = R;
    let rows = await readAll(s, setPath(R) + "/AllGrantedProjections?" + filter("Projection eq " + q(P)), MAX_ROWS);
    if (rows.error) { rows = await readAll(s, setPath(R) + "/AllGrantedProjections", MAX_ROWS); if (rows.error) return out.concat(rows.error).join("\n"); }
    const hit = rows.rows.filter((x) => x.Projection === P);
    if (!hit.length) return out.concat("No: permission set " + R + " does not grant " + P + ", directly or through a set it includes.").join("\n");
    out.push(R + " grants it: " + hit.map((x) => (own(x) ? "its own grant" : "through " + x.Role) + " (" + (x.AccessLevel || "?") + ")").join("; "));
    holders = hit.map((x) => ({ role: own(x) ? R : x.Role, access: x.AccessLevel || "" }));
  }
  if (!a.action) return out.join("\n");

  const want = String(a.action).trim(), dot = want.indexOf(".");
  const ent = dot > 0 ? want.slice(0, dot) : "", act = dot > 0 ? want.slice(dot + 1) : want;
  out.push("action " + want + ":");
  let found = false, names = new Set(), yes = [];
  for (const hd of holders.slice(0, 10)) {
    const g = PS + "ProjectionGrants(Projection='" + key(P) + "',Role='" + key(hd.role) + "')";
    const pa = await readAll(s, g + "/ProjectionActionGrants", MAX_ROWS);
    const ea = await readAll(s, g + "/EntityActionGrants", MAX_ROWS);
    if (pa.error && ea.error) { out.push("  " + hd.role + ": the action grants could not be read - " + pa.error); continue; }
    const rows = (pa.rows || []).map((r) => Object.assign({ kind: "projection action" }, r)).concat((ea.rows || []).map((r) => Object.assign({ kind: "entity action" }, r)));
    for (const r of rows) names.add((r.Entity ? r.Entity + "." : "") + r.Action);
    const hits = rows.filter((r) => lc(r.Action) === lc(act) && (!ent || lc(r.Entity) === lc(ent)));
    if (!hits.length) continue;
    found = true;
    for (const r of hits) {
      out.push("  " + hd.role + " (" + (hd.access || "?") + "): " + r.kind + " " + (r.Entity ? r.Entity + "." : "") + r.Action + " - " + (r.Granted ? "granted" : "NOT granted"));
      if (r.Granted) yes.push(hd.role);
    }
  }
  if (holders.length > 10) out.push("  (the first 10 of " + holders.length + " sets were checked)");
  if (!found) {
    out.push("  " + P + " has no action " + want + " in the grants read." + (names.size ? " Its actions: " + [...names].sort().slice(0, 60).join(", ") + (names.size > 60 ? " …" : "") : ""));
    return cap(out.join("\n"));
  }
  out.push(yes.length ? "Yes: " + who + " can run it, through " + uniq(yes).join(", ") + "." : "No: none of the sets that give " + who + " this projection grants that action.");
  return cap(out.join("\n"));
}

// ------------------------------------------------------------------ a user, a group
async function userView(s, a) {
  const u = await userHeader(s, a.user);
  if (u.error || u.missing) return head(s) + "\n" + (u.error || u.missing);
  const id = u.row.Identity, base = userPath(id), f = a.filter ? String(a.filter) : "";
  const keep = (rows) => rows.filter((r) => matches(r, f));
  const out = [head(s) + " User " + id + (u.row.Description ? " - " + u.row.Description : "") + (u.row.Active === false ? " (INACTIVE)" : "")];
  if (u.row.WebUser) out.push("  web user: " + u.row.WebUser);
  const groups = await rowsOrNote(s, base + "/AllUserGroups?$expand=" + encodeURIComponent("UserGroupRef($select=Name)"), MAX_ROWS);
  section(out, "user groups", groups, keep(groups.rows.map((r) => ({ group: (r.UserGroupRef && r.UserGroupRef.Name) || r.UserGroupId }))), ["group"], MAX_ROWS);
  const all = await rowsOrNote(s, base + "/AllGrants", MAX_ROWS);
  const viaGroup = await rowsOrNote(s, base + "/UserGroupPermGrants", MAX_ROWS);
  const gmap = {};
  for (const r of viaGroup.rows) (gmap[r.Role] = gmap[r.Role] || []).push(r.Name);
  section(out, "permission sets in effect", all, keep(all.rows.map((r) => ({ set: r.Role, how: r.GrantType + (gmap[r.Role] ? " (group " + uniq(gmap[r.Role]).join(", ") + ")" : ""), description: r.Description || "" }))), ["set", "how", "description"], MAX_ROWS);
  out.push("(pass projection, and an action, to check what they can use)");
  return cap(out.join("\n"));
}

async function groupView(s, a) {
  const g = await groupHeader(s, a.group);
  if (g.error || g.missing) return head(s) + "\n" + (g.error || g.missing);
  const base = UG + "UserGroups(UserGroupId='" + key(g.row.UserGroupId) + "')", f = a.filter ? String(a.filter) : "";
  const keep = (rows) => rows.filter((r) => matches(r, f));
  const out = [head(s) + " User group " + g.row.Name + (g.row.Status ? " (" + g.row.Status + ")" : "")];
  const roles = await rowsOrNote(s, base + "/GroupPermissionArray", MAX_ROWS);
  section(out, "permission sets it gives its users", roles, keep(roles.rows.map((r) => ({ set: r.Role, description: r.Description || "" }))), ["set", "description"], MAX_ROWS);
  const users = await rowsOrNote(s, base + "/UsersArray?$expand=" + encodeURIComponent("UserRef($select=Active)"), MAX_ROWS);
  section(out, "users", users, keep(users.rows.map((r) => ({ user: r.UserId || r.Identity, active: r.UserRef && r.UserRef.Active === false ? "INACTIVE" : "" }))), ["user", "active"], f ? MAX_ROWS : 100, "filter narrows them");
  return cap(out.join("\n"));
}

async function searchView(s, a) {
  const t = String(a.search);
  const out = [head(s) + " Names containing \"" + t + "\" (20 of each at most; _ in IFS's filter matches any one character):"];
  const look = async (title, p, show) => {
    const r = await call(s, { method: "GET", path: p });
    if (!r.ok) { out.push(title + ": " + errText(r)); return; }
    const rows = rowsOf(r);
    out.push(title + " (" + rows.length + (rows.length >= 20 ? "+" : "") + ")" + (rows.length ? ":" : ""));
    for (const x of rows) out.push("  " + show(x));
  };
  await look("permission sets", PS + "PermissionSets?$select=Role,Description&" + filter(has("Role", t) + " or " + has("Description", t)) + "&$orderby=Role&$top=20", (x) => x.Role + (x.Description ? " - " + one(x.Description, 70) : ""));
  await look("users", UH + "Users?$select=Identity,Description,Active&" + filter(has("Identity", t) + " or " + has("Description", t)) + "&$orderby=Identity&$top=20", (x) => x.Identity + (x.Description ? " - " + one(x.Description, 70) : "") + (x.Active === false ? " (inactive)" : ""));
  await look("user groups", UG + "UserGroups?$select=UserGroupId,Name&" + filter(has("Name", t)) + "&$orderby=Name&$top=20", (x) => x.Name);
  await look("projections", PS + "Projections?$select=ProjectionName,Description&" + filter(has("ProjectionName", t)) + "&$orderby=ProjectionName&$top=20", (x) => x.ProjectionName + (x.Description ? " - " + one(x.Description, 70) : ""));
  return cap(out.join("\n"));
}

// Two sets' own grants side by side: projections (with access), system
// privileges and the sets each includes.
async function compareSets(s, a) {
  const A = await roleHeader(s, a.permission_set), B = await roleHeader(s, a.compare_with);
  for (const h of [A, B]) if (h.error || h.missing) return head(s) + "\n" + (h.error || h.missing);
  const ra = A.row.Role, rb = B.row.Role;
  const out = [head(s) + " " + ra + " compared with " + rb + " - each set's own grants (what it inherits is not compared):"];
  const both = async (nav) => [await readAll(s, setPath(ra) + nav, MAX_ROWS), await readAll(s, setPath(rb) + nav, MAX_ROWS)];
  const diff = (title, xa, xb, keyOf, extra) => {
    if (xa.error || xb.error) { out.push(title + ": could not be read - " + (xa.error || xb.error)); return; }
    const ma = new Map(xa.rows.map((r) => [keyOf(r), r])), mb = new Map(xb.rows.map((r) => [keyOf(r), r]));
    const onlyA = [...ma.keys()].filter((k) => !mb.has(k)).sort(), onlyB = [...mb.keys()].filter((k) => !ma.has(k)).sort();
    const differ = extra ? [...ma.keys()].filter((k) => mb.has(k) && extra(ma.get(k)) !== extra(mb.get(k))).sort() : [];
    out.push(title + ": " + ma.size + " in " + ra + ", " + mb.size + " in " + rb + ", " + (ma.size - onlyA.length - differ.length) + " the same");
    const show = (label, ks, fmt) => { if (!ks.length) return; out.push("  " + label + " (" + ks.length + "): " + ks.slice(0, 80).map(fmt).join(", ") + (ks.length > 80 ? " … " + (ks.length - 80) + " more" : "")); };
    show("only in " + ra, onlyA, (k) => k + (extra ? " (" + extra(ma.get(k)) + ")" : ""));
    show("only in " + rb, onlyB, (k) => k + (extra ? " (" + extra(mb.get(k)) + ")" : ""));
    show("access differs", differ, (k) => k + " " + extra(ma.get(k)) + " / " + extra(mb.get(k)));
  };
  const [pa, pb] = await both("/ProjectionGrants");
  diff("projections", pa, pb, (r) => r.Projection, (r) => r.AccessLevel || "?");
  const [sa, sb] = await both("/SystemPrivilegeGrants");
  diff("system privileges", sa, sb, (r) => r.PrivilegeId);
  const [ga, gb] = await both("/GrantedPermissionSets");
  diff("included permission sets", ga, gb, (r) => r.GrantedRole || r.Role);
  return cap(out.join("\n"));
}

// ------------------------------------------------------------------ writes: grant and revoke
// Each kind: how a grant is staged and sent, and how one is revoked.
const KINDS = {
  projections: { label: "projection", stage: "AddProjectionsVirtuals", entity: "AddProjectionsVirtual", grant: "GrantProjections",
    stageBody: (R) => ({ Role: R }), grantBody: (R, items) => ({ Projections: items.map((x) => "PROJECTION_NAME=" + x.id + "^").join(";"), Role: R }),
    revoke: (R, x) => ({ path: "RevokeProjection", body: { Role: R, Projection: x.id } }) },
  system_privileges: { label: "system privilege", stage: "AddSystemPrivilegesVirtuals", entity: "AddSystemPrivilegesVirtual", grant: "GrantSystemPrivileges",
    stageBody: (R) => ({ Role: R }), grantBody: (R, items) => ({ SysPrivileges: items.map((x) => "PRIVILEGE_ID=" + x.id + "^").join(";"), Role: R }),
    revoke: (R, x) => ({ path: "RevokeSystemPrivilege", body: { PrivilegeId: x.id, Role: R } }) },
  permission_sets: { label: "permission set", stage: "AddPermissionSetVirtuals", entity: "AddPermissionSetVirtual", grant: "GrantPermissionSets",
    stageBody: (R) => ({ PermissionSetName: R }), grantBody: (R, items) => ({ Role: R, RolesToGrant: items.map((x) => "ROLE=" + x.id + "^").join(";") }),
    revoke: (R, x) => ({ path: "RevokePermissionSet", body: { Role: R, RoleToRevoke: x.id } }) },
  users: { label: "user", stage: "AddUsersVirtuals", entity: "AddUsersVirtual", grant: "GrantUsers",
    stageBody: (R) => ({ Role: R }), grantBody: (R, items) => ({ Role: R, Grantees: items.map((x) => "IDENTITY=" + x.id + "^").join(";") }),
    revoke: (R, x) => ({ path: "RevokeUser", body: { Role: R, Grantee: x.id } }) },
  groups: { label: "user group", stage: "AddGroupsVirtuals", entity: "AddGroupsVirtual", grant: "GrantGroups",
    stageBody: (R) => ({ Role: R }), grantBody: (R, items) => ({ Role: R, Grantees: items.map((x) => "USER_GROUP_ID=" + x.id + "^").join(";") }),
    revoke: (R, x) => ({ path: "RevokeGroup", body: { Role: R, Grantee: x.id } }) },
};
const MANAGED_KINDS = ["projections", "system_privileges", "permission_sets"];

// Read what the set holds of one kind now: { list: [{id, name, access}], error }.
async function directOf(s, R, kind) {
  const base = setPath(R);
  const p = { projections: "/ProjectionGrants", system_privileges: "/SystemPrivilegeGrants", permission_sets: "/GrantedPermissionSets", users: "/UserGrants", groups: "/AllGrantedGroups" }[kind];
  const r = await readAll(s, base + p, MAX_ROWS);
  if (r.error) return { error: r.error };
  const map = {
    projections: (x) => ({ id: x.Projection, name: x.Projection, access: x.AccessLevel || "" }),
    system_privileges: (x) => ({ id: x.PrivilegeId, name: x.PrivilegeId }),
    permission_sets: (x) => ({ id: x.GrantedRole || x.Role, name: x.GrantedRole || x.Role }),
    users: (x) => ({ id: x.Identity, name: x.Identity }),
    groups: (x) => ({ id: x.UserGroupId, name: x.Name || x.UserGroupId }),
  }[kind];
  return { list: r.rows.map(map) };
}

// What IFS offers to grant this set, narrowed to the name: the exact match, or null.
async function offered(s, R, kind, name) {
  const fn = (n, sel, attrs, order) => PS + n + "(Role='" + key(R) + "')?$select=" + sel + "&" + filter(attrs.map((x) => has(x, name)).join(" or ")) + "&$orderby=" + order + "&$top=200";
  const p = {
    projections: fn("NotGrantedProjections", "ProjectionName,Description", ["ProjectionName"], "ProjectionName"),
    system_privileges: PS + "NotGrantedSystemPrivileges(Role='" + key(R) + "')?$select=PrivilegeId,Description",
    permission_sets: fn("NotGrantedPermissionSets", "Role,Description", ["Role"], "Role"),
    users: fn("NotGrantedUsers", "Identity,Description,Active", ["Identity"], "Identity"),
    groups: fn("NotGrantedGroups", "UserGroupId,Name", ["Name", "UserGroupId"], "Name"),
  }[kind];
  const r = await readAll(s, p, MAX_ROWS);
  if (r.error) return { error: r.error };
  const t = lc(name);
  const pick = {
    projections: (x) => lc(x.ProjectionName) === t && { id: x.ProjectionName, name: x.ProjectionName },
    system_privileges: (x) => lc(x.PrivilegeId) === t && { id: x.PrivilegeId, name: x.PrivilegeId + (x.Description ? " (" + x.Description + ")" : "") },
    permission_sets: (x) => lc(x.Role) === t && { id: x.Role, name: x.Role },
    users: (x) => lc(x.Identity) === t && { id: x.Identity, name: x.Identity, inactive: x.Active === false },
    groups: (x) => (lc(x.Name) === t || lc(x.UserGroupId) === t) && { id: x.UserGroupId, name: x.Name },
  }[kind];
  for (const x of r.rows) { const hit = pick(x); if (hit) return { hit, all: r.rows }; }
  return { hit: null, all: r.rows };
}

// Why a name is neither held nor offered.
async function whyNot(s, R, kind, name) {
  if (kind === "projections") { const p = await projectionName(s, name); return p.missing || (p.error ? "it could not be checked - " + p.error : "IFS does not offer it for " + R); }
  if (kind === "permission_sets") { const p = await roleHeader(s, name); return p.missing || (p.error ? "it could not be checked - " + p.error : "IFS does not offer it for " + R + ": it is " + R + " itself, a Limited Task User set, or would include " + R + " in itself"); }
  if (kind === "users") { const p = await userHeader(s, name); return p.missing || (p.error ? "it could not be checked - " + p.error : "IFS does not offer it for " + R); }
  if (kind === "groups") { const p = await groupHeader(s, name); return p.missing || (p.error ? "it could not be checked - " + p.error : "IFS does not offer it for " + R); }
  return "No system privilege " + name + ".";
}

// Where an inherited grant comes from, for a revoke that cannot be made here.
async function inheritedFrom(s, R, kind, name) {
  const nav = { projections: ["/AllGrantedProjections", "Projection"], system_privileges: ["/AllGrantedSystemPrivileges", "PrivilegeId"], users: ["/AllGrantedUsers", "Identity"] }[kind];
  if (!nav) return [];
  const r = await readAll(s, setPath(R) + nav[0], MAX_ROWS);
  return r.error ? [] : uniq(r.rows.filter((x) => lc(x[nav[1]]) === lc(name) && !own(x)).map((x) => x.Role));
}

async function changeGrants(s, a) {
  const h = await roleHeader(s, a.permission_set);
  if (h.error || h.missing) return head(s) + "\n" + (h.error || h.missing);
  const R = h.row.Role;
  const g = a.grant || {}, rv = a.revoke || {};
  for (const k of Object.keys(g).concat(Object.keys(rv))) if (!KINDS[k]) return "grant and revoke take " + Object.keys(KINDS).join(", ") + " (lists of names).";
  if (a.read_only != null && typeof a.read_only !== "boolean") return "read_only is true (read-only access) or false (full access).";
  const gate = await preflight(s, "ifs_env_permissions");
  if (gate) return gate;
  const notes = [], plan = { revoke: {}, grant: {}, access: [] };
  const managed = isManaged(h.row.FndRoleDeliveryType);

  for (const kind of Object.keys(KINDS)) {
    const toGrant = uniq(list(g[kind])), toRevoke = uniq(list(rv[kind]));
    if (!toGrant.length && !toRevoke.length) continue;
    const K = KINDS[kind];
    if (managed && MANAGED_KINDS.indexOf(kind) >= 0) { notes.push(R + " is IFS-managed: IFS refuses changes to its " + K.label + "s (" + toGrant.concat(toRevoke).join(", ") + " left alone). Duplicate it in IFS and change the copy."); continue; }
    const cur = await directOf(s, R, kind);
    if (cur.error) return head(s) + "\nCannot read " + R + "'s " + K.label + "s, so nothing was planned: " + cur.error;
    const held = (n) => cur.list.find((x) => lc(x.id) === lc(n) || lc(x.name) === lc(n));
    for (const n of toRevoke) {
      const x = held(n);
      if (x) { (plan.revoke[kind] = plan.revoke[kind] || []).push(x); continue; }
      const from = await inheritedFrom(s, R, kind, n);
      notes.push(from.length ? K.label + " " + n + " is not " + R + "'s own grant: it comes from " + from.join(", ") + " (a set " + R + " includes). Revoke it there, or take that set out of " + R + "." : K.label + " " + n + " is not granted to " + R + " - nothing to revoke.");
    }
    for (const n of toGrant) {
      const x = held(n);
      if (x) {
        if (kind === "projections" && a.read_only != null && x.access !== (a.read_only ? "ReadOnly" : "Full")) plan.access.push({ id: x.id, from: x.access, to: a.read_only ? "ReadOnly" : "Full" });
        else notes.push(K.label + " " + x.name + " is already granted to " + R + (x.access ? " (" + x.access + ")" : "") + ".");
        continue;
      }
      const o = await offered(s, R, kind, n);
      if (o.error) return head(s) + "\nCannot read what IFS offers to grant " + R + ", so nothing was planned: " + o.error;
      if (!o.hit) { notes.push(K.label + " " + n + ": " + (await whyNot(s, R, kind, n)) + (kind === "system_privileges" && o.all.length ? " Grantable to " + R + ": " + o.all.map((x) => x.PrivilegeId).join(", ") + "." : "")); continue; }
      if (o.hit.inactive) notes.push("user " + o.hit.id + " is inactive: the grant is made, but they cannot sign in until the account is activated.");
      (plan.grant[kind] = plan.grant[kind] || []).push(o.hit);
      if (kind === "projections" && a.read_only === true) plan.access.push({ id: o.hit.id, from: "Full", to: "ReadOnly", fresh: true });
    }
  }
  const count = Object.values(plan.revoke).concat(Object.values(plan.grant)).reduce((n, x) => n + x.length, 0) + plan.access.length;
  if (!count) return [head(s) + " Nothing to change on " + R + ":"].concat(notes.map((n) => "  " + n)).join("\n");

  const run = new Run(s, a.apply);
  run.note("Permission set " + R + (h.row.Description ? " - " + h.row.Description : "") + " (read just now):");
  for (const n of notes) run.note(n);
  const done = [];
  try {
    for (const kind of Object.keys(plan.revoke)) {
      for (const x of plan.revoke[kind]) {
        const rq = KINDS[kind].revoke(R, x);
        await run.step("revoke " + KINDS[kind].label + " " + x.name + " from " + R, { method: "POST", path: PS + rq.path, body: rq.body });
        done.push(["revoke", kind, x]);
      }
    }
    for (const kind of Object.keys(plan.grant)) {
      const K = KINDS[kind], items = plan.grant[kind];
      const names = items.map((x) => x.name).join(", ");
      const st = await run.step("stage the grant (" + K.stage + ", as IFS's assistant does)", { method: "POST", path: PS + K.stage, body: K.stageBody(R) });
      const k = objkeyOf(run, st);
      try {
        await run.step("grant " + R + " " + (items.length > 1 ? items.length + " " + K.label + "s: " : K.label + " ") + names, { method: "POST", path: PS + K.grant, body: K.grantBody(R, items) });
        for (const x of items) done.push(["grant", kind, x]);
      } finally {
        try { await run.step("clean up the staging row", { method: "POST", path: PS + K.stage + "(Objkey='" + key(k) + "')/IfsApp.PermissionSetHandling." + K.entity + "_CleanupVirtualEntity", body: {} }, null, true); }
        catch (e) { run.note("the staging row's cleanup got no answer (harmless: IFS clears staging rows itself)"); }
      }
    }
    for (const x of plan.access) {
      const gp = PS + "ProjectionGrants(Projection='" + key(x.id) + "',Role='" + key(R) + "')";
      let etag = "<the grant's ETag, read first>";
      if (run.apply) {
        const cur = await call(s, { method: "GET", path: gp });
        if (!cur.ok) { run.note("cannot read the grant of " + x.id + " to change its access: " + errText(cur)); throw stopped(); }
        etag = cur.body && cur.body["@odata.etag"];
      }
      await run.step((x.to === "ReadOnly" ? "make " + x.id + " read-only" : "give " + x.id + " full access") + " (" + (x.fresh ? "IFS grants a projection with full access" : "it is " + x.from) + "; If-Match " + one(etag, 40) + ")", { method: "POST", path: gp + "/IfsApp.PermissionSetHandling.ProjectionGrant_" + (x.to === "ReadOnly" ? "GrantReadOnly" : "GrantFull"), body: {}, headers: etag && run.apply ? { "If-Match": etag } : undefined });
      done.push(["access", "projections", x]);
    }
  } catch (e) {
    if (!e.stopped) throw e;
    run.note("Stopped at the first failure; the steps before it were made.");
    if (plan.access.some((x) => x.fresh) && done.some((d) => d[0] === "grant" && d[1] === "projections") && !done.some((d) => d[0] === "access")) run.note("The projections granted above have FULL access: making them read-only did not happen. Set it in IFS, or revoke them.");
    return run.text("Changing " + R) + "\n" + (await verify(s, R, plan));
  }
  const tail = ["", "IFS still makes its own checks (licence, a set including itself, IFS-managed and Limited Task User sets) and says so if it refuses one."];
  if (Object.values(plan.grant).some((x) => x.length > 1)) tail.push("Several of one kind go in one call, as IFS's selection string allows (the .plsvc splits it on ;).");
  if (plan.access.length) tail.push("Not yet proven live: changing a grant's access (ProjectionGrant's GrantReadOnly / GrantFull actions) - check it in IFS the first time.");
  if (!run.apply) return run.text("", tail);
  return cap(run.text("Changed " + R, tail.concat("", await verify(s, R, plan))));
}

// Read the set again and say whether each change is there.
async function verify(s, R, plan) {
  const out = ["Read back from " + R + ":"];
  for (const kind of Object.keys(KINDS)) {
    const rv = plan.revoke[kind] || [], gr = plan.grant[kind] || [], ac = kind === "projections" ? plan.access : [];
    if (!rv.length && !gr.length && !ac.length) continue;
    const cur = await directOf(s, R, kind);
    if (cur.error) { out.push("  " + KINDS[kind].label + "s could not be read: " + cur.error); continue; }
    const find = (x) => cur.list.find((y) => lc(y.id) === lc(x.id));
    for (const x of rv) out.push("  " + KINDS[kind].label + " " + x.name + ": " + (find(x) ? "STILL granted" : "revoked"));
    for (const x of gr) { const y = find(x); out.push("  " + KINDS[kind].label + " " + x.name + ": " + (y ? "granted" + (y.access ? " (" + y.access + ")" : "") : "NOT granted")); }
    for (const x of ac.filter((x) => !x.fresh)) { const y = find(x); out.push("  projection " + x.id + ": " + (y ? y.access || "?" : "not granted")); }
  }
  return out.join("\n");
}

// ------------------------------------------------------------------ the tool
async function permissions(hub, a) {
  const s = hub.session(a.env);
  if (a.grant || a.revoke) {
    if (!a.permission_set) return "grant and revoke change a permission set: give permission_set.";
    return changeGrants(s, a);
  }
  if (a.read_only != null) return "read_only goes with grant: { projections: [...] }.";
  if (a.compare_with) return a.permission_set ? compareSets(s, a) : "compare_with compares two permission sets: give permission_set too.";
  if (a.projection) return a.user || a.permission_set ? projectionAccess(s, a) : a.action ? "action needs user or permission_set: whose access to check." : projectionView(s, a);
  if (a.action) return "action needs projection (and user or permission_set).";
  if (a.permission_set) return roleView(s, a);
  if (a.user) return userView(s, a);
  if (a.group) return groupView(s, a);
  if (a.search) return searchView(s, a);
  return "Give projection (who can use it), permission_set, user, group, or search.";
}

module.exports = { permissions, projectionView, projectionAccess, readAll, continuation };
