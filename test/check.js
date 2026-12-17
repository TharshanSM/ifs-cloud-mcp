"use strict";
// ifs_check against made-up workspaces laid over the fixtures' Core: one that
// should pass, one with a mistake of every kind, the environment and git
// stubbed (check.io), so no database and no repository are needed.

const fs = require("fs");
const os = require("os");
const path = require("path");
const check = require(path.resolve(__dirname, "../lib/source/check"));

const DB = "widget/source/widget/database/";
const MODEL = "widget/model/widget/";

function put(root, rel, text) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text.replace(/^\n/, ""));
}

const GOOD_PLSQL = `
-----------------------------------------------------------------------------
--  Logical unit: WidgetOrder (customer layer)
-----------------------------------------------------------------------------

PROCEDURE C_Check_Customer___ (
   customer_id_ IN VARCHAR2 )
IS
   total_ NUMBER;
   label_ VARCHAR2(100);
BEGIN
   total_ := Widget_Order_API.Get_Total(order_no_ => customer_id_, currency_ => 'USD');
   label_ := Widget_Tools_API.Make_Label(customer_id_);
   IF Widget_Order_API.Get_Customer_Id(customer_id_) IS NULL THEN
      Widget_Order_API.Set_Released__(customer_id_);
   END IF;
END C_Check_Customer___;

@Override
PROCEDURE Check_Insert___ (
   newrec_ IN OUT widget_order_tab%ROWTYPE,
   indrec_ IN OUT Indicator_Rec,
   attr_   IN OUT VARCHAR2 )
IS
BEGIN
   super(newrec_, indrec_, attr_);
   C_Check_Customer___(newrec_.customer_id);
END Check_Insert___;

@Overtake Core
PROCEDURE Set_Released (
   order_no_ IN VARCHAR2 )
IS
BEGIN
   $SEARCH
   Widget_Help_SYS.Add_Line(order_no_, 'released');
   $APPEND
   Widget_Help_SYS.Add_Line(order_no_, 'checked');
   $END
END Set_Released;

@Overtake Core
FUNCTION Get_Total (
   order_no_ IN VARCHAR2,
   currency_ IN VARCHAR2 DEFAULT NULL ) RETURN NUMBER
IS
BEGIN
   $PREPEND
   IF order_no_ IS NULL THEN
      RETURN 0;
   END IF;
   $SEARCH
   RETURN 2;
   $END
END Get_Total;
`;

const GOOD_VIEWS = `
-------------------- PUBLIC VIEW DEFINITIONS --------------------------------

@Overtake Core
@RmcomAccessCheck WidgetOrder(order_no)
VIEW Widget_Order_Lov IS
   Prompt = 'Widget Order'
SELECT order_no, customer_id, Widget_Order_API.Get_Total(order_no) total
FROM   widget_order_tab;

VIEW C_Widget_Order_Open IS
   Prompt = 'Open Widget Order'
SELECT order_no
FROM   widget_order_tab
WHERE  rowstate = 'Planned';
`;

const GOOD_OVERRIDE_VIEW = `
@Override
VIEW Widget_Order_Lov IS
SELECT c_note
FROM   widget_order_tab;
`;

const GOOD_PROJECTION = `
projection WidgetOrderHandling;
component WIDGET;
layer Cust;
description "Enter and release widget orders";
category Users;

include fragment WidgetLovSelector;

@Override
entity WidgetOrder {
   attribute CNote Text;
   @Override
   action Recalc {
      parameter Qty Number;
   }
}

@Override
function WidgetSearch Text {
   parameter Q Text;
}

action CReleaseChecked Text {
   parameter Site Text;
}
`;

const GOOD_ENTITY = `
<?xml version="1.0" encoding="UTF-8"?>
<ENTITY xmlns="urn:ifsworld-com:schemas:entity_entity">
   <NAME>WidgetOrder</NAME>
   <COMPONENT>WIDGET</COMPONENT>
   <LAYER>Cust</LAYER>
   <ATTRIBUTES>
      <ATTRIBUTE>
         <NAME>CNote</NAME>
         <IS_PUBLIC>1</IS_PUBLIC>
         <DATATYPE>TEXT</DATATYPE>
         <LENGTH>200</LENGTH>
      </ATTRIBUTE>
      <ATTRIBUTE>
         <NAME>CPriority</NAME>
         <DATATYPE>ENUMERATION</DATATYPE>
         <ENUMERATION_NAME>WidgetPriority</ENUMERATION_NAME>
      </ATTRIBUTE>
   </ATTRIBUTES>
</ENTITY>
`;

const BAD_PLSQL = `
@Override
PROCEDURE No_Such_Method (
   order_no_ IN VARCHAR2 )
IS
BEGIN
   super(order_no_);
END No_Such_Method;

@Override
PROCEDURE Set_Released (
   order_no_ IN VARCHAR2,
   site_     IN VARCHAR2 )
IS
BEGIN
   super(order_no_);
END Set_Released;

@Overtake Core
FUNCTION Get_Total (
   order_no_ IN VARCHAR2 ) RETURN NUMBER
IS
BEGIN
   $SEARCH
   RETURN 99;
   $REPLACE
   RETURN 3;
   $END
END Get_Total;

@Overtake Core
PROCEDURE Release_Blocked__(
   order_no_ IN VARCHAR2 )
IS
BEGIN
   $SEARCH
   Widget_Order_API.Set_Released(order_no_);
   $END
END Release_Blocked__;

PROCEDURE Refresh IS
   n_ NUMBER;
BEGIN
   n_ := Widget_Order_API.Get_Total(order_no_ => NULL, currency_ => NULL, site_ => NULL);
   Widget_Help_SYS.Remove_Line('x');
   Widget_Order_API.C_Mystery('x');
   Widget_Order_API.C_Mystery('y');
END Refresh;

@Override
PROCEDURE Check_Insert___ (
   newrec_ IN OUT widget_order_tab%ROWTYPE,
   indrec_ IN OUT Indicator_Rec,
   attr_   IN OUT VARCHAR2 )
IS
BEGIN
   NULL;
END Check_Insert___;
`;

const BAD_VIEWS = `
@Overtake Core
VIEW Widget_Order_Lov IS
   Prompt = 'Widget Order'
SELECT order_no, Widget_Order_API.Get_Total(order_no) total
FROM   widget_order_tab;
`;

const BAD_BARE_VIEW = `
VIEW Widget_Order_Lov IS
SELECT order_no FROM widget_order_tab;
`;

const BAD_PROJECTION = `
projection WidgetOrderHandling;
component WIDGET;
layer Cust;

include fragment WidgetNoSuchSelector;

@Override
entity WidgetOrder {
   @Override
   action NoSuchAction {
      parameter Qty Number;
   }
}

@Override
query CNoSuchQuery {
   from = "widget_order_lov";
}

@Override
action NoSuchTopAction Text;
`;

const BAD_ENTITY = `
<?xml version="1.0" encoding="UTF-8"?>
<ENTITY xmlns="urn:ifsworld-com:schemas:entity_entity">
   <NAME>WidgetOrder</NAME>
   <COMPONENT>WIDGET</COMPONENT>
   <LAYER>Cust</LAYER>
   <ATTRIBUTES>
      <ATTRIBUTE>
         <NAME>CKind</NAME>
         <DATATYPE>ENUMERATION</DATATYPE>
         <ENUMERATION_NAME>CNoSuchEnum</ENUMERATION_NAME>
      </ATTRIBUTE>
   </ATTRIBUTES>
   <ASSOCIATIONS>
      <ASSOCIATION>
         <NAME>CDepotRef</NAME>
         <TO_ENTITY>CNoSuchEntity</TO_ENTITY>
      </ASSOCIATION>
   </ASSOCIATIONS>
</ENTITY>
`;

// A customer-layer overlay of Core's WidgetOrder client, with a fragment of
// its own whose command calls an action only the including client's
// projection has (so it is fine there, though not on its own).
const GOOD_CLIENT = `
client WidgetOrder;
component WIDGET;
layer Cust;
projection WidgetOrderHandling;
include fragment CWidgetNotes;

@Override
page Form using WidgetOrderSet {
   group CWidgetNoteGroup bind WidgetOrderSelector;
   list CWidgetNoteList;
   command CCheckCommand;
}

@Override
group WidgetOrderGroup for WidgetOrder {
   field CNote;
   field CustomerIdRef.Name;
}

command CCheckCommand for WidgetOrder {
   label = "Check";
   enabled = [CNote != null];
   execute {
      call Recalc(Qty);
      call CReleaseChecked(OrderNo);
      call SetReleased();
      dialog CNoteDialog(CNote) {
         when OK {
            exit;
         }
      }
   }
}

dialog CNoteDialog for WidgetOrder {
   label = "Note";
   group CWidgetNoteGroup;
   commandgroup ButtonCmdGroup {
      command Ok;
      command Cancel;
   }
}

list CWidgetNoteList for WidgetOrder {
   field OrderNo;
   field CNote;
   lov CustomerIdRef with ReferenceWidgetCustomerSelector;
   badge Objstate;
   command CCheckCommand;
   command CNoteCheckCommand;
   command BulkSetReleased;
}
`;

const GOOD_FRAGMENT = `
fragment CWidgetNotes;
component WIDGET;
layer Cust;
description "Widget order notes";

----------------------------- CLIENT FRAGMENTS ------------------------------
group CWidgetNoteGroup for WidgetOrder {
   label = "Notes";
   field CNote;
}

command CNoteCheckCommand for WidgetOrder {
   execute {
      call CReleaseChecked(OrderNo);
   }
}

--------------------------- PROJECTION FRAGMENTS ----------------------------
function CNoteCount Number {
   parameter OrderNo Text;
}
`;

const BAD_CLIENT = `
client WidgetOrder;
component WIDGET;
layer Cust;
projection WidgetOrderHandling;
include fragment CNoSuchFragment;
include fragment CBadNotes;

navigator {
   entry CWidgetEntry parent WidgetNavigator.Orders at index 200 {
      page CNoSuchPage;
   }
}

@Override
group CNoSuchGroup for WidgetOrder {
   field OrderNo;
}

@Override
page Form using WidgetOrderSet {
   list CNoSuchList;
   command CCheckCommand;
}

list CBadList for CNoSuchEntity {
   field OrderNo;
}

page CBadPage using CNoSuchSet {
   label = "Bad";
}

command CCheckCommand for WidgetOrder clone CNoSuchCommand {
   execute {
      call CNoSuchAction(OrderNo);
      assistant CNoSuchAssistant(OrderNo);
   }
}

group CBadGroup for WidgetOrder {
   field CNoSuchAttr;
   lov CNoSuchRef with CNoSuchSelector;
   field CustomerIdRef.CNoSuchName;
   field CNoRef.Name;
}
`;

const BAD_FRAGMENT = `
fragment CBadNotes;
component WIDGET;
layer Cust;

----------------------------- CLIENT FRAGMENTS ------------------------------
group CBadNoteGroup for WidgetOrder {
   field CNoSuchNote;
}

--------------------------- PROJECTION FRAGMENTS ----------------------------
`;

const BAD_BOARD_CLIENT = `
client CWidgetBoard;
component WIDGET;
layer Cust;
projection CNoSuchHandling;
`;

module.exports = async function (ok, has, lacks, s) {
  const saved = Object.assign({}, check.io);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ifs-cloud-mcp-check-"));
  try {
    // ------------------------------------------------------------ units
    const sb = check.searchBlocks(["BEGIN", "   $PREPEND", "   x := 1;", "   $SEARCH", "   y := 2;", "   $END", "   $SEARCH", "   $IF Component_Proj_SYS.INSTALLED $THEN", "   z := 3;", "   $END", "   $REPLACE", "   z := 4;", "   $END", "END;"], 10);
    ok(sb.length === 2 && sb[0].how === "PREPEND" && sb[0].search.join().trim() === "y := 2;" && sb[0].line === 11, "searchBlocks: $PREPEND before its $SEARCH", JSON.stringify(sb));
    ok(sb[1].how === "REPLACE" && sb[1].search.length === 3 && !sb[1].open, "searchBlocks: an $IF … $END inside a block is nested", JSON.stringify(sb[1]));
    const res = check.checkSearches(check.searchBlocks(["$SEARCH", "a := 1;", "$END", "$APPEND", "b;", "$END", "$SEARCH", "q := 9;", "$APPEND", "c;"], 1), "BEGIN\n  a := 1;\nEND;", "Core's X");
    ok(res.length === 3 && /has no \$REPLACE, \$APPEND or \$PREPEND/.test(res[0].text) && /has \$APPEND but no \$SEARCH/.test(res[1].text) && /has no \$END/.test(res[2].text) && res.every((x) => x.sev === "PROBLEM"), "checkSearches: a block without its other half, or without $END", JSON.stringify(res));
    const twice = check.checkSearches(check.searchBlocks(["$SEARCH", "a := 1;", "a := 1;", "$APPEND", "b;", "$END"], 1), "a := 1;\nx;\na := 1;", "Core's X");
    ok(twice[0].sev === "PROBLEM" && /not in Core's X.*Every line is in Core/.test(twice[0].text), "checkSearches: lines in Core but not together", JSON.stringify(twice));
    const many = check.checkSearches(check.searchBlocks(["$SEARCH", "a := 1;", "$REPLACE", "b;", "$END"], 1), "a := 1;\na := 1;", "Core's X");
    ok(many[0].sev === "WARN" && /matches 2 places/.test(many[0].text), "checkSearches: a search found twice", JSON.stringify(many));
    const ps = check.paramsOf(["FUNCTION F (", "   a_ IN VARCHAR2,", "   b_ IN NUMBER DEFAULT NULL ) RETURN NUMBER"]);
    ok(JSON.stringify(ps) === '[{"name":"a_","opt":false},{"name":"b_","opt":true}]', "paramsOf", JSON.stringify(ps));
    ok(JSON.stringify(check.paramsOf(["PROCEDURE Refresh IS"])) === "[]" && JSON.stringify(check.paramsOf(["FUNCTION F RETURN VARCHAR2 IS"])) === "[]", "paramsOf: no parameters");
    ok(check.fits(ps, ["1"]) && check.fits(ps, ["1", "2"]) && check.fits(ps, ["b_ => 2", "a_ => 1"]) && check.fits(ps, ["1", "b_ => 2"]), "fits: positional, named, mixed");
    ok(!check.fits(ps, []) && !check.fits(ps, ["1", "2", "3"]) && !check.fits(ps, ["c_ => 1"]) && !check.fits(ps, ["a_ => 1", "2"]) && !check.fits(ps, ["1", "a_ => 1"]), "fits: missing, too many, unknown name, positional after named, twice");
    ok(check.blankCode("x := 'a -- b'; -- c\n/* d */ y;") === "x := '      ';     \n        y;", "blankCode keeps positions", JSON.stringify(check.blankCode("x := 'a -- b'; -- c\n/* d */ y;")));
    ok(JSON.stringify(check.diff(["a", "b", "c"], ["a", "x", "c"])) === '[["=",0,0],["-",1],["+",1],["=",2,2]]', "diff", JSON.stringify(check.diff(["a", "b", "c"], ["a", "x", "c"])));
    const vs = check.viewsIn("@Overtake Core\n-- note\n@SecurityCheck A.B(c)\nVIEW V1 IS\nSELECT 1\nFROM dual;\nVIEW V2 IS SELECT ';' x FROM dual;");
    ok(vs.length === 2 && vs[0].ann.join("|") === "@Overtake Core|@SecurityCheck A.B(c)" && vs[0].end === 5 && vs[1].end === 6, "viewsIn: annotations past comments; the end is the first ; outside a string", JSON.stringify(vs.map((v) => [v.ann, v.end])));

    // ------------------------------------------------------------ the index
    ok(s.idx.packages.widgettoolsapi && s.idx.packages.widgettoolsapi.n === "Widget_Tools_API" && s.idx.packages.widgettoolsapi.k === "utility", "a utility without DB_PACKAGE_NAME is <Name>_API", JSON.stringify(s.idx.packages.widgettoolsapi && s.idx.packages.widgettoolsapi.n));
    ok(s.idx.packages.widgethelpsys && !s.idx.packages.widgethelpapi, "a utility with DB_PACKAGE_NAME keeps it");

    // ------------------------------------------------------------ a solution that passes
    const good = path.join(tmp, "good");
    put(good, DB + "WidgetOrder-Cust.plsql", GOOD_PLSQL);
    put(good, DB + "WidgetOrder-Cust.views", GOOD_VIEWS);
    put(good, DB + "WidgetExtra-Cust.views", GOOD_OVERRIDE_VIEW);
    put(good, MODEL + "WidgetOrderHandling-Cust.projection", GOOD_PROJECTION);
    put(good, MODEL + "WidgetOrder-Cust.entity", GOOD_ENTITY);
    put(good, "widget/notes.txt", "not checked");
    let r = await check.run(s, { path: good }, null);
    has(r, "5 files, 0 problems, 0 warnings.", "good: nothing wrong");
    has(r, "Files in " + good.split(path.sep).join("/") + " checked against test Core", "good: no git, so every file as it is");
    has(r, "Check_Insert___ :19 @Override - Core has it (Core widget/source/widget/database/WidgetOrder.plsql:18)", "good: @Override found in Core");
    has(r, "Set_Released :30 @Overtake with 1 $SEARCH block:", "good: overtake with a search block");
    has(r, "$SEARCH block at :34 (1 line, APPEND) is found in Core's Set_Released", "good: $SEARCH … $APPEND found");
    has(r, "$SEARCH block at :47 (1 line, PREPEND) is found in Core's Get_Total (Core widget/source/widget/database/WidgetOrder.plsql:71)", "good: $PREPEND … $SEARCH found in the overload with the same parameters");
    has(r, "1 method of the solution's own", "good: own method counted");
    has(r, "6 calls to methods that exist, with arguments they take", "good: named arguments, a utility's _API, a generated getter and a state event are fine");
    has(r, "VIEW Widget_Order_Lov :5 @Overtake - Core's is Core widget/source/widget/database/WidgetOrder.views:10; keeps Core's 1 annotation", "good: overtaken view keeps the annotation");
    has(r, "a full copy; against Core's: 1 Core line not in the copy, 1 line added (comments and spacing aside)\n        - Core :12  SELECT order_no, Widget_Order_API.Get_Total(order_no) total\n        + Cust :7  SELECT order_no, customer_id,", "good: full copy compared line by line");
    has(r, "VIEW C_Widget_Order_Open :10 - a view of the solution's own", "good: own view");
    has(r, "VIEW Widget_Order_Lov :2 @Override - Core's is Core widget/source/widget/database/WidgetOrder.views:10; an @Override adds to it and keeps Core's annotations", "good: an @Override view keeps Core's annotations");
    has(r, "projection WidgetOrderHandling - an overlay of Core's", "good: projection overlay");
    has(r, "2 @Overrides with a target to lay over", "good: entity block and a fragment's function");
    has(r, "entity WidgetOrder - a customer-layer overlay of Core's", "good: entity overlay");
    has(r, "After deploying, run it again with env", "good: says what to do next");
    lacks(r, "notes.txt", "good: other files are not listed");

    // ------------------------------------------------------------ one file
    r = await check.run(s, { path: path.join(good, DB, "WidgetExtra-Cust.views") }, null);
    has(r, "1 file, 0 problems", "one file is checked as it is");

    // ------------------------------------------------------------ a solution with mistakes
    const bad = path.join(tmp, "bad");
    put(bad, DB + "WidgetOrder-Cust.plsql", BAD_PLSQL);
    put(bad, DB + "WidgetOrder-Cust.views", BAD_VIEWS);
    put(bad, DB + "WidgetMore-Cust.views", BAD_BARE_VIEW);
    put(bad, MODEL + "WidgetOrderHandling-Cust.projection", BAD_PROJECTION);
    put(bad, MODEL + "WidgetOrder-Cust.entity", BAD_ENTITY);
    fs.copyFileSync(path.join(__dirname, "fixtures/core/widget/deploy.ini"), path.join(bad, "widget/deploy.ini"));
    r = await check.run(s, { path: bad, files: "all" }, null);
    has(r, "6 files, 13 problems, 5 warnings.", "bad: the count", r);
    has(r, "No_Such_Method :2 @Override - Core's Widget_Order_API has no No_Such_Method, so there is nothing to override", "bad: override of nothing");
    has(r, "Set_Released :10 @Override - its parameters (order_no_, site_) match no Core overload: (order_no_) Core widget/source/widget/database/WidgetOrder.plsql:53", "bad: parameters changed");
    has(r, "$SEARCH block at :23 is not in Core's Get_Total (Core widget/source/widget/database/WidgetOrder.plsql:62) - the code generator fails on it. Lines Core no longer has: \"RETURN 99;\"", "bad: search text not in Core");
    has(r, "PROBLEM Release_Blocked__ :31 @Overtake with 1 $SEARCH block:\n        PROBLEM $SEARCH block at :35 has no $REPLACE, $APPEND or $PREPEND before its $END", "bad: search without what to do");
    has(r, "Refresh :40 - Core has Refresh with these parameters (Core widget/source/widget/database/WidgetOrder.plsql:79): a customer-layer method of the same name needs @Override or @Overtake Core", "bad: a Core method without annotation");
    has(r, "Check_Insert___ :50 @Override - Core has it (Core widget/source/widget/database/WidgetOrder.plsql:18); it does not call super(...), so Core's logic does not run", "bad: override without super");
    has(r, "Widget_Order_API.Get_Total at :43 - called with 3 arguments (named: order_no_, currency_, site_) - no overload takes them", "bad: no overload takes the arguments");
    has(r, "PROBLEM Widget_Help_SYS.Remove_Line at :44 - Widget_Help_SYS has no Remove_Line in the source", "bad: a utility method that is not there");
    has(r, "WARN    Widget_Order_API.C_Mystery at :45, :46 - Widget_Order_API has no C_Mystery - not in the source or the model", "bad: an entity's method the source cannot settle, once for both lines");
    has(r, "VIEW Widget_Order_Lov :2 @Overtake - Core's is Core widget/source/widget/database/WidgetOrder.views:10; the copy drops Core's @RmcomAccessCheck WidgetOrder(order_no) - the view loses that check (row-level security)", "bad: overtaken view drops the annotation");
    has(r, "VIEW Widget_Order_Lov :1 - Core has this view (Core widget/source/widget/database/WidgetOrder.views:10): the customer layer needs @Overtake Core or @Override above it", "bad: Core's view without annotation");
    has(r, "@Override action WidgetOrder.NoSuchAction :10 - the entity WidgetOrder it lays over has no NoSuchAction", "bad: override of an action the entity block lacks");
    has(r, "@Override query CNoSuchQuery :16 - no query CNoSuchQuery in Core's WidgetOrderHandling, the fragments it includes", "bad: override of a query nobody has");
    has(r, "@Override action NoSuchTopAction :21 - no action NoSuchTopAction in Core's WidgetOrderHandling or the fragments it includes", "bad: override of an action nobody has");
    has(r, "include fragment WidgetNoSuchSelector - no such fragment in the release or this workspace", "bad: missing fragment");
    has(r, "WARN    attribute CKind uses enumeration CNoSuchEnum - in neither the release nor this workspace", "bad: unknown enumeration");
    has(r, "WARN    association CDepotRef points to entity CNoSuchEntity - in neither", "bad: unknown entity");
    has(r, "identical to Core's widget/deploy.ini - it changes nothing (no added component dependency)", "bad: a deploy.ini that changes nothing");
    has(r, "4 calls could not be settled from the source (generated methods): run again with env", "bad: says env would settle them");

    // ------------------------------------------------------------ with env (the database stubbed)
    const queries = [];
    const now = new Date(Date.now() - 3600 * 1000).toISOString().replace("T", " ").slice(0, 19);
    check.io.query = async (hub, env, sql) => {
      queries.push(sql);
      if (/all_procedures/.test(sql)) return { head: "TEST", rows: [{ OBJECT_NAME: "WIDGET_ORDER_API", PROCEDURE_NAME: "C_MYSTERY" }] };
      if (/object_type = 'PACKAGE' AND/.test(sql)) return { head: "TEST", rows: [{ OBJECT_NAME: "C_NO_SUCH_ENUM_API" }] };
      if (/all_errors/.test(sql)) return { head: "TEST", rows: [{ NAME: "WIDGET_ORDER_API", TYPE: "PACKAGE BODY", LINE: "12", POSITION: "4", TEXT: "PLS-00201: identifier 'X' must be declared" }] };
      if (/all_objects/.test(sql)) return { head: "DEV (as TESTER):", rows: [
        { OWNER: "IFSAPP", OBJECT_NAME: "WIDGET_ORDER_API", OBJECT_TYPE: "PACKAGE", STATUS: "VALID", DDL: "2026-01-01 10:00:00", DB_NOW: now },
        { OWNER: "IFSAPP", OBJECT_NAME: "WIDGET_ORDER_API", OBJECT_TYPE: "PACKAGE BODY", STATUS: "INVALID", DDL: "2026-01-01 10:00:00", DB_NOW: now },
        { OWNER: "IFSAPP", OBJECT_NAME: "WIDGET_ORDER_LOV", OBJECT_TYPE: "VIEW", STATUS: "VALID", DDL: now, DB_NOW: now },
      ] };
      throw new Error("unexpected query " + sql);
    };
    r = await check.run(s, { path: bad, files: "all", env: "DEV" }, {});
    ok(queries.length === 4, "env: four queries (methods, packages, objects, errors)", queries.length);
    ok(/\('WIDGET_ORDER_API', 'C_MYSTERY'\)/.test(queries[0]) && /\('WIDGET_HELP_SYS', 'REMOVE_LINE'\)/.test(queries[0]), "env: the unsettled methods are looked up", queries[0]);
    has(r, "ok      Widget_Order_API.C_Mystery at :45, :46 - not in the source here, but DEV has the method (generated)", "env: a generated method is settled");
    has(r, "PROBLEM Widget_Help_SYS.Remove_Line at :44 - not in the source, and DEV has no such method either", "env: a missing method stays a problem");
    has(r, "ok      attribute CKind uses enumeration CNoSuchEnum - not in the source here, but DEV has the package C_NO_SUCH_ENUM_API", "env: another component's enumeration is there");
    has(r, "PROBLEM association CDepotRef points to entity CNoSuchEntity - not in the source, and DEV has no such package C_NO_SUCH_ENTITY_API either", "env: an entity nobody has");
    has(r, "6 files, 14 problems, 2 warnings.", "env: the count after the database settled four");
    has(r, "DEV (as TESTER): what the environment has (3 objects; times are this PC's):", "env: the objects found");
    has(r, "VALID    WIDGET_ORDER_API package compiled ", "env: valid package");
    has(r, "DEV runs an older version; deploy it again", "env: the file was saved after the compile");
    has(r, "INVALID  WIDGET_ORDER_API package body", "env: invalid body");
    has(r, "line 12:4  PLS-00201: identifier 'X' must be declared", "env: its compile error");
    has(r, "MISSING  WIDGET_ORDER_HANDLING_SVC package - not in DEV: not deployed yet (from widget/model/widget/WidgetOrderHandling-Cust.projection)", "env: the projection's package is not deployed");
    has(r, "VALID    WIDGET_ORDER_LOV view compiled ", "env: the view");
    check.io.query = async () => { throw new Error("ORA-20113: locked"); };
    r = await check.run(s, { path: good, env: "DEV" }, {});
    has(r, "Could not read DEV: ORA-20113: locked", "env: a failed query is said, the source check still shows");
    has(r, "0 problems", "env: the source check is not lost");
    check.io.query = saved.query;

    // ------------------------------------------------------------ changed files (git stubbed)
    const proj = path.join(tmp, "C_ORDER_FIX-Test");
    const ws = path.join(proj, "workspace");
    fs.mkdirSync(path.join(ws, ".git"), { recursive: true });
    put(ws, DB + "WidgetOrder-Cust.plsql", GOOD_PLSQL);
    put(ws, MODEL + "WidgetOrder-Cust.entity", GOOD_ENTITY);
    fs.copyFileSync(path.join(__dirname, "fixtures/core/widget/deploy.ini"), path.join(ws, "widget/deploy.ini"));
    const gitCalls = [];
    let status = " M " + DB + "WidgetOrder-Cust.plsql\0?? widget/deploy.ini\0 D " + DB + "WidgetOld-Cust.plsql\0";
    check.io.git = (root, args) => {
      gitCalls.push([root, args.join(" ")]);
      if (args[0] === "status") return status;
      if (args[0] === "diff") return "M\0" + MODEL + "WidgetOrder-Cust.entity\0A\0" + DB + "WidgetOrder-Cust.plsql\0";
      throw new Error("unexpected git " + args.join(" "));
    };
    r = await check.run(s, { path: proj }, null);
    ok(gitCalls.length === 1 && gitCalls[0][0] === ws && gitCalls[0][1] === "status --porcelain=v1 -z --untracked-files=all --no-renames", "git: the project folder means its workspace; one status call", JSON.stringify(gitCalls));
    has(r, "Changes in " + ws.split(path.sep).join("/") + " checked against test Core", "git: changed files");
    has(r, DB + "WidgetOrder-Cust.plsql  (changed, not committed)", "git: modified");
    has(r, "widget/deploy.ini  (new, not committed)", "git: untracked");
    has(r, DB + "WidgetOld-Cust.plsql  (deleted)\n  note    deleted - nothing to check", "git: deleted");
    lacks(r, "WidgetOrder-Cust.entity", "git: an unchanged file is left out");
    gitCalls.length = 0;
    r = await check.run(s, { path: path.join(ws, "widget"), since: "origin/master" }, null);
    ok(gitCalls[0][1] === "diff --name-status -z --no-renames origin/master -- widget" && /-- widget$/.test(gitCalls[1][1]), "git: since adds a diff; a folder limits both", JSON.stringify(gitCalls));
    has(r, MODEL + "WidgetOrder-Cust.entity  (changed since origin/master)", "git: committed since the ref");
    has(r, DB + "WidgetOrder-Cust.plsql  (changed, not committed)", "git: the working tree wins over the diff");
    let err = await check.run(s, { path: ws, since: "main; rm -rf x" }, null).catch((e) => e.message);
    has(String(err), "since must be a git ref", "git: since is checked before git runs");
    status = "";
    r = await check.run(s, { path: ws }, null);
    has(r, "No changes in " + ws.split(path.sep).join("/") + " (git status). To check files as they are, pass files: \"all\"", "git: nothing changed");
    check.io.git = () => { const e = new Error("fail"); e.stderr = "fatal: not a git repository"; throw e; };
    err = await check.run(s, { path: ws }, null).catch((e) => e.message);
    has(String(err), "git could not list the changes in " + ws + ": fatal: not a git repository", "git: its error is passed on");
    err = await check.run(s, { path: path.join(tmp, "nope") }, null).catch((e) => e.message);
    has(String(err), "No such file or folder", "a path that is not there");
    err = await check.run(s, {}, null).catch((e) => e.message);
    has(String(err), "path is required", "path is required");

    // ------------------------------------------------------------ clients
    // A repository (so the workspace's projection, entity and fragment are read).
    const cgood = path.join(tmp, "cgood");
    fs.mkdirSync(path.join(cgood, ".git"), { recursive: true });
    put(cgood, MODEL + "WidgetOrderHandling-Cust.projection", GOOD_PROJECTION);
    put(cgood, MODEL + "WidgetOrder-Cust.entity", GOOD_ENTITY);
    put(cgood, MODEL + "WidgetOrder-Cust.client", GOOD_CLIENT);
    put(cgood, MODEL + "CWidgetNotes.fragment", GOOD_FRAGMENT);
    r = await check.run(s, { path: cgood, files: "all" }, null);
    if (process.env.SHOW_CLIENT_CHECK) console.log(r);
    has(r, "4 files, 0 problems, 0 warnings.", "client good: nothing wrong", r);
    has(r, "ok      client WidgetOrder - an overlay of Core's, projection WidgetOrderHandling - 5 definitions: 6 fields, 9 placements, 3 calls checked, 2 @Overrides with a Core target",
      "client good: overrides of Core's page and group; the workspace's attribute and action; a state event's action and Bulk command; built-in Ok/Cancel; a generated Reference selector");
    has(r, "ok      its client part - 2 definitions: 1 field, 0 placements, 1 call checked (also inside 1 client that includes it)", "client good: a new fragment checked inside the workspace client that includes it");
    const cbad = path.join(tmp, "cbad");
    fs.mkdirSync(path.join(cbad, ".git"), { recursive: true });
    put(cbad, MODEL + "WidgetOrder-Cust.client", BAD_CLIENT);
    put(cbad, MODEL + "CBadNotes.fragment", BAD_FRAGMENT);
    put(cbad, MODEL + "CWidgetBoard.client", BAD_BOARD_CLIENT);
    r = await check.run(s, { path: cbad, files: "all" }, null);
    if (process.env.SHOW_CLIENT_CHECK) console.log(r);
    has(r, "3 files, 16 problems, 0 warnings.", "client bad: the count", r);
    for (const [line, what] of [
      ["include fragment CNoSuchFragment :5 - no such fragment in the release or this workspace", "a missing fragment"],
      ["group CNoSuchGroup :15 @Override - Core's client WidgetOrder, the fragments it includes have no group CNoSuchGroup to lay over", "an override of nothing"],
      ["page Form :20 places list CNoSuchList :21 - no list of that name in this file, the fragments it includes or Core's client", "a placement of nothing"],
      ["list CBadList :25 - for CNoSuchEntity: no entity, query, virtual or structure of that name", "for an unknown entity"],
      ["page CBadPage :29 - using CNoSuchSet: the projection has no entity set (or function) of that name", "using an unknown entity set"],
      ["command CCheckCommand :33 - clone of CNoSuchCommand, which is not a command here", "a clone of nothing"],
      ["command CCheckCommand :33 opens assistant CNoSuchAssistant :36 - no assistant of that name", "an assistant that is not there"],
      ["command CCheckCommand :33 calls CNoSuchAction :35 - the projection has no action or function CNoSuchAction (unbound, or bound to WidgetOrder)", "a call to nothing"],
      ["group CBadGroup :40 - lov CNoSuchRef :42 uses CNoSuchSelector, which is not a selector or list here", "a lov's unknown selector"],
      ["group CBadGroup :40 - field CNoSuchAttr :41 - WidgetOrder has no attribute CNoSuchAttr in the projection or its model", "an unknown attribute"],
      ["group CBadGroup :40 - lov CNoSuchRef :42 - WidgetOrder has no reference CNoSuchRef in the projection or its model", "a lov without a reference"],
      ["group CBadGroup :40 - field CustomerIdRef.CNoSuchName :43 - WidgetCustomer (through CustomerIdRef) has no attribute CNoSuchName", "an unknown attribute through a reference"],
      ["group CBadGroup :40 - field CNoRef.Name :44 - WidgetOrder has no reference CNoRef", "a path through an unknown reference"],
      ["navigator entry CWidgetEntry :9 opens page CNoSuchPage, which this client does not define", "a navigator entry to nothing"],
      ["client CWidgetBoard uses projection CNoSuchHandling, which is in neither the release nor this workspace", "an unknown projection"],
    ]) has(r, "PROBLEM " + line, "client bad: " + what);
    has(r, "ok      its client part - 1 definition: 1 field, 0 placements, 0 calls checked (also inside 1 client that includes it)\n  PROBLEM group CBadNoteGroup :6 - field CNoSuchNote :7 - WidgetOrder has no attribute CNoSuchNote", "client bad: a fragment's mistake that every includer has");
  } finally {
    Object.assign(check.io, saved);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
};
