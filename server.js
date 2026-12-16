#!/usr/bin/env node
"use strict";
// ifs-cloud-mcp: an MCP server (stdio, JSON-RPC 2.0, one message per line) that
// works on live IFS Cloud environments as the signed-in user - custom events,
// custom fields, Quick Reports, lobby pages, IFS's data dictionary, projection
// reads and read-only SQL. Never PROD; every write is a dry run unless apply
// is true. No packages: Node's own modules only. Logs go to stderr - stdout
// carries the protocol and nothing else.

const readline = require("readline");
const { loadConfig } = require("./lib/config");
const live = require("./lib/tools");
const { Hub } = require("./lib/client");

const VERSION = require("./package.json").version;
const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

let cfg = { environments: {} };
try { cfg = loadConfig(); } catch (e) { process.stderr.write("ifs-cloud-mcp: " + String(e.message || e) + "\n"); }
// Signed-in sessions live here, in memory, for as long as this server runs.
const hub = new Hub(cfg);
const envNames = Object.keys(cfg.environments || {});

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
    description: "Which live IFS environments are configured, and whether you are signed in to each (as whom, until when). PROD is never connected.",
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
    description: "Sign in to a live IFS environment as the user: opens IFS's sign-in in their browser and waits for it. Other ifs_env_* tools sign in by themselves on first use; this is for signing in up front or again (again: true).",
    inputSchema: { type: "object", properties: { env, again: { type: "boolean", description: "Sign in again even when signed in (another user, or a refreshed grant)" } } },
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
    description: "A SQL Quick Report that users run from IFS's Quick Reports, in a live environment (not PROD). With title and sql, creates one; with quick_report_id, shows it, or changes its SQL, title, comments or category (the dry run shows the SQL lines that change); publish: true runs IFS's Publish so every permission set that can read its views gets it; remove: true with quick_report_id deletes it. Lists the &NAME parameters users will be asked for, and after applying, runs the report once. Test the SQL with ifs_env_sql first. Dry run unless apply is true.",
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
    description: "IFS lobby pages in a live environment (not PROD), through Lobby Designer's own calls. With nothing: lists the lobby pages (search filters by title). With page_id, element_id or data_source_id: shows it - a data source with its SQL and the elements using it. With title and elements: creates a page; each new Counter or BarChart gets its own SQL data source, and every one is test-run through a scratch Quick Report before anything is saved. An existing element is placed by element_id; {separator} starts a titled section. remove: true with page_id removes the page (with_parts: true also its elements and data sources nothing else uses), or with element_id / data_source_id removes that one when nothing uses it. Locked (IFS) objects are never changed. Dry run unless apply is true.",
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

const INSTRUCTIONS = "Live IFS Cloud environments" + (envNames.length ? " (" + envNames.join(", ") + ")" : "") + ", as the signed-in user, never PROD: " +
  "custom events and their Execute Online SQL actions, custom fields, Quick Reports, lobby pages, IFS's data dictionary, any projection read, read-only SQL. " +
  "There is no IFS source here: look every LU, view, table and column name up with ifs_env_describe before writing SQL, an event or a Quick Report, and run new SQL with ifs_env_sql before saving it anywhere. ifs_env_navigator finds a screen, its menu path and its projection by its label; ifs_env_export_csv writes a query's rows to a CSV file instead of the conversation. " +
  "On an environment not checked before, or when a call fails with an unknown field or a missing resource, run ifs_env_check: it says which tools work with that environment's IFS release. " +
  "Writes are dry runs unless apply is true: show the user the dry run, and apply only after they say so.";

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
    return reply(id, { tools: TOOLS.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations })) });
  }
  if (method === "tools/call") {
    const t = TOOLS.find((x) => x.name === (params && params.name));
    if (!t) return fail(id, -32602, "Unknown tool " + (params && params.name));
    const args = (params && params.arguments) || {};
    // Every tool waits on IFS (and perhaps on a sign-in in the browser).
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
