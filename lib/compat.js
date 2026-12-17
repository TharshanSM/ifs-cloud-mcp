"use strict";
// Will the tools work on this environment's release? Everything each tool
// calls, checked against the environment itself: each projection's own
// $metadata (IFS answers it as OData CSDL JSON), the data dictionary views its
// SQL reads, and Lobby Designer's list call. Used by ifs_env_check, and before
// every write so that a write never starts what it cannot finish.
//
// A need is one string:
//   Projection.svc/EntitySet{Prop,Prop}           an entity set, with properties
//   Projection.svc/EntitySet/NavProp{Prop}        a navigation property, with the target's properties
//   Projection.svc/EntitySet/BoundAction          an action bound to the set's type
//   Projection.svc/ActionOrFunction(Param,Param)  an action or function import, with parameters
//   Projection.svc/Function(Param){Prop,Prop}     a function, and what is $selected from its rows (not checked: a
//                                                 function's row type is not read from the description)
//   sql:view(column,column)                       a view and columns, read through the scratch Quick Report
//   sql:query                                     the scratch Quick Report runs a query at all
//   lobby:path                                    a Lobby Designer GET answers
// test/run.js fails when a tool makes a call that no need of its own covers.

const NEED_RE = /^([A-Za-z0-9_]+)\.svc\/([A-Za-z0-9_]+)(?:\/([A-Za-z0-9_]+))?(?:\{([^}]*)\}|\(([^)]*)\)(?:\{([^}]*)\})?)?$/;

function parseNeed(n) {
  if (n.startsWith("sql:")) {
    const m = /^sql:([a-z_]+)(?:\(([^)]*)\))?$/.exec(n);
    return { kind: "sql", view: m[1], columns: m[2] ? m[2].split(",") : [] };
  }
  if (n.startsWith("lobby:")) return { kind: "lobby", path: n.slice(6) };
  const m = NEED_RE.exec(n);
  if (!m) throw new Error("not a need: " + n);
  const props = m[4] || m[6];
  return { kind: "projection", projection: m[1], name: m[2], member: m[3] || null, props: props ? props.split(",") : [], params: m[5] ? m[5].split(",") : [] };
}

// Saving a Quick Report: the scratch report, and ifs_env_quick_report.
const QR_SAVE = [
  "QuickReportHandling.svc/QuickReportSet{QuickReportId,Description,QrType,SqlExpression,DataTypesAttr}",
  "QuickReportHandling.svc/QuickReportVirtualSet{Description,QrType,Comments,SqlExpression}",
  "QuickReportHandling.svc/SaveNewAction(Objkey)",
  "QuickReportHandling.svc/QuickReportVirtualSet/QuickReportVirtual_CleanupVirtualEntity",
];
// The scratch Quick Report: every query, and every SQL test run, goes through it.
const QR_SCRATCH = QR_SAVE.concat(["sql:query"]);
const EVENTS_READ = [
  "CustomEventHandling.svc/FndEvents{EventLuName,EventId,EventDescription,EventEnable,EventTableName,NewRow,ModifyRow,RemoveRow}",
  "CustomEventHandling.svc/FndEvents/DictionarySysColumnsArray{ColumnName,OldValue,NewValue,DataType}",
  "EventActionHandling.svc/FndEventActions{EventLuName,EventId,ActionNumber,FndEventActionType,ActionEnable,Description,SqlStatement}",
];
const CUSTOM_FIELDS_READ = [
  "EntityConfigHandling.svc/CustomLusSet{Lu,LuType}",
  "EntityConfigHandling.svc/CustomFieldAttributesSet{Lu,LuType,AttributeName}",
];

// Permissions: who can use a projection, and a permission set's grants (also
// what ifs_env_page_config says about who can use a page).
const PERM_READ = [
  "PermissionSetHandling.svc/Projections{ProjectionName,Description,Component,Categories}",
  "PermissionSetHandling.svc/Projections/PermissionSetsGrantingProjection",
  "PermissionSetHandling.svc/Projections/GrantedUsers",
  "PermissionSetHandling.svc/Projections/GrantedUserGroupUsers",
  "PermissionSetHandling.svc/Projections/Pages",
  "PermissionSetHandling.svc/PermissionSets{Role,Description,FndRoleDeliveryType,FndRoleType,SecurityRoleType,NumGrantedProjections,NumGrantedSystemPrivileges}",
  "PermissionSetHandling.svc/PermissionSets/AllGrantedProjections",
  "PermissionSetHandling.svc/ProjectionGrants{Projection,Role}",
  "PermissionSetHandling.svc/ProjectionGrants/ProjectionActionGrants",
  "PermissionSetHandling.svc/ProjectionGrants/EntityActionGrants",
  "UserHandling.svc/Users{Identity,Description,Active}",
];
// Finding sets, users and groups by name.
const PERM_FIND = ["UserGroupHandling.svc/UserGroups{UserGroupId,Name,Status}"];

const NEEDS = {
  ifs_env_sql: QR_SCRATCH,
  ifs_env_export_csv: QR_SCRATCH,
  ifs_env_describe: QR_SCRATCH.concat([
    "sql:dictionary_sys_lu_active(lu_name,module,lu_prompt,direct_base_table,base_view,base_table,base_package)",
    "sql:dictionary_sys_view(lu_name,view_name,type_of_view,view_prompt,view_index)",
    "sql:dictionary_sys_view_column(view_name,column_name,column_datatype,column_prompt,type_flag,required_flag,insert_flag,update_flag,lov_flag,table_column_name,column_reference,enumeration,column_index)",
    "sql:dictionary_sys_tab_columns(table_name,column_name,data_type,data_length,data_precision,data_scale,nullable,column_id)",
  ]),
  ifs_env_navigator: ["ClientNavigator.svc/NavigatorEntries{Id,ParentId,Label,PageType,Projection,Client,Page,EntryGranted,HomeForEntity,Hidden,ScopeId}"],
  ifs_env_events: EVENTS_READ,
  ifs_env_custom_fields: CUSTOM_FIELDS_READ,
  ifs_env_create_event: EVENTS_READ.concat([
    "NewCustomEventAssistantHandling.svc/FndEvents{EventLuName,EventId,EventDescription,EventEnable,EventTableName,NewRow,ModifyRow,RemoveRow}",
    "NewCustomEventAssistantHandling.svc/SaveNewCustomEvent(Objkey)",
    "CustomEventHandling.svc/UpdateDetailsOnFndEventParameter(EventLuName,EventId,ColumnName,OldValue,NewValue,DataType)",
    "NewEventActionHandling.svc/NewEventActionVirtualSet{EventLuName,EventId,FndEventActionType,Description,SqlStatement,ActionEnable}",
    "NewEventActionHandling.svc/GetId(EventLuName,EventId,Objkey)",
    "NewEventActionHandling.svc/CreateNewEventAction(EventLuName,EventId,Objkey)",
  ]),
  ifs_env_set_action: [EVENTS_READ[2]],
  ifs_env_create_custom_field: CUSTOM_FIELDS_READ.concat([
    "EntityConfigHandling.svc/CustomAttributesVirtuals{Lu,LuType,AttributeName,Prompt,CustomAttributeType,DataType,DefaultValueType,AlternateKey,Insertable,Updatable,Queryable,Lov,Indexed,EnabledOnReports,Private,Used,Published,Multiline,ClickableHyperlink,Swap,DataLength,TextFormat}",
    "EntityConfigHandling.svc/CustomAttributesVirtuals/CustomAttributesVirtual_CreateCustomAttributes",
    "EntityConfigHandling.svc/ApproveAttribute(Lu,LuType,AttributeName)",
    "EntityConfigHandling.svc/Approve(Lu,LuType)",
    "EntityConfigHandling.svc/Publish(Lu,LuType)",
  ]),
  // the packages that hold an event and its actions: read through the scratch report
  ifs_env_remove_event: QR_SCRATCH.concat(EVENTS_READ, [
    "sql:fnd_event(objkey,event_lu_name,event_id)",
    "sql:fnd_event_action(objkey,event_lu_name,event_id,action_number)",
    "sql:app_config_package_item(configuration_item_id,package_id)",
    "sql:app_config_package(package_id,name)",
    "CustomEventHandling.svc/RemovePackage(EventLuName,EventId)",
    "EventActionHandling.svc/RemovePackage(EventLuName,EventId,ActionNumber)",
  ]),
  ifs_env_remove_custom_field: CUSTOM_FIELDS_READ.concat([
    "EntityConfigHandling.svc/CustomFieldAttributesSet{Lu,LuType,AttributeName,Prompt,Used,Published,ApplicationPackage}",
    "EntityConfigHandling.svc/CustomLusSet/CustomFieldAttributesArray{Lu,LuType,AttributeName}",
    "EntityConfigHandling.svc/DisapproveAttribute(Lu,LuType,AttributeName)",
    "EntityConfigHandling.svc/Publish(Lu,LuType)",
    "EntityConfigHandling.svc/RemovePackage(Lu,LuType,AttributeName)",
    "EntityConfigHandling.svc/CleanUpData(Lu,LuType,CanCleanupAll)",
  ]),
  ifs_env_publish_custom_fields: CUSTOM_FIELDS_READ.concat([
    "EntityConfigHandling.svc/CustomLusSet{Lu,LuType,UsedDb,SynchronizedDb}",
    "EntityConfigHandling.svc/CustomFieldAttributesSet{Lu,LuType,AttributeName,Prompt,Used,Published}",
    "EntityConfigHandling.svc/Approve(Lu,LuType)",
    "EntityConfigHandling.svc/Publish(Lu,LuType)",
  ]),
  // runs a new report itself (QuickReports.svc), not through the scratch one
  ifs_env_quick_report: QR_SAVE.concat([
    "QuickReportHandling.svc/QuickReportSet{QuickReportId,Description,QrType,SqlExpression,Comments,CategoryId}",
    "QuickReportHandling.svc/QuickReportVirtualSet{Description,QrType,Comments,SqlExpression,CategoryId}",
    "QuickReportHandling.svc/ReportCategorySet{CategoryId,Description}",
    "QuickReportHandling.svc/PublishAction(QuickReportId)",
  ]),
  ifs_env_lobby: QR_SCRATCH.concat([
    "lobby:overview/Web",
    "sql:composite_page(id,value)",
  ]),
  // admin
  ifs_env_acp: [
    "AppConfigPackageHandling.svc/AppConfigPackageSet{PackageId}",
    "AppConfigPackageHandling.svc/AppConfigPackageItemSet{PackageId,ConfigurationItemId,ItemTypeDb,ItemName}",
  ],
  ifs_env_workflows: [
    "WorkFlowBpmnHandling.svc/WorkflowsDataSet{ProcessKey}",
    "WorkFlowBpmnHandling.svc/BpmnWorkflowDataSet{ProcessKey,Version,DeployName,DeployStatus,LockedStatus,LockedUser,DeployTime,DeployId,IsTemplate}",
    "WorkFlowBpmnHandling.svc/EventActionDataSet{EventLuName,EventId,ActionNumber,BpaKey}",
  ],
  ifs_env_permissions: PERM_READ.concat(PERM_FIND, [
    "PermissionSetHandling.svc/PermissionSets/AllAvailablePages",
    "PermissionSetHandling.svc/PermissionSets/AllGrantedGroups",
    "PermissionSetHandling.svc/PermissionSets/AllGrantedLobbyPages",
    "PermissionSetHandling.svc/PermissionSets/AllGrantedSystemPrivileges",
    "PermissionSetHandling.svc/PermissionSets/AllGrantedUsers",
    "PermissionSetHandling.svc/PermissionSets/GrantedPermissionSets",
    "PermissionSetHandling.svc/PermissionSets/Grantees{Role,Description}",
    "PermissionSetHandling.svc/PermissionSets/ProjectionGrants",
    "PermissionSetHandling.svc/PermissionSets/SystemPrivilegeGrants",
    "PermissionSetHandling.svc/PermissionSets/UserGrants",
    "PermissionSetHandling.svc/ProjectionGrants/ProjectionGrant_GrantFull",
    "PermissionSetHandling.svc/ProjectionGrants/ProjectionGrant_GrantReadOnly",
    "UserGroupHandling.svc/UserGroups/GroupPermissionArray",
    "UserGroupHandling.svc/UserGroups/UsersArray",
    "UserHandling.svc/Users/AllGrants",
    "UserHandling.svc/Users/AllUserGroups",
    "UserHandling.svc/Users/UserGroupPermGrants",
    // a grant: the assistant's virtual staged, the Grant… action, the virtual cleaned up
    "PermissionSetHandling.svc/AddProjectionsVirtuals{Role}",
    "PermissionSetHandling.svc/AddProjectionsVirtuals/AddProjectionsVirtual_CleanupVirtualEntity",
    "PermissionSetHandling.svc/GrantProjections(Projections,Role)",
    "PermissionSetHandling.svc/AddSystemPrivilegesVirtuals{Role}",
    "PermissionSetHandling.svc/AddSystemPrivilegesVirtuals/AddSystemPrivilegesVirtual_CleanupVirtualEntity",
    "PermissionSetHandling.svc/GrantSystemPrivileges(Role,SysPrivileges)",
    "PermissionSetHandling.svc/AddPermissionSetVirtuals{PermissionSetName}",
    "PermissionSetHandling.svc/AddPermissionSetVirtuals/AddPermissionSetVirtual_CleanupVirtualEntity",
    "PermissionSetHandling.svc/GrantPermissionSets(Role,RolesToGrant)",
    "PermissionSetHandling.svc/AddUsersVirtuals{Role}",
    "PermissionSetHandling.svc/AddUsersVirtuals/AddUsersVirtual_CleanupVirtualEntity",
    "PermissionSetHandling.svc/GrantUsers(Grantees,Role)",
    "PermissionSetHandling.svc/AddGroupsVirtuals{Role}",
    "PermissionSetHandling.svc/AddGroupsVirtuals/AddGroupsVirtual_CleanupVirtualEntity",
    "PermissionSetHandling.svc/GrantGroups(Grantees,Role)",
    // what may still be granted (the assistants' lists)
    "PermissionSetHandling.svc/NotGrantedProjections(Role){ProjectionName,Description}",
    "PermissionSetHandling.svc/NotGrantedSystemPrivileges(Role){PrivilegeId,Description}",
    "PermissionSetHandling.svc/NotGrantedPermissionSets(Role){Role,Description}",
    "PermissionSetHandling.svc/NotGrantedUsers(Role){Identity,Description,Active}",
    "PermissionSetHandling.svc/NotGrantedGroups(Role){UserGroupId,Name}",
    // a revoke: one action per grant
    "PermissionSetHandling.svc/RevokeProjection(Projection,Role)",
    "PermissionSetHandling.svc/RevokeSystemPrivilege(PrivilegeId,Role)",
    "PermissionSetHandling.svc/RevokePermissionSet(Role,RoleToRevoke)",
    "PermissionSetHandling.svc/RevokeUser(Grantee,Role)",
    "PermissionSetHandling.svc/RevokeGroup(Grantee,Role)",
  ]),
  ifs_env_page_config: PERM_READ.concat([
    "ConfigurationHandling.svc/QueryConfiguredPagesSet{ModelId,Name,Description,PageType,ProjectionName,ScopeId,Status,BaselineStatus}",
    "ConfigurationHandling.svc/ConfigModelData{ModelId,ScopeId,DataId,LayerNo,Artifact,Status,BaselineStatus,Content,ValidationInfo}",
    "AurenaPageDesigner.svc/GetUsedContexts(ModelId)",
    "AurenaPageDesigner.svc/GetPublishStatus(ModelId,ScopeId)",
    "AurenaPageDesigner.svc/GetOriginalMetadata(ModelId,ExcludeProjection)",
    "AurenaPageDesigner.svc/GetPublishedMetadata(ModelId,ScopeId,ExcludeProjection)",
    "AurenaPageDesigner.svc/GetBaselineMetadata(ModelId,ScopeId,ExcludeProjection)",
  ]),
};

// What a check cannot see, said once in its answer.
const UNCHECKED = {
  ifs_env_lobby: "Lobby Designer's save and remove calls are not described anywhere to check against; the first applied page proves them.",
};

// ---------------------------------------------------------------- CSDL JSON
// { sets: {name: type}, types: {name: {props:Set, navs:{name: type}}}, imports: {name: [params]}, bound: {type: Set(action)} }
function readCsdl(doc) {
  const out = { sets: {}, types: {}, imports: {}, bound: {} };
  const ops = {};   // namespace-qualified action/function name -> overloads
  const short = (t) => String(t || "").replace(/^Collection\((.*)\)$/, "$1").split(".").pop();
  for (const ns of Object.keys(doc || {})) {
    if (ns[0] === "$") continue;
    const schema = doc[ns];
    if (!schema || typeof schema !== "object") continue;
    for (const [name, v] of Object.entries(schema)) {
      if (Array.isArray(v)) { ops[ns + "." + name] = v; ops[name] = v; continue; }
      if (!v || typeof v !== "object") continue;
      if (v.$Kind === "EntityType" || v.$Kind === "ComplexType") {
        const t = { props: new Set(), navs: {} };
        for (const [p, pv] of Object.entries(v)) {
          if (p[0] === "$") continue;
          if (pv && pv.$Kind === "NavigationProperty") t.navs[p] = short(pv.$Type);
          else t.props.add(p);
        }
        out.types[name] = t;
      } else if (v.$Kind === "EntityContainer") {
        for (const [m, mv] of Object.entries(v)) {
          if (m[0] === "$" || !mv) continue;
          if (mv.$Action || mv.$Function) out.imports[m] = { target: mv.$Action || mv.$Function };
          else if (mv.$Type) out.sets[m] = short(mv.$Type);
        }
      }
    }
  }
  for (const [m, imp] of Object.entries(out.imports)) {
    const overloads = ops[imp.target] || ops[short(imp.target)] || [];
    out.imports[m] = [...new Set([].concat(...overloads.map((o) => (o.$Parameter || []).map((p) => p.$Name))))];
  }
  for (const [name, overloads] of Object.entries(ops)) {
    if (name.indexOf(".") >= 0) continue;
    for (const o of overloads) {
      if (!o.$IsBound || !o.$Parameter || !o.$Parameter.length) continue;
      const t = short(o.$Parameter[0].$Type);
      (out.bound[t] = out.bound[t] || new Set()).add(name);
    }
  }
  return out;
}

// What a need lacks in a projection's metadata: [] when it is all there.
function lacking(need, meta) {
  const set = meta.sets[need.name];
  if (need.member === null && !set) {
    if (meta.imports[need.name]) return need.params.filter((p) => meta.imports[need.name].indexOf(p) < 0).map((p) => need.name + " has no parameter " + p);
    return [need.name + " is not there"];
  }
  if (!set) return [need.name + " is not there"];
  const type = meta.types[set];
  if (!type) return [need.name + "'s type " + set + " is not described"];
  if (need.member) {
    if (type.navs[need.member]) {
      const target = meta.types[type.navs[need.member]];
      if (!target) return [need.name + "/" + need.member + "'s type is not described"];
      return need.props.filter((p) => !target.props.has(p)).map((p) => need.name + "/" + need.member + " has no " + p);
    }
    if (meta.bound[set] && meta.bound[set].has(need.member)) return [];
    return [need.name + " has no " + need.member];
  }
  return need.props.filter((p) => !type.props.has(p)).map((p) => need.name + " has no " + p);
}

// ---------------------------------------------------------------- the check
// io: { call(s, req), sqlProbe(s, sql) -> null or an error text }
// Results are kept on the session: an environment's release does not change
// while a session runs (fresh: true reads it all again).
async function checkNeeds(s, needs, io, fresh) {
  const c = s.compat && !fresh ? s.compat : (s.compat = { meta: {}, sql: {}, lobby: {} });
  const problems = [];
  for (const n of needs) {
    const need = parseNeed(n);
    if (need.kind === "projection") {
      if (!(need.projection in c.meta)) {
        const r = await io.call(s, { method: "GET", path: need.projection + ".svc/$metadata" });
        c.meta[need.projection] = r.ok && r.body && typeof r.body === "object" ? readCsdl(r.body)
          : { error: r.status === 403 ? "you are not granted projection " + need.projection
            : r.status === 404 ? "projection " + need.projection + " is not on this environment"
            : "projection " + need.projection + "'s description could not be read (HTTP " + r.status + ")" };
      }
      const meta = c.meta[need.projection];
      if (meta.error) problems.push({ need: n, what: meta.error });
      else for (const w of lacking(need, meta)) problems.push({ need: n, what: need.projection + ": " + w });
    } else if (need.kind === "sql") {
      const key = need.view + "(" + need.columns.join(",") + ")";
      if (!(key in c.sql)) {
        const text = need.view === "query" ? "SELECT 1 AS ok FROM dual" : "SELECT " + need.columns.join(", ") + " FROM " + need.view + " WHERE 1 = 0";
        c.sql[key] = await io.sqlProbe(s, text);
      }
      if (c.sql[key]) problems.push({ need: n, what: need.view === "query" ? "a query cannot run: " + c.sql[key] : "view " + need.view + ": " + c.sql[key] });
    } else {
      if (!(need.path in c.lobby)) {
        const r = await io.call(s, { method: "GET", base: "lobby", path: need.path });
        c.lobby[need.path] = r.ok ? null : "Lobby Designer's " + need.path + " answered HTTP " + r.status;
      }
      if (c.lobby[need.path]) problems.push({ need: n, what: c.lobby[need.path] });
    }
  }
  return problems;
}

// Is the projection that every one of a tool's needs misses simply not granted?
const notGranted = (problems) => problems.length > 0 && problems.every((p) => /^you are not granted /.test(p.what));

module.exports = { NEEDS, UNCHECKED, parseNeed, readCsdl, lacking, checkNeeds, notGranted };
