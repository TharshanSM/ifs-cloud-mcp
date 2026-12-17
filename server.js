#!/usr/bin/env node
"use strict";
// ifs-cloud-mcp: an MCP server (stdio, JSON-RPC 2.0, one message per line) that
// works on live IFS Cloud environments as the signed-in user - custom events,
// custom fields, Quick Reports, lobby pages, IFS's data dictionary, projection
// reads and read-only SQL - and, as more groups of tools, on ACPs, workflows,
// permissions and page configurations ("admin") and on an IFS source checkout
// ("source"), plus any add-ons named in config.json. PROD only where
// config.json allows it, and there only read; every write is a dry run unless
// apply is true. No packages: Node's own modules only.
// Logs go to stderr - stdout carries the protocol and nothing else.

const readline = require("readline");
const { loadConfig } = require("./lib/config");
const live = require("./lib/tools");
const admin = require("./lib/admin");
const permissions = require("./lib/permissions");
const pageconfig = require("./lib/pageconfig");
const { Hub } = require("./lib/client");
const { envFromHost } = require("./lib/hosts");
const { loadAddOns } = require("./lib/addons");
const { Store } = require("./lib/source/store");
const src = require("./lib/source/tools");
const srcClient = require("./lib/source/client-tools");
const srcCheck = require("./lib/source/check");

const VERSION = require("./package.json").version;
const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

let cfg = { environments: {}, tools: ["live"], addOns: [] };
try { cfg = loadConfig(); } catch (e) { process.stderr.write("ifs-cloud-mcp: " + String(e.message || e) + "\n"); }
// Signed-in sessions live here, in memory, for as long as this server runs.
const hub = new Hub(cfg);
const envNames = Object.keys(cfg.environments || {});
// The PROD environments config.json allows, to read.
const prodNames = envNames.filter((n) => { const e = cfg.environments[n] || {}; const h = envFromHost(e.host); return e.allow_prod === true && h && h.id === "prod"; });

// Reads answer at once; writes are a dry run unless apply is true.
const env = { type: "string", description: "Environment name (config.json or IFS_ENVIRONMENTS)" + (envNames.length ? ": " + envNames.join(", ") + (envNames.length === 1 ? " (the default)" : "") : " (none configured yet - ifs_env_setup)") };
const apply = { type: "boolean", description: "false or absent: a dry run - nothing is sent, the answer lists every call. true: run them. Show the user the dry run and get their go-ahead before applying." };
const READ = { readOnlyHint: true, openWorldHint: true };
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };
const WRITE_REMOVES = Object.assign({}, WRITE, { destructiveHint: true });
const LOCAL_FILE = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true };   // reads IFS, writes a file on this PC
const TOOLS = [
  {
    name: "ifs_env_status",
    description: "Which live IFS environments are configured, and whether you are signed in to each (as whom, until when). PROD only where config.json allows it, and then only read.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
    run: (h) => live.status(h),
  },
  {
    name: "ifs_env_setup",
    description: "How to set up a live environment once: the config.json entry and the IAM client to create in IFS (the exact CreateClient call). Use when a sign-in fails or nothing is configured.",
    inputSchema: { type: "object", properties: { env } },
    annotations: READ,
    run: (h, a) => live.setup(h, a),
  },
  {
    name: "ifs_env_login",
    description: "Sign in to a live IFS environment as the user: opens IFS's sign-in in their browser and waits for it. Other ifs_env_* tools sign in by themselves on first use; this is for signing in up front or again (again: true), or for the sign-in address (link_only: true) when the user asks for it or the sign-in opened in the wrong browser.",
    inputSchema: { type: "object", properties: { env, again: { type: "boolean", description: "Sign in again even when signed in (another user, or a refreshed grant)" }, link_only: { type: "boolean", description: "Open no browser: answer at once with the sign-in address (the open sign-in's, if there is one) for the user to open in the browser they use IFS in" } } },
    annotations: READ,
    run: (h, a) => live.login(h, a),
  },
  {
    name: "ifs_env_check",
    description: "Check that this server works with an environment's IFS release: its release, and for each tool whether every projection, field, action, view and column it calls is there and granted to the user (read from the environment's own $metadata and views - nothing is written). Run it first on a new environment, after an IFS update, or when a call fails with an unknown field or a missing resource. Writes run the same check by themselves and refuse to start when something is missing. The answer ends with text to report what is missing.",
    inputSchema: { type: "object", properties: { env, fresh: { type: "boolean", description: "Read everything again (after an IFS update, or a new grant), not what was read earlier in this session" } } },
    annotations: READ,
    run: (h, a) => live.check(h, a),
  },
  {
    name: "ifs_env_get",
    description: "Any read from a live environment's projections, as the signed-in user: a GET of <Projection>.svc/<EntitySet or function>?$filter=…&$select=…. Use for what the other ifs_env_* tools do not cover - a record, a configuration, a background job, an application message. Keep $select and $top tight.",
    inputSchema: { type: "object", properties: {
      env,
      path: { type: "string", description: "Projection-relative path, e.g. CustomerOrderHandling.svc/CustomerOrderSet?$filter=OrderNo eq 'X'&$select=OrderNo,Objstate" },
    }, required: ["path"] },
    annotations: READ,
    run: (h, a) => live.get(h, a),
  },
  {
    name: "ifs_env_sql",
    description: "Run a read-only SELECT or WITH query in a live environment, through a scratch Quick Report of the user's own (created on first use, its SQL replaced on each run) - so it runs with their privileges. Rows come back tab-separated. Look table, view and column names up with ifs_env_describe first - do not guess them.",
    inputSchema: { type: "object", properties: {
      env,
      sql: { type: "string", description: "One SELECT or WITH statement; comments are removed, a trailing ; is fine" },
      max_rows: { type: "number", description: "Rows to return (default 50, at most 1000)" },
      params: { type: "object", description: "Values for &NAME Quick Report parameters, e.g. { \"COMPANY\": \"10\" }", additionalProperties: { type: "string" } },
    }, required: ["sql"] },
    annotations: READ,
    run: (h, a) => live.sql(h, a),
  },
  {
    name: "ifs_env_export_csv",
    description: "Run a read-only SELECT or WITH query like ifs_env_sql, but write its rows to a CSV file on this PC instead of into the conversation - for large results, or rows the user wants in Excel. Only the row count, the column names and the file's path come back. UTF-8 with a BOM, comma-separated; a text cell Excel would read as a formula gets a leading '. Run the query with ifs_env_sql and a small max_rows first. Ask the user where to save the file.",
    inputSchema: { type: "object", properties: {
      env,
      sql: { type: "string", description: "One SELECT or WITH statement" },
      csv_file: { type: "string", description: "Full path of the .csv file to write, e.g. C:\\Users\\you\\Documents\\open_orders.csv; its folder must exist" },
      overwrite: { type: "boolean", description: "Replace the file if it exists (default: refuse)" },
      max_rows: { type: "number", description: "Rows to write (default 10000, at most 100000)" },
      params: { type: "object", description: "Values for &NAME Quick Report parameters", additionalProperties: { type: "string" } },
    }, required: ["sql", "csv_file"] },
    annotations: LOCAL_FILE,
    run: (h, a) => live.exportCsv(h, a),
  },
  {
    name: "ifs_env_describe",
    description: "IFS's own data dictionary in a live environment - use it for every table, view and column name before writing SQL, an event or a Quick Report. With name (an LU such as CustomerOrder, a view such as CUSTOMER_ORDER, or a table such as CUSTOMER_ORDER_TAB): the LU's module, base view, table and package, its other views, and each column of the view with its prompt, IFS flags (K key, P parent key, A attribute; M mandatory, I insertable, U updatable, L list of values), the table column behind it, its reference and enumeration. For a table no LU owns (a _CFT custom-field table), its columns. With search: LUs whose name or prompt contains the text. filter narrows the columns. Read only.",
    inputSchema: { type: "object", properties: {
      env,
      name: { type: "string", description: "An LU (CustomerOrder), a view (CUSTOMER_ORDER_JOIN) or a table (CUSTOMER_ORDER_TAB)" },
      search: { type: "string", description: "Part of an LU's name or prompt, e.g. supplier invoice" },
      filter: { type: "string", description: "Only columns whose name, prompt or table column contains this" },
    } },
    annotations: READ,
    run: (h, a) => live.describe(h, a),
  },
  {
    name: "ifs_env_navigator",
    description: "Find a screen in a live environment's navigator by its menu label - its own menus, the customer's entries included: each matching page, tree, assistant or lobby with its full menu path (Sales > Order > Customer Order), its client and page, the projection behind it, whether the user is granted it, the entity it is the home page of, and a link that opens it. Use it for 'where do I find X in IFS', and to learn which projection a screen uses before reading it with ifs_env_get. Read only.",
    inputSchema: { type: "object", properties: {
      env,
      search: { type: "string", description: "Part of the menu label, e.g. customer order or tax ledger" },
    }, required: ["search"] },
    annotations: READ,
    run: (h, a) => live.navigator(h, a),
  },
  {
    name: "ifs_env_events",
    description: "Custom and application events in a live environment: with event, one event in full - table, what it fires on, its NEW/OLD parameters, every action with its type, condition and Execute Online SQL; with lu, every event on that LU with its actions; with search, events whose id, LU or description contains the text.",
    inputSchema: { type: "object", properties: {
      env,
      event: { type: "string", description: "Event id, e.g. C_ORDER_RELEASED" },
      lu: { type: "string", description: "LU name, e.g. CustomerOrder" },
      search: { type: "string" },
    } },
    annotations: READ,
    run: (h, a) => live.events(h, a),
  },
  {
    name: "ifs_env_custom_fields",
    description: "Custom fields (custom attributes) of an entity in a live environment: the entity configuration's state, and each attribute with prompt, type, length and whether it is used and published; with attribute, all of one attribute's settings.",
    inputSchema: { type: "object", properties: {
      env,
      lu: { type: "string", description: "LU name, e.g. CustomerOrder" },
      attribute: { type: "string", description: "Attribute name without CF$_, e.g. DELIVERY_NOTE" },
    }, required: ["lu"] },
    annotations: READ,
    run: (h, a) => live.customFields(h, a),
  },
  {
    name: "ifs_env_create_event",
    description: "Create a custom event in a live environment (not PROD), with its NEW/OLD parameters and an Execute Online SQL action - or add parameters or an action to an existing event. Dry run unless apply is true. Check the table and its columns with ifs_env_describe first.",
    inputSchema: { type: "object", properties: {
      env,
      lu: { type: "string", description: "The LU the event belongs to, e.g. CustomerOrder" },
      event_id: { type: "string", description: "New event id, letters, digits and _ (32 at most), e.g. C_ORDER_RELEASED" },
      table: { type: "string", description: "Table it fires on, e.g. CUSTOMER_ORDER_TAB (a new event only)" },
      fire_on: { type: "array", items: { type: "string", enum: ["new", "modify", "remove"] }, description: "When it fires (a new event only)" },
      description: { type: "string" },
      parameters: { type: "object", description: "Columns the action reads", properties: {
        new: { type: "array", items: { type: "string" }, description: "Columns as &NEW:<COLUMN>" },
        old: { type: "array", items: { type: "string" }, description: "Columns as &OLD:<COLUMN>" },
      } },
      action: { type: "object", description: "An Execute Online SQL action to add", properties: {
        sql: { type: "string", description: "The PL/SQL block the action runs" },
        enabled: { type: "boolean", description: "Enable it now (true) or leave it disabled (false)" },
        description: { type: "string" },
      }, required: ["sql", "enabled"] },
      apply,
    }, required: ["lu", "event_id"] },
    annotations: WRITE,
    run: (h, a) => live.createEvent(h, a),
  },
  {
    name: "ifs_env_set_action",
    description: "Change one event action in a live environment (not PROD): its Execute Online SQL, its enabled flag or its description. The dry run shows the SQL lines that change. Dry run unless apply is true.",
    inputSchema: { type: "object", properties: {
      env,
      lu: { type: "string" },
      event_id: { type: "string" },
      action_number: { type: "string", description: "From ifs_env_events" },
      sql: { type: "string", description: "The whole new SQL" },
      enabled: { type: "boolean" },
      description: { type: "string" },
      apply,
    }, required: ["lu", "event_id", "action_number"] },
    annotations: WRITE,
    run: (h, a) => live.setAction(h, a),
  },
  {
    name: "ifs_env_remove_event",
    description: "Delete a custom event with its actions, or one action, in a live environment (not PROD), as IFS's own pages do: each action first, then the event. An event or action a configuration package (ACP) holds is refused, naming the package, unless from_package: true - it is then taken out of the package first, and the package no longer delivers it. Dry run unless apply is true.",
    inputSchema: { type: "object", properties: {
      env,
      lu: { type: "string", description: "The LU the event belongs to, e.g. CustomerOrder" },
      event_id: { type: "string" },
      action_number: { type: "string", description: "Delete only this action (from ifs_env_events); the event stays" },
      from_package: { type: "boolean", description: "Take what a configuration package holds out of it first" },
      apply,
    }, required: ["lu", "event_id"] },
    annotations: WRITE_REMOVES,
    run: (h, a) => live.removeEvent(h, a),
  },
  {
    name: "ifs_env_create_custom_field",
    description: "Create a persistent custom field (text, number or date) on an entity in a live environment (not PROD), approve it, and publish it if asked - publishing regenerates the entity's custom-field table and view. Dry run unless apply is true. Enumeration, reference and read-only fields are made in IFS.",
    inputSchema: { type: "object", properties: {
      env,
      lu: { type: "string", description: "LU name, e.g. CustomerOrder" },
      attribute: { type: "string", description: "Name without CF$_, letters, digits and _ (26 at most)" },
      prompt: { type: "string", description: "The label users see" },
      data_type: { type: "string", enum: ["STRING", "NUMBER", "DATE"], description: "Default STRING" },
      length: { type: "number", description: "STRING length, 1-4000 (default 100)" },
      format: { type: "string", description: "STRING: UNFORMATTED, UPPERCASE, LOWERCASE; NUMBER: NORMAL, DECIMAL, CURRENCY, PERCENTAGE; DATE: DATE, DATETIME, TIME" },
      on_reports: { type: "boolean", description: "Enabled on reports" },
      publish: { type: "boolean", description: "Publish the entity's custom fields after approving" },
      apply,
    }, required: ["lu", "attribute", "prompt"] },
    annotations: WRITE,
    run: (h, a) => live.createCustomField(h, a),
  },
  {
    name: "ifs_env_publish_custom_fields",
    description: "Publish an entity's custom fields in a live environment (not PROD): approves the entity's configuration if needed, then runs IFS's Publish, which regenerates its custom-field table, views and package with every approved change on it - anyone's, not only yours. The dry run lists what is approved and not yet published. Dry run unless apply is true.",
    inputSchema: { type: "object", properties: {
      env,
      lu: { type: "string", description: "LU name, e.g. CustomerOrder" },
      apply,
    }, required: ["lu"] },
    annotations: WRITE,
    run: (h, a) => live.publishCustomFields(h, a),
  },
  {
    name: "ifs_env_remove_custom_field",
    description: "Delete a custom field (CUSTOM_FIELD) in a live environment (not PROD), as IFS's Entity Configuration does: disapprove it, publish the entity without it when it was published (which also publishes others' approved changes on that entity), then delete it. One in a configuration package is refused, naming the package, unless from_package: true. Its column and data stay in the table unless drop_data: true (IFS's Clean Up Data, which drops every column no attribute uses). Dry run unless apply is true.",
    inputSchema: { type: "object", properties: {
      env,
      lu: { type: "string", description: "LU name, e.g. CustomerOrder" },
      attribute: { type: "string", description: "Name without CF$_ (ifs_env_custom_fields lists them)" },
      from_package: { type: "boolean", description: "Take it out of its configuration package first" },
      drop_data: { type: "boolean", description: "Drop the unused columns of the entity's custom-field table, its own with its data among them" },
      apply,
    }, required: ["lu", "attribute"] },
    annotations: WRITE_REMOVES,
    run: (h, a) => live.removeCustomField(h, a),
  },
  {
    name: "ifs_env_quick_report",
    description: "A SQL Quick Report that users run from IFS's Quick Reports, in a live environment (on PROD it only shows one). With title and sql, creates one; with quick_report_id, shows it, or changes its SQL, title, comments or category (the dry run shows the SQL lines that change); publish: true runs IFS's Publish so every permission set that can read its views gets it; remove: true with quick_report_id deletes it. Lists the &NAME parameters users will be asked for, and after applying, runs the report once. Test the SQL with ifs_env_sql first. Dry run unless apply is true.",
    inputSchema: { type: "object", properties: {
      env,
      quick_report_id: { type: "string", description: "An existing report's id: show it, or change what else is given" },
      title: { type: "string", description: "The name users see (50 characters at most)" },
      sql: { type: "string", description: "One SELECT or WITH statement; &NAME (or &[M]NAME, mandatory) becomes a parameter users fill in" },
      comments: { type: "string" },
      category: { type: "string", description: "Report category, by name or id (an existing one)" },
      publish: { type: "boolean", description: "Run IFS's Publish after saving" },
      params: { type: "object", description: "Parameter values for the test run after applying", additionalProperties: { type: "string" } },
      remove: { type: "boolean", description: "With quick_report_id alone: delete the report" },
      apply,
    } },
    annotations: WRITE_REMOVES,
    run: (h, a) => live.quickReport(h, a),
  },
  {
    name: "ifs_env_lobby",
    description: "IFS lobby pages in a live environment (on PROD it only reads), through Lobby Designer's own calls. With nothing: lists the lobby pages (search filters by title). With page_id, element_id or data_source_id: shows it - a data source with its SQL and the elements using it. With title and elements: creates a page; each new Counter or BarChart gets its own SQL data source, and every one is test-run through a scratch Quick Report before anything is saved. An existing element is placed by element_id; {separator} starts a titled section. remove: true with page_id removes the page (with_parts: true also its elements and data sources nothing else uses), or with element_id / data_source_id removes that one when nothing uses it. Locked (IFS) objects are never changed. Dry run unless apply is true.",
    inputSchema: { type: "object", properties: {
      env,
      search: { type: "string", description: "Filter the page list by title" },
      page_id: { type: "string", description: "A lobby page's id: show it, or remove it" },
      element_id: { type: "string", description: "A lobby element's id: show it, or remove it" },
      data_source_id: { type: "string", description: "A lobby data source's id: show it, or remove it" },
      title: { type: "string", description: "The new page's title" },
      elements: { type: "array", description: "What goes on the new page, in order, laid out in rows of row_width columns", items: { type: "object", properties: {
        separator: { type: "string", description: "A section heading; the next element starts a new row" },
        element_id: { type: "string", description: "An existing element, placed as it is" },
        type: { type: "string", enum: ["Counter", "BarChart"] },
        title: { type: "string", description: "The element's heading" },
        sql: { type: "object", description: "A new SQL data source: SELECT <columns> FROM <view> WHERE <where> GROUP BY <group_by> ORDER BY <order_by>. $NAME$ is a lobby parameter.", properties: {
          view: { type: "string", description: "One view, e.g. customer_order or &AO.CUSTOMER_ORDER_JOIN" },
          columns: { type: "array", description: "A Counter shows the first; a BarChart's bars are labelled by the first and sized by the second", items: { type: "object", properties: {
            column: { type: "string", description: "A column or an expression, e.g. COUNT(*)" },
            name: { type: "string", description: "Its name in the data source (needed for an expression)" },
            data_type: { type: "string", enum: ["Text", "Number"] },
          } } },
          where: { type: "string" }, group_by: { type: "string" }, order_by: { type: "string" },
        } },
        data_source_id: { type: "string", description: "Instead of sql: an existing data source" },
        columns: { type: "array", items: { type: "string" }, description: "With data_source_id: which of its columns, by name or expression" },
        footer: { type: "string", description: "Counter: a line under the value" },
        suffix: { type: "string", description: "Counter: text after the value, e.g. %" },
        use_kmb: { type: "boolean", description: "Counter: show 12K / 3M / 1B" },
        web_url: { type: "string", description: "Aurena route opened on click, e.g. page/CustomerOrder/Form" },
        column_span: { type: "integer" }, row_span: { type: "integer" },
      } } },
      row_width: { type: "integer", description: "Columns per row (default 4)" },
      remove: { type: "boolean", description: "Remove the page, element or data source named by its id" },
      with_parts: { type: "boolean", description: "With remove and page_id: also the page's elements and data sources that nothing else uses" },
      apply,
    } },
    annotations: WRITE_REMOVES,
    run: (h, a) => live.lobby(h, a),
  },
];
for (const t of TOOLS) t.group = "live";

// ---- admin: ACPs, workflows, permissions, page configurations ("tools": ["live", "admin"])
const ADMIN = [
  {
    name: "ifs_env_acp",
    description: "Application Configuration Packages in a live environment: the list; with package, its items by type; with item, which package holds a custom field, event, page configuration or other item.",
    inputSchema: { type: "object", properties: {
      env,
      package: { type: "string", description: "Package id" },
      item: { type: "string", description: "Part of an item's id or name" },
    } },
    annotations: READ,
    run: (h, a) => admin.acp(h, a),
  },
  {
    name: "ifs_env_workflows",
    description: "BPA workflows in a live environment: the deployed list; with workflow (its process key), every version with its deploy and lock state, and the event actions that run it. Read only - deploying a workflow is done in IFS's Workflow Designer.",
    inputSchema: { type: "object", properties: {
      env,
      workflow: { type: "string", description: "Process key" },
      search: { type: "string", description: "Part of a process key" },
    } },
    annotations: READ,
    run: (h, a) => admin.workflows(h, a),
  },
  {
    name: "ifs_env_permissions",
    description: "Permissions in a live environment (on PROD only the reads). Reads: with projection, who can use it - the permission sets granting it (and their access), users (directly, through another set, or a group), groups, pages; add user or permission_set to see one's path to it, and action (Name or Entity.Name) whether they may run it. With permission_set: what it includes and who has it - grant structure, system privileges, groups, users, projections, pages, lobbies (section lists one in full, filter finds rows). With user: their groups and every permission set in effect, and how. With group: its sets and users. search finds sets, users, groups and projections by name. compare_with sets two permission sets' own grants side by side. Writes, on permission_set: grant and revoke projections, system privileges, permission sets (the structure), users and user groups - only the set's own grants can be revoked; read_only: true / false sets a projection grant's access. Dry run unless apply is true.",
    inputSchema: { type: "object", properties: {
      env,
      projection: { type: "string", description: "A projection, e.g. CustomerOrderHandling: who can use it" },
      permission_set: { type: "string", description: "A permission set (role): what it gives and who has it; the set grant and revoke change" },
      user: { type: "string", description: "A user's identity: their permission sets, or with projection their access to it" },
      group: { type: "string", description: "A user group, by name" },
      action: { type: "string", description: "With projection and user or permission_set: an action, as ActionName or Entity.ActionName" },
      search: { type: "string", description: "Part of a name: finds permission sets, users, groups and projections" },
      section: { type: "string", enum: ["projections", "privileges", "users", "groups", "structure", "pages", "lobbies"], description: "With permission_set: list this one in full" },
      filter: { type: "string", description: "Only rows containing this text (reads every list in full)" },
      compare_with: { type: "string", description: "With permission_set: another set to compare its own grants with" },
      grant: { type: "object", description: "Grant to permission_set", properties: {
        projections: { type: "array", items: { type: "string" } },
        system_privileges: { type: "array", items: { type: "string" } },
        permission_sets: { type: "array", items: { type: "string" }, description: "Sets it will include (their grants reach its users)" },
        users: { type: "array", items: { type: "string" }, description: "Users who get the set" },
        groups: { type: "array", items: { type: "string" }, description: "User groups who get the set, by name" },
      } },
      revoke: { type: "object", description: "Revoke from permission_set - its own grants only", properties: {
        projections: { type: "array", items: { type: "string" } },
        system_privileges: { type: "array", items: { type: "string" } },
        permission_sets: { type: "array", items: { type: "string" } },
        users: { type: "array", items: { type: "string" } },
        groups: { type: "array", items: { type: "string" } },
      } },
      read_only: { type: "boolean", description: "With grant.projections: true makes them read-only, false gives full access (IFS grants a projection with full access)" },
      apply,
    } },
    annotations: WRITE_REMOVES,
    run: (h, a) => permissions.permissions(h, a),
  },
  {
    name: "ifs_env_page_config",
    description: "Page Designer configurations in a live environment, read only. With nothing: the configured pages and their contexts (search by name; behind: true only those behind the code). With page: each context's state - published, unpublished changes, BEHIND - and its artifacts. With page and context: each artifact, and for one IFS marks BEHIND, what changed in the code (or the global configuration) since it was configured. artifact (a data id such as list:CustomerOrdersList) shows what the configuration changes in it. commands: true lists every command and what it runs (actions, functions, navigation, assistants, reports). compare_context / compare_env set the configured artifacts of two contexts or environments side by side. access: true (or user / permission_set, with action or command) says who can use the page and run its commands.",
    inputSchema: { type: "object", properties: {
      env,
      page: { type: "string", description: "Client name, e.g. CustomerOrder, or ClientMetadata.client:CustomerOrder, or a page/<Client>/<Page> route" },
      search: { type: "string", description: "Without page: configured pages whose name contains this" },
      behind: { type: "boolean", description: "Without page: only pages with a context behind the code" },
      context: { type: "string", description: "A context (scope), e.g. global; default global for artifact, commands, access and compare" },
      artifact: { type: "string", description: "A data id, e.g. list:CustomerOrdersList or page:Form" },
      content: { type: "boolean", description: "With artifact: also its whole configured JSON" },
      commands: { type: "boolean", description: "What each command runs" },
      filter: { type: "string", description: "With commands: only those containing this; with access: only rows containing it" },
      access: { type: "boolean", description: "Who can use the page: its projection's permission sets, users and groups" },
      user: { type: "string", description: "One user's access to the page (and to action or command)" },
      permission_set: { type: "string", description: "One permission set's access to the page (and to action or command)" },
      action: { type: "string", description: "With user or permission_set: an action of the page's projection" },
      command: { type: "string", description: "With user or permission_set: a command, by name or label - checks each action it calls" },
      compare_context: { type: "string", description: "Another context to compare context with" },
      compare_env: { type: "string", description: "Another environment to compare with (the same context unless compare_context)" },
    } },
    annotations: READ,
    run: (h, a) => pageconfig.pageConfig(h, a),
  },
];
for (const t of ADMIN) { t.group = "admin"; TOOLS.push(t); }

// ---- source: an IFS source checkout per release (config.json "releases"),
// read through the index scripts/build-index.js writes
const releases = cfg.releases ? Object.keys(cfg.releases) : [];
const release = { type: "string", description: "IFS release; default " + (cfg.default || "from config.json") + (releases.length > 1 ? " (also " + releases.join(", ") + ")" : "") };
const stores = {};
function store(r) {
  if (!cfg.releases) throw new Error("No IFS source is configured: name a release's folders in config.json \"releases\", then run node scripts/build-index.js - the README's IFS source section says how.");
  r = r || cfg.default;
  if (!cfg.releases[r]) throw new Error("Unknown release " + r + ". Configured: " + releases.join(", "));
  if (!stores[r]) stores[r] = new Store(cfg, r);
  return stores[r];
}
const SOURCE = [
  {
    name: "ifs_search",
    description: "Find IFS names when you know only part of one: entities, tables (…_TAB), views, packages (…_API/_SYS/_SVC/_RPI), utilities, enumerations, projections, fragments, clients, reports (by id or title), methods. Returns names, not details.",
    inputSchema: { type: "object", properties: {
      query: { type: "string", description: "Part of the name, any case; underscores ignored (customer_order = CustomerOrder)" },
      kind: { type: "string", enum: ["any"].concat(src.ALL_KINDS), description: "Limit to one kind; default any (method only when asked or nothing else matches)" },
      limit: { type: "number", description: "Results per kind (default 10, or 40 for one kind)" },
      release,
    }, required: ["query"] },
    run: (s, a) => src.search(s, a),
  },
  {
    name: "ifs_entity",
    description: "An IFS entity (logical unit) from the source model: package, table, base view, keys, every attribute with its column, type, length, mandatory/updatable/public flags and reference, the state machine, and its other views. Accepts the entity, its table, a view or its _API package. Use before writing SQL, event conditions or attr_ strings.",
    inputSchema: { type: "object", properties: {
      name: { type: "string", description: "CustomerOrder, CUSTOMER_ORDER_TAB, CUSTOMER_ORDER or Customer_Order_API" },
      filter: { type: "string", description: "Only attributes whose name, column or reference contains this" },
      release,
    }, required: ["name"] },
    run: (s, a) => src.entity(s, a),
  },
  {
    name: "ifs_method",
    description: "Exact signature of an IFS PL/SQL method, every overload, with its comment, annotations, visibility and file:line - from Core and the customer layer. Generated entity methods (New__, Modify__, Remove__, Get_<Attribute>, Exists) are described from the entity. Without a package it lists which packages have the method.",
    inputSchema: { type: "object", properties: {
      name: { type: "string", description: "Package.Method, e.g. Customer_Order_API.Set_Released or Client_SYS.Add_To_Attr; or just the method name" },
      body: { type: "boolean", description: "Also return the body (up to 400 lines)" },
      release,
    }, required: ["name"] },
    run: (s, a) => src.method(s, a),
  },
  {
    name: "ifs_package",
    description: "Every method of an IFS package as one-line signatures with line numbers, Core and customer layer. Default public methods only.",
    inputSchema: { type: "object", properties: {
      name: { type: "string", description: "Customer_Order_API, Client_SYS, Customer_Order_Handling_SVC, or the LU / projection name" },
      include: { type: "string", enum: ["public", "private", "all"], description: "public (default); private adds __ methods; all adds ___ implementation methods" },
      filter: { type: "string", description: "Only methods whose name contains this" },
      release,
    }, required: ["name"] },
    run: (s, a) => src.package(s, a),
  },
  {
    name: "ifs_enumeration",
    description: "Values of an IFS enumeration: name, DB value and client text. Use for _DB comparisons in SQL and event conditions.",
    inputSchema: { type: "object", properties: { name: { type: "string" }, release }, required: ["name"] },
    run: (s, a) => src.enumeration(s, a),
  },
  {
    name: "ifs_projection",
    description: "What an IFS projection (or fragment) publishes: included fragments, entity sets, entities with their bound actions and functions, projection actions and functions with parameters, its _SVC implementation and the clients using it. A client name resolves to its projection. With filter, searches the projection and all its fragments for an action, function, entity set or entity.",
    inputSchema: { type: "object", properties: {
      name: { type: "string", description: "CustomerOrderHandling, a fragment name, or a client name" },
      filter: { type: "string", description: "Find operations / entity sets / entities whose name contains this, including in fragments" },
      release,
    }, required: ["name"] },
    run: (s, a) => src.projection(s, a),
  },
  {
    name: "ifs_callers",
    description: "Where a PL/SQL method is called: file:line, the method the call is in, and the line - from .plsql, .plsvc, .views and report .rdf files. Use to find real examples of how a method is used.",
    inputSchema: { type: "object", properties: {
      name: { type: "string", description: "Package.Method, e.g. Customer_Order_API.Set_Released" },
      component: { type: "string", description: "Only this component folder, e.g. ORDER" },
      layer: { type: "string", enum: ["Core", "Cust"], description: "Only this layer" },
      max: { type: "number", description: "Call sites to show (default 30)" },
      release,
    }, required: ["name"] },
    run: (s, a) => src.callers(s, a),
  },
  {
    name: "ifs_report",
    description: "An IFS operational report from its source: id, title, the .report model, the .rdf package and its entry method, result table, schema (and whether it is older than the model), every layout; parameters; the XML data tree (blocks and elements) as a layout binds it; report texts; the LUs whose custom fields it enables. When the customer layer has its own copy, that copy is shown and * marks what it adds. With filter, the full XPath (and label path) of matching elements, blocks, parameters and texts. Accepts the report id (CUSTOMER_ORDER_CONF_REP), model or LU name, package, a file name, or a path to a .report file in a workspace.",
    inputSchema: { type: "object", properties: {
      name: { type: "string", description: "CUSTOMER_ORDER_CONF_REP, CustomerOrderConf, CUSTOMER_ORDER_CONF_RPI, CustomerOrderConfRep.rdl, or D:/…/X.report" },
      filter: { type: "string", description: "Elements, blocks, parameters or texts whose name contains this - returns their full paths" },
      release,
    }, required: ["name"] },
    run: (s, a) => src.report(s, a),
  },
  {
    name: "ifs_client",
    description: "What a Marble client (.client) holds, instead of reading its thousands of lines: navigator entries, pages with the entity set each uses and the selectors, groups, lists and commands it places, then every list, group, selector, card, dialog, assistant and command with its entity and line - Core and the Cust overlay side by side. With part (or Client/Page as name), one definition in full: every field and the attribute or reference it uses (lov … with its selector), what it places, the actions and functions its commands call, the assistants and dialogs they open. filter keeps definitions whose name, entity, fields or calls contain the text. Also a fragment's client part, or a .client / .fragment file by path (a workspace copy).",
    inputSchema: { type: "object", properties: {
      name: { type: "string", description: "A client (CustomerOrder), Client/Page (CustomerOrder/Form), a page URL, a fragment, or D:/…/X-Cust.client" },
      part: { type: "string", description: "One definition to show in full: a page, list, group, selector, command … name" },
      filter: { type: "string", description: "Only definitions whose name, entity, fields, calls or placements contain this" },
      layer: { type: "string", enum: ["Core", "Cust"], description: "Only this layer's file" },
      release,
    }, required: ["name"] },
    run: (s, a) => srcClient.client(s, a),
  },
  {
    name: "ifs_layout",
    description: "Outline of a Report Designer layout (.rdl) instead of its thousands of lines: page size, margins and usable width, which static areas each page uses, every static area and table with its column widths, what each table loops over and prints, conditions, page breaks, and line numbers to jump to; plus geometry notes (rows whose cells do not span all columns, tables or fields wider than where they sit). With filter, every place an element or text appears, with its data, condition, format and cell width. Accepts a layout file name, a report id (lists its layouts), or a path to any .rdl file - a working copy too.",
    inputSchema: { type: "object", properties: {
      name: { type: "string", description: "CustomerOrderConfRep.rdl, a report id, or D:/…/MyLayout.rdl" },
      filter: { type: "string", description: "Find an element or text in data expressions, conditions and images, e.g. CUSTOMER_PART_NO" },
      depth: { type: "number", description: "Show tables nested to this level only (1 = top-level tables)" },
      columns: { type: "boolean", description: "Also list each table's column widths" },
      layer: { type: "string", enum: ["Core", "Cust"], description: "Which layer's layout: when both have one of this name (default Cust, the one deployed), or to narrow a report id's layouts" },
      release,
    }, required: ["name"] },
    run: (s, a) => src.layout(s, a),
  },
  {
    name: "ifs_grep",
    description: "Text or regex search through IFS source files when the other tools cannot answer. Slow across everything: pass component to keep it fast. Returns file:line and the line.",
    inputSchema: { type: "object", properties: {
      text: { type: "string", description: "Text to find (case-insensitive)" },
      regex: { type: "boolean", description: "Treat text as a JavaScript regex" },
      in: { type: "array", items: { type: "string", enum: src.GREP_TYPES }, description: "File types (default plsql, plsvc)" },
      component: { type: "string", description: "Component folder, e.g. ORDER" },
      layer: { type: "string", enum: ["Core", "Cust"] },
      max: { type: "number", description: "Matches to return (default 40)" },
      seconds: { type: "number", description: "Time limit (default 20)" },
      release,
    }, required: ["text"] },
    run: (s, a) => src.grep(s, a),
  },
];
for (const t of SOURCE) {
  t.annotations = { readOnlyHint: true, openWorldHint: false };
  const run = t.run;
  t.run = (h, a) => run(store(a.release), a);
}
SOURCE.push(  {
    name: "ifs_check",
    description: "Check a customer-layer solution against the IFS Core source before deploying it: by default the files git shows as changed in a Developer Studio workspace (or its project folder, a folder in it, or one file). PL/SQL: every @Override/@Overtake has its Core method with the same parameters; every $SEARCH block of an overtake is still in Core's method; a full overtaken copy is compared with Core's; every Package.Method call exists and gets arguments an overload takes. Views: an overtaken view keeps Core's annotations (@SecurityCheck, @RmcomAccessCheck), its $SEARCH blocks match, and a copy is compared with Core's. Projections: @Override targets and included fragments exist. Entities: referenced entities and enumerations exist. Files identical to Core's are flagged. With env, also what the environment runs: each object's status, compile errors and compile time against when the file was saved. Read only - it changes nothing, not even git's index.",
    inputSchema: { type: "object", properties: {
      path: { type: "string", description: "A workspace, its Developer Studio project folder, a folder in it, or one file, e.g. C:/IFS/acme/workspaces/C_ORDER_FIX" },
      files: { type: "string", enum: ["changed", "all"], description: "changed (default, git status of the workspace): new and modified files; all: every checkable file under path, as it is" },
      since: { type: "string", description: "With changed: also what was committed since this git ref (a branch, tag or commit), e.g. origin/master" },
      env: { type: "string", description: "Also look the deployed objects up in this environment (DEV, CFG, UAT): status, compile errors, compile time" },
      detail: { type: "string", description: "A method or view name: show every changed line of its comparison with Core, not only the first few" },
      release,
    }, required: ["path"] },
    annotations: { readOnlyHint: true, openWorldHint: true },
    run: (h, a) => srcCheck.run(store(a.release), a, h),
  });
for (const t of SOURCE) { t.group = "source"; TOOLS.push(t); }

// What this server offers: the groups config.json turns on, then the add-ons.
const addOns = loadAddOns(cfg, TOOLS.map((t) => t.name), hub, (m) => process.stderr.write("ifs-cloud-mcp: " + m + "\n"));
const on = (g) => (cfg.tools || ["live"]).indexOf(g) >= 0;
const OFFERED = TOOLS.filter((t) => on(t.group)).concat(addOns.tools);
hub.enabled = new Set(OFFERED.map((t) => t.name));

const INSTRUCTIONS = [
  on("source") && "Exact facts from the IFS Cloud source checkout" + (cfg.default ? " (release " + cfg.default + (releases.length > 1 ? "; also " + releases.join(", ") : "") + ")" : "") +
    ": entities and their columns, method signatures, enumerations, projections, Marble clients, call sites, operational reports (models, RDF packages, schemas, layouts), Core and the customer layer. " +
    "Use these instead of recalling IFS names or reading whole source files - for a report layout, ifs_layout instead of reading the .rdl, for a client or page, ifs_client instead of reading the .client; a name not found here does not exist in that release. " +
    "ifs_check checks a customer-layer solution (a workspace's changed files) against Core before it is deployed, and with env what the environment runs; run it after writing or changing customer-layer code.",
  on("live") && "Live IFS Cloud environments" + (envNames.length ? " (" + envNames.join(", ") + ")" : "") + ", as the signed-in user" +
    (prodNames.length ? " (" + prodNames.join(", ") + " " + (prodNames.length > 1 ? "are" : "is") + " production: only read - queries, lookups and reads, never events, fields, reports, lobbies or grants): " : ", never PROD: ") +
    "custom events and their Execute Online SQL actions, custom fields, Quick Reports, lobby pages, IFS's data dictionary, any projection read, read-only SQL. " +
    (on("source") ? "What the environment itself has (custom fields, the customer's own objects) is in ifs_env_describe; " : "There is no IFS source here: look every LU, view, table and column name up with ifs_env_describe before writing SQL, an event or a Quick Report, and ") +
    "run new SQL with ifs_env_sql before saving it anywhere. ifs_env_navigator finds a screen, its menu path and its projection by its label; ifs_env_export_csv writes a query's rows to a CSV file instead of the conversation. " +
    "On an environment not checked before, or when a call fails with an unknown field or a missing resource, run ifs_env_check: it says which tools work with that environment's IFS release.",
  on("admin") && "ifs_env_acp and ifs_env_workflows read configuration packages and workflows; ifs_env_permissions says who can use what, and grants and revokes; ifs_env_page_config reads page configurations (contexts, publish state, what is behind the code).",
  ...addOns.instructions,
  "Writes are dry runs unless apply is true: show the user the dry run, and apply only after they say so.",
].filter(Boolean).join(" ");

let inFlight = 0, closing = false;
// Exit once stdout has flushed: a pipe write can still be queued.
function quit() { process.stdout.write("", () => process.exit(0)); }
function send(msg) { process.stdout.write(JSON.stringify(msg) + "\n"); }
function reply(id, result) { send({ jsonrpc: "2.0", id, result }); }
function fail(id, code, message) { send({ jsonrpc: "2.0", id, error: { code, message } }); }

function handle(msg) {
  if (!msg || typeof msg !== "object") return;
  const { id, method, params } = msg;
  const isRequest = id !== undefined && id !== null;
  if (!method) return; // a response to us - we send no requests
  if (method === "initialize") {
    const want = params && params.protocolVersion;
    return reply(id, {
      protocolVersion: PROTOCOLS.indexOf(want) >= 0 ? want : PROTOCOLS[0],
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "ifs-cloud-mcp", version: VERSION },
      instructions: INSTRUCTIONS,
    });
  }
  if (method === "ping") return isRequest && reply(id, {});
  if (method === "tools/list") {
    return reply(id, { tools: OFFERED.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations })) });
  }
  if (method === "tools/call") {
    const t = OFFERED.find((x) => x.name === (params && params.name));
    if (!t) return fail(id, -32602, "Unknown tool " + (params && params.name));
    const args = (params && params.arguments) || {};
    // A live tool waits on IFS (and perhaps on a sign-in in the browser); a source tool answers at once.
    inFlight++;
    Promise.resolve()
      .then(() => t.run(hub, args))
      .then((text) => ({ text: String(text), isError: false }), (e) => ({ text: "Error: " + (e && e.message || e), isError: true }))
      .then(({ text, isError }) => reply(id, { content: [{ type: "text", text }], isError }))
      .finally(() => { inFlight--; if (closing && !inFlight) quit(); });
    return;
  }
  if (method.startsWith("notifications/")) return;
  if (isRequest) fail(id, -32601, "Method not found: " + method);
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch (e) { return fail(null, -32700, "Parse error"); }
  if (Array.isArray(msg)) msg.forEach(handle); else handle(msg);
});
// The client hung up: answer what is still running, then go (a sign-in
// listener would otherwise keep the process alive).
rl.on("close", () => { closing = true; if (!inFlight) quit(); });
