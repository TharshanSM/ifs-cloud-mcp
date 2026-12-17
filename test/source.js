"use strict";
// The IFS source tools ("source" group) against made-up fixtures: no IFS
// source is in this repository. Builds an index from test/fixtures (a
// "widget" component in a Core and a customer layer), then checks the parsers
// and every source tool. Returns what the later tests need.

const fs = require("fs");
const os = require("os");
const path = require("path");

const HOME = path.resolve(__dirname, "..");
const FIX = path.join(__dirname, "fixtures");

module.exports = function sourceTests(ok, has, lacks) {
  // ---------------------------------------------------------------- units
  const names = require(path.join(HOME, "lib/source/names"));
  ok(names.snake("OrderNo") === "Order_No", "snake OrderNo");
  ok(names.snake("KPINo") === "K_P_I_No", "snake KPINo (every capital)");
  ok(names.snake("Address1") === "Address1", "snake keeps digits attached");
  ok(names.snake("B2bOrder") === "B2b_Order", "snake B2bOrder");
  ok(names.key("Customer_Order_API") === names.key("CUSTOMERORDERAPI"), "key ignores case and underscores");
  ok(names.paramName("OrderNo") === "order_no_", "paramName");
  ok(names.snake("Erp_No_Text") === "Erp_No_Text", "snake keeps an underscore that is there", names.snake("Erp_No_Text"));
  ok(names.upperSnake("TCustomerRef") === "T_CUSTOMER_REF", "upperSnake", names.upperSnake("TCustomerRef"));

  const report = require(path.join(HOME, "lib/source/report"));
  ok(report.rdfSubst("'&PKG..&METHOD' &VIEW &NOPE", { PKG: "A_RPI", METHOD: "Run", VIEW: "A_REP" }) === "'A_RPI.Run' A_REP &NOPE",
    "rdfSubst: one trailing period is the terminator; an undefined name stays", report.rdfSubst("'&PKG..&METHOD' &VIEW &NOPE", { PKG: "A_RPI", METHOD: "Run", VIEW: "A_REP" }));
  const rdfRaw = fs.readFileSync(path.join(FIX, "core/widget/source/widget/database/WidgetOrderPrint.rdf"), "utf8");
  const rdf = report.parseRdf(rdfRaw);
  ok(rdf.pkg === "WIDGET_ORDER_PRINT_RPI" && rdf.view === "WIDGET_ORDER_PRINT_REP" && rdf.method === "Report_Print" && rdf.reptab === "WIDGET_INFO_RPT", "parseRdf DEFINEs", JSON.stringify(rdf));
  ok(rdf.title === "Widget Order Print" && rdf.custom.length === 2 && rdf.custom[1].lu === "WidgetOrderLine", "parseRdf title and custom-field LUs", JSON.stringify(rdf));
  ok(report.rdfDefines('DEFINE REPORTNAME    = "\'Report_Print\'"').REPORTNAME === "'Report_Print'", "a quoted DEFINE loses its double quotes");
  const model = report.parseModel(fs.readFileSync(path.join(FIX, "core/widget/model/widget/WidgetOrderPrint.report"), "utf8"));
  const els = report.elementNames(model, "WIDGET_ORDER_PRINT_REP");
  for (const e of ["ORDER_LINES", "ORDER_LINE", "ERP_NO_TEXT", "TXTNOTE", "PAGE_4_REF", "NOTE", "NOTE_TEXT", "LINE_TEXTS", "LINE_TEXT"]) ok(els.has(e), "element name " + e, [...els].join());
  const xsdEls = report.xsdElements(fs.readFileSync(path.join(FIX, "core/widget/server/reports/schemas/WidgetOrderPrintRep.xsd"), "utf8"));
  ok([...els].every((e) => xsdEls.has(e)), "the naming rule matches the schema's names", [...els].filter((e) => !xsdEls.has(e)).join());

  const layout = require(path.join(HOME, "lib/source/layout"));
  ok(layout.cm("10mm") === 1 && layout.cm("-0cm") === 0 && Math.abs(layout.cm("1in") - 2.54) < 1e-9 && layout.cm("x") === null, "cm units");
  ok(layout.leaves("../../tns:NOTE/tns:NOTE_TEXT = tns:QTY").join() === "NOTE_TEXT,QTY", "leaves", layout.leaves("../../tns:NOTE/tns:NOTE_TEXT = tns:QTY"));

  const xml = require(path.join(HOME, "lib/source/xml"));
  const d = xml.parse('<?xml version="1.0"?><A><!-- c --><B>x &amp; y</B><C/><D><B>inner</B></D></A>');
  ok(xml.text(d, "B") === "x & y", "xml text and entities", xml.text(d, "B"));
  ok(xml.kids(d, "B").length === 1, "xml direct children only");

  const plsql = require(path.join(HOME, "lib/source/plsql"));
  const src = fs.readFileSync(path.join(FIX, "core/widget/source/widget/database/WidgetOrder.plsql"), "utf8");
  const ms = plsql.scanMethods(src).map((m) => m.name);
  ok(JSON.stringify(ms) === JSON.stringify(["Check_Insert___", "Forward_Only___", "Set_Released", "Get_Total", "Get_Total", "Refresh", "Release_Blocked__"]),
    "scanMethods: bodies only (no forward declaration, nested or commented-out method)", ms.join(","));
  ok(plsql.visibility("A___") === "implementation" && plsql.visibility("A__") === "private" && plsql.visibility("A") === "public", "visibility by suffix");

  const marble = require(path.join(HOME, "lib/source/marble"));
  const proj = marble.parseProjection(fs.readFileSync(path.join(FIX, "core/widget/model/widget/WidgetOrderHandling.projection"), "utf8"), false);
  ok(proj.includes.map((i) => i.name).join() === "WidgetLovSelector,WidgetProjectSelector", "projection includes", proj.includes.map((i) => i.name));
  ok(proj.includes[1].ann.join() === "@DynamicComponentDependency PROJ", "include keeps its annotation", proj.includes[1].ann);
  ok(proj.actions.map((x) => x.name).join() === "ReleaseAll", "top-level actions", proj.actions.map((x) => x.name));
  ok(proj.functions.map((x) => x.name).join() === "CustomerFilter,NotABlock", "functions; a brace inside a multi-line string does not open a block", proj.functions.map((x) => x.name));
  ok(proj.blocks.length === 1 && proj.blocks[0].actions[0].name === "Recalc", "bound action inside @Override entity");
  ok(marble.opText(proj.actions[0]) === "ReleaseAll(Site Text, Priority Enumeration(WidgetPriority)) -> Text  {initialcheck none}", "opText", marble.opText(proj.actions[0]));
  const frag = marble.parseProjection(fs.readFileSync(path.join(FIX, "core/widget/model/widget/WidgetLovSelector.fragment"), "utf8"), true);
  ok(frag.functions.map((x) => x.name).join() === "WidgetSearch" && frag.blocks.map((b) => b.name).join() === "WidgetLov", "fragment: projection part only", JSON.stringify(frag.functions));
  ok(marble.header("-- history\n-- " + "x".repeat(30000) + "\nclient WidgetOrder;\nprojection WidgetOrderHandling;\n").projection === "WidgetOrderHandling", "header after a long change history");

  // ---------------------------------------------------------------- index + tools
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ifs-cloud-mcp-source-"));
  const cfgFile = path.join(tmp, "config.json");
  fs.writeFileSync(cfgFile, JSON.stringify({ default: "test", indexDir: path.join(tmp, "index"), releases: { test: { Core: path.join(FIX, "core"), Cust: path.join(FIX, "cust") } }, environments: { LIVE: { host: "acme.ifs.cloud" } }, tools: "all" }));
  const { loadConfig } = require(path.join(HOME, "lib/config"));
  const { build } = require(path.join(HOME, "scripts/build-index"));
  const cfg = loadConfig({ IFS_CLOUD_MCP_CONFIG: cfgFile });
  const { idx, calls } = build(cfg, "test");
  fs.mkdirSync(cfg.indexDir, { recursive: true });
  fs.writeFileSync(path.join(cfg.indexDir, "test.json"), JSON.stringify(idx));
  fs.writeFileSync(path.join(cfg.indexDir, "test.calls.json"), JSON.stringify(calls));
  ok(idx.packages[names.key("Widget_Help_SYS")] && idx.packages[names.key("Widget_Help_SYS")].k === "utility", "utility package from DB_PACKAGE_NAME");
  ok(idx.packages[names.key("Widget_Order_Handling_SVC")], "plsvc package");
  ok(!calls["widgethelpsys.add_line"] || calls["widgetorderapi.set_released"], "call index exists");

  const { Store } = require(path.join(HOME, "lib/source/store"));
  const T = require(path.join(HOME, "lib/source/tools"));
  const s = new Store(cfg, "test");

  let r = T.entity(s, { name: "WidgetOrder" });
  has(r, "package Widget_Order_API · table WIDGET_ORDER_TAB · base view WIDGET_ORDER", "entity names");
  has(r, "keys: OrderNo (ORDER_NO)", "entity keys");
  ok(/CUSTOMER_ID\s+CustomerId\s+Text\(20\)\s+M U P\s+-> WidgetCustomer/.test(r), "attribute with flags and reference", r);
  ok(/PRIORITY\s+Priority\s+Enum\(WidgetPriority\)/.test(r), "enumeration attribute", r);
  has(r, "QTY_ORDERED", "DB_COLUMN_NAME override");
  ok(/LINE2_NOTE\s+Line2Note\s+Text\(2000\)\s+D/.test(r), "derived attribute, digits stay attached", r);
  has(r, "[Cust] C_EXTRA_REF", "customer-layer attribute");
  has(r, "Planned: SetReleased [if IsComplete] -> Released", "state transition");
  has(r, "other views (1): WIDGET_ORDER_LOV", "views file");
  has(T.entity(s, { name: "WIDGET_CUST_TAB" }), "Entity WidgetCustomer", "entity by DB_TABLE_NAME");
  has(T.entity(s, { name: "widget_order_api" }), "Entity WidgetOrder", "entity by package");
  has(T.entity(s, { name: "WIDGET_ORDER_LOV" }), "Entity WidgetOrder", "entity by other view");
  r = T.entity(s, { name: "WidgetOrder", filter: "cust" });
  has(r, "1 of 6 matching", "entity filter");
  has(T.entity(s, { name: "NoSuchThing" }), "No entity", "entity not found");

  r = T.method(s, { name: "Widget_Order_API.Set_Released" });
  has(r, "[Core] Widget_Order_API.Set_Released - public", "method header");
  has(r, "Releases the order when it is complete.", "method comment");
  has(r, "PROCEDURE Set_Released (\n   order_no_ IN VARCHAR2 )", "signature verbatim");
  lacks(r, "Release_Blocked__", "X does not match X__");
  r = T.method(s, { name: "Widget_Order_API.Get_Total" });
  ok((r.match(/FUNCTION Get_Total/g) || []).length === 2, "both overloads", r);
  has(r, "(same comment as above)", "overloads with the same comment print it once");
  has(T.method(s, { name: "Widget_Order_API.Refresh" }), "PROCEDURE Refresh", "one-line signature");
  r = T.method(s, { name: "Widget_Order_API.Check_Insert___" });
  has(r, "[Core] Widget_Order_API.Check_Insert___ - implementation", "core override");
  has(r, "[Cust] Widget_Order_API.Check_Insert___", "customer-layer override too");
  r = T.method(s, { name: "Widget_Order_API.Set_Released", body: true });
  has(r, "Widget_Help_SYS.Add_Line(order_no_, 'released');\nEND Set_Released;", "body to its END");
  r = T.method(s, { name: "Widget_Order_API.New__" });
  has(r, "PROCEDURE New__ (info_ OUT VARCHAR2", "generated New__");
  has(r, "Not in the source", "generated is labelled");
  r = T.method(s, { name: "Widget_Order_API.Get_Customer_Id" });
  has(r, "FUNCTION Get_Customer_Id (order_no_ IN VARCHAR2) RETURN VARCHAR2", "generated getter from the entity");
  r = T.method(s, { name: "Widget_Order_API.Get_Priority_Db" });
  has(r, "FUNCTION Get_Priority_Db (order_no_ IN VARCHAR2) RETURN VARCHAR2  -- DB value", "generated _Db getter");
  has(T.method(s, { name: "Add_Line" }), "Widget_Help_SYS.Add_Line", "method without package");
  has(T.method(s, { name: "Widget_Order_API.Nope" }), "No Nope in Widget_Order_API", "method not found");

  r = T.package(s, { name: "WidgetOrder" });
  has(r, "PROCEDURE Set_Released (order_no_ IN VARCHAR2)  :", "package one-line signature");
  lacks(r, "Check_Insert___", "package public only by default");
  has(T.package(s, { name: "WidgetOrder", include: "all", filter: "_insert" }), "@Override PROCEDURE Check_Insert___", "package all + filter with underscore");

  r = T.enumeration(s, { name: "WidgetPriority" });
  ok(/High\s+db 'H'\s+client "High & urgent"/.test(r), "enumeration values", r);
  has(r, "(not in model)", "missing DB value is said, not guessed");

  r = T.projection(s, { name: "WidgetOrderHandling" });
  has(r, "implementation: Widget_Order_Handling_SVC", "projection implementation");
  has(r, "clients: WidgetOrder", "projection clients");
  has(r, "entity sets (1): WidgetOrderSet -> WidgetOrder", "entity sets");
  has(r, "ReleaseAll(Site Text, Priority Enumeration(WidgetPriority)) -> Text", "action with parameters");
  r = T.projection(s, { name: "WidgetOrderHandling", filter: "search" });
  has(r, "function WidgetSearch(Q Text) -> Text  (fragment WidgetLovSelector)", "filter searches included fragments");
  has(T.projection(s, { name: "WidgetOrder" }), "client WidgetOrder uses projection WidgetOrderHandling", "client resolves to projection");

  r = T.callers(s, { name: "Widget_Order_API.Set_Released" });
  has(r, "3 call sites", "callers count (a comment is not a call)");
  has(r, "in Widget_Help_SYS.Add_Line", "caller's method");
  has(r, "Cust widget/source/widget/database/WidgetOrder-Cust.plsql", "customer-layer caller");
  has(T.callers(s, { name: "Widget_Order_API.Set_Released", layer: "Cust" }), "1 call sites", "callers by layer");
  has(T.callers(s, { name: "Widget_Order_API.Get_Total" }), "WidgetOrder.views", "callers from a views file");

  r = T.grep(s, { text: "super(newrec_", in: ["plsql"] });
  has(r, "2 matches", "grep both layers");
  has(T.grep(s, { text: "widget_order_lov", in: ["fragment"] }), "WidgetLovSelector.fragment", "grep fragments");

  r = T.search(s, { query: "widget_order" });
  has(r, "entity (", "search entities");
  has(r, "WIDGET_ORDER_TAB -> WidgetOrder", "search tables");
  has(T.search(s, { query: "set_rel", kind: "method" }), "Widget_Order_API.Set_Released", "search methods");

  // ---------------------------------------------------------------- reports
  const R = idx.reports[names.key("WIDGET_ORDER_PRINT_REP")];
  ok(R && R.models.length === 2 && R.rdfs.length === 1 && R.schemas.length === 1 && R.layouts.length === 2, "report joined: two models, RDF, schema, two layouts", JSON.stringify(R));
  ok(idx.packages[names.key("Widget_Order_Print_RPI")] && idx.packages[names.key("Widget_Order_Print_RPI")].k === "report", "RDF package, its name from the DEFINE");

  r = T.report(s, { name: "WIDGET_ORDER_PRINT_REP" });
  has(r, "Report WIDGET_ORDER_PRINT_REP \"Widget Order Print\" - component WIDGET", "report header");
  has(r, "the customer layer has a full copy of the model, and the build uses it", "Cust copy is the one shown");
  has(r, "package: Widget_Order_Print_RPI.Report_Print  [Core] widget/source/widget/database/WidgetOrderPrint.rdf:54", "package and method line, DEFINEs substituted");
  has(r, "result table WIDGET_INFO_RPT · report view WIDGET_ORDER_PRINT_REP · LU WidgetOrder · registered by Report_SYS.Define_Report_ at :37", "result table, view, LU and registration");
  has(r, "namespace urn:ifsworld-com:widget_order_print_rep", "schema namespace");
  has(r, "the only schema file is Core's, and it lacks 2 element(s) the Cust copy has (T_CUSTOMER_REF, C_EXTRA)", "Cust elements missing from Core's schema");
  has(r, "layouts (2): WidgetOrderPrintRep.rdl \"Widget Order Print\" [Core] · CWidgetOrderPrintRep.rdl", "layouts");
  has(r, "ORDER_NO  Text(12)  M S", "mandatory single parameter");
  has(r, "PRINT_FLAG  Text(1) = 'Y'  S  \"Print (Y/N)\"", "parameter default and label");
  has(r, "WIDGET_ORDER_PRINT_REP (3): ORDER_NO, PAGE_4_REF, T_CUSTOMER_REF*", "root attributes, XML_ELEMENT_NAME override, * on Cust additions");
  has(r, "ORDER_LINES/ORDER_LINE  OrderLine (5): LINE_NO, QTY:N, ERP_NO_TEXT, TXTNOTE, C_EXTRA*", "array aggregate, kept underscores, dropped trailing underscore");
  has(r, "      NOTE  NoteBlock (1): NOTE_TEXT", "single aggregate is one element");
  has(r, "blocks the report never reaches: UnusedBlock", "unused block");
  has(r, "TITLE \"Widget Order\"", "texts");
  has(r, "WidgetOrderLine (ORDER_LINES/ORDER_LINE)", "custom-field LU with its path");
  has(r, "the Cust copy drops 1 that Core has: PRINT_DATE", "what the Cust copy drops");
  for (const nm of ["widget_order_print_rpi", "WidgetOrderPrint", "WidgetOrderPrint.report", "WidgetOrderPrintRep"]) has(T.report(s, { name: nm }), "Report WIDGET_ORDER_PRINT_REP", "report by " + nm);
  r = T.report(s, { name: path.join(FIX, "core/widget/model/widget/WidgetOrderPrint.report") });
  has(r, "ORDER_NO, PRINT_DATE:D, PAGE_4_REF", "report from a file path shows that file");
  lacks(r, "T_CUSTOMER_REF", "a Core file path does not show the Cust copy");
  r = T.report(s, { name: "WIDGET_ORDER_PRINT_REP", filter: "qty" });
  has(r, "/tns:WIDGET_ORDER_PRINT_REP_REQUEST/tns:WIDGET_ORDER_PRINT_REP/tns:ORDER_LINES/tns:ORDER_LINE/tns:QTY", "filter gives the full XPath");
  has(r, "label: /tns:WIDGET_ORDER_PRINT_REP_REQUEST/tns:WIDGET_ORDER_PRINT_REP_TRANSLATIONS/tns:ATTRIBUTE_DISPLAY_TEXTS/tns:ORDER_LINES/tns:ORDER_LINE/tns:QTY", "filter gives the label path");
  has(T.report(s, { name: "NoSuchReport" }), "No report named", "report not found");

  r = T.method(s, { name: "Widget_Order_Print_RPI.Report_Print" });
  has(r, "PROCEDURE Report_Print (\n   report_attr_    IN VARCHAR2,", "RDF method, &METHOD substituted");
  r = T.callers(s, { name: "Widget_Help_SYS.Add_Line" });
  has(r, "WidgetOrderPrint.rdf:61  in Widget_Order_Print_RPI.Report_Print", "a call inside an RDF");
  has(T.callers(s, { name: "Widget_Order_Print_RPI.Line_Text___" }), "1 call sites", "&PKG..Method is a call to the report package");
  has(T.search(s, { query: "widget order print", kind: "report" }), "WIDGET_ORDER_PRINT_REP \"Widget Order Print\"", "search reports by title");
  has(T.grep(s, { text: "ERP_NO_TEXT", in: ["rdl"] }), "WidgetOrderPrintRep.rdl:64", "grep layouts");

  r = T.layout(s, { name: "WIDGET_ORDER_PRINT_REP" });
  has(r, "has 2 layouts - name one", "a report with two layouts lists them");
  r = T.layout(s, { name: "WidgetOrderPrintRep.rdl" });
  has(r, "page 21 x 29.7 cm · margins top/right/bottom/left 1 / 1 / 1 / 1.5 cm · usable width 18.5cm", "page and usable width");
  has(r, "pages: first = first-page-head, page-body", "page sequence");
  has(r, "first-page-head field at 17cm, width 2: ends at 19cm, past the 18.5cm usable width", "field past the usable width");
  has(r, "T1 body row 2: cells span 1 of 2 columns", "short row");
  has(r, "T1.1: columns 20cm, wider than the 18.5cm it sits in", "nested table wider than its cell");
  has(r, "T1 · 2 cols = 18.5cm of 18.5 · header 1 row, body over …/ORDER_LINES/ORDER_LINE 3 rows · 1 rows with conditions", "table line");
  has(r, "prints: LINE_NO, QTY, TXTNOTE", "a cell prints its own data, not its field's");
  has(r, "breaks: body row 1 page-not-last", "page break");
  has(r, "T1.1 (in body row 3 cell 1) · 2 cols = 20cm of 18.5 · body over LINE_TEXTS/LINE_TEXT", "nested table");
  has(T.layout(s, { name: "WidgetOrderPrintRep" }), "Layout [Core] widget/server/reports/layouts/WidgetOrderPrintRep.rdl", "a layout's exact file name opens it");
  r = T.layout(s, { name: "WidgetOrderPrintRep.rdl", depth: 1 });
  lacks(r, "T1.1 (in", "depth hides nested tables");
  has(r, "(1 tables nested deeper than 1 not shown)", "and says so");
  r = T.layout(s, { name: "WidgetOrderPrintRep.rdl", filter: "erp_no" });
  has(r, "T1 body row 1 cell 2 field  :63  (its own data differs from the cell's, and the cell's is what prints)", "filter flags a field whose data the cell overrides");
  has(r, "format: number 2 decimals, grouped", "number format");
  has(T.layout(s, { name: "WidgetOrderPrintRep.rdl", filter: "txtnote" }), "visible if: tns:TXTNOTE != ''", "filter finds a row condition");
  has(T.layout(s, { name: "WIDGET_ORDER_PRINT_REP", layer: "Cust" }), "Layout [Cust] widget/server/reports/layouts/CWidgetOrderPrintRep.rdl", "layer picks the one Cust layout");
  has(T.layout(s, { name: path.join(FIX, "cust/widget/server/reports/layouts/CWidgetOrderPrintRep.rdl") }), "prints: C_EXTRA", "layout from a file path");
  has(T.layout(s, { name: "Nope" }), "No layout or report named", "layout not found");
  return { s, FIX, tmp, cfgFile };
};
