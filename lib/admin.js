"use strict";
// The "admin" group's reads: application configuration packages (ACPs) and
// workflows, as IFS's own pages read them (AppConfigPackageHandling,
// WorkFlowBpmnHandling). Permissions and page configurations are in
// permissions.js and pageconfig.js.

const { call, q, filter } = require("./client");
const { rowsOf, fields, table, cap, get, head } = require("./tools").helpers;

// ------------------------------------------------------------------ application configuration packages
async function acp(hub, a) {
  const s = hub.session(a.env);
  const ITEM_SEL = "PackageId,ConfigurationItemId,ItemTypeDb,ItemName";
  if (a.item) {
    const t = q(String(a.item).toLowerCase());
    const items = rowsOf(await get(s, "AppConfigPackageHandling.svc/AppConfigPackageItemSet?$select=" + ITEM_SEL + "&" +
      filter("contains(tolower(ConfigurationItemId)," + t + ") or contains(tolower(ItemName)," + t + ")") + "&$top=200"));
    if (!items.length) return head(s) + "\nNo ACP item matches " + a.item + " - it is in no package.";
    return cap([head(s) + " ACP items matching " + a.item + ":"].concat(table(items, ["PackageId", "ItemTypeDb", "ConfigurationItemId", "ItemName"])).join("\n"));
  }
  if (a.package) {
    const pk = rowsOf(await get(s, "AppConfigPackageHandling.svc/AppConfigPackageSet?" + filter("PackageId eq " + q(a.package)) + "&$top=2"));
    if (!pk.length) return head(s) + "\nNo ACP " + a.package + ".";
    const items = rowsOf(await get(s, "AppConfigPackageHandling.svc/AppConfigPackageItemSet?$select=" + ITEM_SEL + "&" + filter("PackageId eq " + q(a.package)) + "&$top=2000"));
    const out = [head(s) + " ACP " + a.package + ":", ...fields(pk[0], ["Objid", "Objversion", "Objkey"]), items.length + " items:"];
    const types = [...new Set(items.map((i) => i.ItemTypeDb))].sort();
    for (const t of types) out.push("  " + t + ": " + items.filter((i) => i.ItemTypeDb === t).map((i) => i.ConfigurationItemId + (i.ItemName && i.ItemName !== i.ConfigurationItemId ? " (" + i.ItemName + ")" : "")).join(", "));
    return cap(out.join("\n"));
  }
  const pk = rowsOf(await get(s, "AppConfigPackageHandling.svc/AppConfigPackageSet?$top=300"));
  const pref = ["PackageId", "Name", "Description", "Objstate", "State", "Author", "CreatedDate", "ModifiedDate"];
  const cols = pref.filter((c) => pk.some((x) => x[c] != null && x[c] !== ""));
  return cap([head(s) + " " + pk.length + " ACPs (pass package for its items, item to find which ACP holds something):"].concat(table(pk, cols.length ? cols : ["PackageId"])).join("\n"));
}

// ------------------------------------------------------------------ workflows (read only)
async function workflows(hub, a) {
  const s = hub.session(a.env);
  const P = "WorkFlowBpmnHandling.svc/";
  if (a.workflow) {
    const k = a.workflow;
    const vers = rowsOf(await get(s, P + "BpmnWorkflowDataSet?$select=ProcessKey,Version,DeployName,DeployStatus,LockedStatus,LockedUser,DeployTime,DeployId,IsTemplate&" + filter("ProcessKey eq " + q(k)) + "&$top=100"));
    const callers = rowsOf(await call(s, { method: "GET", path: P + "EventActionDataSet?" + filter("BpaKey eq " + q(k)) + "&$top=200" }).then((r) => (r.ok ? r : { body: {} })));
    if (!vers.length) return head(s) + "\nNo workflow " + k + ".";
    const out = [head(s) + " Workflow " + k + " - " + vers.length + " versions:"].concat(table(vers, ["Version", "DeployName", "DeployStatus", "LockedStatus", "LockedUser", "DeployTime"].filter((c) => vers.some((v) => v[c] != null && v[c] !== ""))));
    out.push(callers.length ? "event actions that run it:" : "no event action runs it (a projection action may - Projection Configuration in IFS)");
    for (const c of callers) out.push("  " + c.EventLuName + "." + c.EventId + " action " + c.ActionNumber + " - " + [c.BpaTypeLabel, c.BpaTimingLabel].filter(Boolean).join(", ") + (c.ActionEnable ? "" : " (disabled)") + (c.EventEnable === false ? " (event disabled)" : ""));
    return cap(out.join("\n"));
  }
  let path = P + "WorkflowsDataSet?$top=500";
  if (a.search) path += "&" + filter("contains(tolower(ProcessKey)," + q(String(a.search).toLowerCase()) + ")");
  const wf = rowsOf(await get(s, path));
  const cols = ["ProcessKey", "Version", "DeployName", "Deployment", "DeployTime", "ProjectionEnabled", "EventEnabled"].filter((c) => wf.some((w) => w[c] != null && w[c] !== ""));
  return cap([head(s) + " " + wf.length + " workflows" + (a.search ? " matching " + a.search : "") + " (pass workflow for its versions and the events that run it):"].concat(table(wf, cols)).join("\n"));
}

module.exports = { acp, workflows };
