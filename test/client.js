"use strict";
// The Marble client parser (lib/client.js), the projection details the
// client checks need (lib/marble.js) and ifs_client, on made-up fixtures.

const fs = require("fs");
const path = require("path");
const C = require(path.resolve(__dirname, "../lib/source/client"));
const marble = require(path.resolve(__dirname, "../lib/source/marble"));
const CT = require(path.resolve(__dirname, "../lib/source/client-tools"));

module.exports = function (ok, has, lacks, s, FIX) {
  // ------------------------------------------------------------ the scanner
  const cl = C.clean('a "x -- y { \\" }" -- c {\nb // d {\n/* e\n { */ f "g\nh" i');
  ok(cl === 'a "             "       \nb       \n    \n      f " \n " i',"clean: comments out, strings blanked, newlines kept", JSON.stringify(cl));
  const p = C.parseClient(fs.readFileSync(path.join(FIX, "core/widget/model/widget/WidgetOrder.client"), "utf8"), false);
  ok(p.header.client === "WidgetOrder" && p.header.projection === "WidgetOrderHandling" && p.header.layer === "Core", "parseClient: header", JSON.stringify(p.header));
  ok(p.includes.map((i) => i.name).join() === "WidgetLovSelector", "parseClient: includes");
  ok(p.navigator.length === 1 && p.navigator[0].parent === "WidgetNavigator.Orders" && p.navigator[0].index === 100 && p.navigator[0].target.name === "Form" && p.navigator[0].label === "Widget Orders", "parseClient: navigator entry", JSON.stringify(p.navigator));
  ok(p.defs.map((d) => d.kind + " " + d.name).join() === "page Form,command ReleaseCommand,selector WidgetOrderSelector,group WidgetOrderGroup,list WidgetOrderLineList,assistant WidgetReleaseAssistant",
    "parseClient: definitions, past braces in comments and a two-line string", p.defs.map((d) => d.kind + " " + d.name).join());
  const page = p.defs[0];
  ok(page.using === "WidgetOrderSet" && page.label === "Widget Order" && page.line === 16, "parseClient: page using, label, line", JSON.stringify([page.using, page.label, page.line]));
  let r = C.refsOf(page);
  ok(r.places.map((x) => x.kind + " " + x.name).join() === "selector WidgetOrderSelector,group WidgetOrderGroup,list WidgetOrderLineList,command ReleaseCommand,command SetReleased", "refsOf: placements", r.places.map((x) => x.kind + " " + x.name).join());
  const lp = r.places.find((x) => x.kind === "list");
  ok(lp.args.join() === "OrderLinesArray" && lp.bind === "WidgetOrderSelector" && lp.line === 20, "refsOf: a placement's binding and bind", JSON.stringify(lp));
  r = C.refsOf(p.defs[1]);
  ok(r.calls.length === 1 && r.calls[0].op === "Recalc" && r.calls[0].args.join() === "Qty" && r.calls[0].line === 31, "refsOf: call with arguments", JSON.stringify(r.calls));
  ok(r.opens.length === 1 && r.opens[0].kind === "assistant" && r.opens[0].name === "WidgetReleaseAssistant", "refsOf: an assistant opened", JSON.stringify(r.opens));
  r = C.refsOf(p.defs[3]);
  ok(r.fields.map((f) => f.kind + " " + f.path).join() === "field OrderNo,lov CustomerIdRef,field CustomerIdRef.Name,field Priority", "refsOf: fields and a reference path", r.fields.map((f) => f.kind + " " + f.path).join());
  ok(r.withs.length === 1 && r.withs[0].name === "ReferenceWidgetCustomerSelector" && r.withs[0].field === "CustomerIdRef", "refsOf: lov … with", JSON.stringify(r.withs));
  r = C.refsOf(p.defs[4]);
  ok(r.fields.map((f) => f.kind + " " + f.path).join() === "field OrderNo,measure Qty,measure unit Priority,badge Objstate", "refsOf: a commented-out field is not read; measure's unit is", r.fields.map((f) => f.kind + " " + f.path).join());
  ok(C.parseHead("command CopyCommand for WidgetOrder clone ReleaseCommand").clone === "ReleaseCommand", "parseHead: clone");
  ok(C.parseHead("list Lines using GetLines(OrderNo, \"A\")").usingArgs.join("|") === 'OrderNo|"A"', "parseHead: using a function with arguments");
  const fragText = fs.readFileSync(path.join(FIX, "core/widget/model/widget/WidgetLovSelector.fragment"), "utf8");
  const fp = C.parseClient(fragText, true);
  ok(fp.header.fragment === "WidgetLovSelector" && fp.defs.map((d) => d.kind + " " + d.name).join() === "command DoSomething", "parseClient: a fragment's client part only", JSON.stringify(fp.defs.map((d) => d.name)));

  // ------------------------------------------------------------ projection details
  const pr = marble.parseProjection([
    "projection X;",
    "entity Alias using WidgetOrder",
    "{",
    "   attribute A Text;",
    "   computed B Number {",
    "      label = \"B\";",
    "   }",
    "   reference DynRef(A) dynamic(Kind);",
    "   // action Commented { }",
    "   action Act {",
    "      parameter P Text;",
    "   }",
    "}",
  ].join("\n"), false);
  const b = pr.blocks[0];
  ok(b.using === "WidgetOrder" && b.attrNames.join() === "A,B" && b.refList.length === 1 && b.refList[0].name === "DynRef" && b.refList[0].target === "" && b.actions.map((o) => o.name).join() === "Act" && b.actions[0].params.join() === "P Text",
    "parseProjection: using, a brace on the next line, computed, a dynamic reference, a // comment", JSON.stringify(b));

  // ------------------------------------------------------------ ifs_client
  let t = CT.client(s, { name: "WidgetOrder" });
  has(t, "Client WidgetOrder - WIDGET, Core + Cust", "ifs_client: both layers");
  has(t, "source: Core widget/model/widget/WidgetOrder.client (", "ifs_client: source");
  has(t, "projection WidgetOrderHandling - ifs_projection WidgetOrderHandling", "ifs_client: projection");
  has(t, "WidgetOrderNavEntry under WidgetNavigator.Orders at 100: page Form \"Widget Orders\" :9", "ifs_client: navigator");
  has(t, "Form using WidgetOrderSet \"Widget Order\" :16 - selector WidgetOrderSelector; group WidgetOrderGroup; list WidgetOrderLineList(OrderLinesArray) bind WidgetOrderSelector; 2 commands", "ifs_client: a page and what it places");
  has(t, "commands (1): ReleaseCommand(WidgetOrder) :26 -> Recalc(), assistant WidgetReleaseAssistant", "ifs_client: a command and what it runs");
  has(t, "@Override WidgetOrderGroup(WidgetOrder) :7 [Cust] 1 field", "ifs_client: the Cust overlay's override");
  t = CT.client(s, { name: "WidgetOrder/WidgetOrderGroup", layer: "Core" });
  has(t, "group WidgetOrderGroup for WidgetOrder - Core widget/model/widget/WidgetOrder.client:48-56 [Core]", "ifs_client part: where");
  has(t, "    lov CustomerIdRef with ReferenceWidgetCustomerSelector :51", "ifs_client part: a lov and its selector");
  t = CT.client(s, { name: "WidgetOrder", part: "DoSomething" });
  has(t, "command DoSomething - Core widget/model/widget/WidgetLovSelector.fragment:7", "ifs_client part: from an included fragment");
  has(t, "calls: Recalc(1) :9", "ifs_client part: its call");
  t = CT.client(s, { name: "https://x.ifs.cloud/main/ifsapplications/web/page/WidgetOrder/Form?$filter=a", layer: "Core" });
  has(t, "page Form using WidgetOrderSet", "ifs_client: a page URL");
  has(CT.client(s, { name: "WidgetOrder", filter: "customerid" }), "selectors (1): WidgetOrderSelector(WidgetOrder)", "ifs_client: filter by field");
  has(CT.client(s, { name: "WidgetOrder", part: "Nope" }), "No definition Nope in WidgetOrder", "ifs_client: an unknown part");
  has(CT.client(s, { name: "NoSuchClient" }), "No client or fragment named", "ifs_client: an unknown client");
  has(CT.client(s, { name: path.join(FIX, "cust/widget/model/widget/WidgetOrder-Cust.client") }), "Client WidgetOrder - WIDGET, Cust", "ifs_client: a file path");
};
