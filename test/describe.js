"use strict";
// ifs_env_describe against a tiny made-up data dictionary. dictionary(sql)
// answers the stub's scratch Quick Report the way IFS would: one row per
// match, columns named C<n>_<ALIAS> in the order the SELECT gives them.

const LUS = [
  { LU_NAME: "CustomerOrder", MODULE: "ORDER", BASE_VIEW: "CUSTOMER_ORDER", BASE_TABLE: "CUSTOMER_ORDER_TAB", BASE_PACKAGE: "CUSTOMER_ORDER_API", LU_PROMPT: "Customer Order" },
  { LU_NAME: "CustomerOrderLine", MODULE: "ORDER", BASE_VIEW: "CUSTOMER_ORDER_LINE", BASE_TABLE: "CUSTOMER_ORDER_LINE_TAB", BASE_PACKAGE: "CUSTOMER_ORDER_LINE_API", LU_PROMPT: "Customer Order Line" },
  // an LU whose base view and table are not named after it
  { LU_NAME: "OrderCharge", MODULE: "ORDER", BASE_VIEW: "CUSTOMER_ORDER_CHARGE", BASE_TABLE: "CUSTOMER_ORDER_CHARGE_TAB", BASE_PACKAGE: "ORDER_CHARGE_API", LU_PROMPT: "Order Charge" },
];
const VIEWS = [
  { LU_NAME: "OrderCharge", VIEW_NAME: "CUSTOMER_ORDER_CHARGE", TYPE_OF_VIEW: "Base", VIEW_PROMPT: "Order Charge", VIEW_INDEX: 1 },
  { LU_NAME: "CustomerOrder", VIEW_NAME: "CUSTOMER_ORDER", TYPE_OF_VIEW: "Base", VIEW_PROMPT: "Customer Order", VIEW_INDEX: 1 },
  { LU_NAME: "CustomerOrder", VIEW_NAME: "CUSTOMER_ORDER_JOIN", TYPE_OF_VIEW: "Additional", VIEW_PROMPT: "Customer Order Join", VIEW_INDEX: 2 },
  { LU_NAME: "CustomerOrderLine", VIEW_NAME: "CUSTOMER_ORDER_LINE", TYPE_OF_VIEW: "Base", VIEW_PROMPT: "Customer Order Line", VIEW_INDEX: 1 },
];
const col = (v, n, t, p, f, tc, ref, en) => ({ VIEW_NAME: v, COLUMN_NAME: n, COLUMN_DATATYPE: t, COLUMN_PROMPT: p, TYPE_FLAG: f[0], REQUIRED_FLAG: f[1], INSERT_FLAG: f[2], UPDATE_FLAG: f[3], LOV_FLAG: f[4], TABLE_COLUMN_NAME: tc, COLUMN_REFERENCE: ref || null, ENUMERATION: en || null });
const COLUMNS = [
  col("CUSTOMER_ORDER", "ORDER_NO", "STRING(12)", "Order No", "KMI-L", "ORDER_NO"),
  col("CUSTOMER_ORDER", "CUSTOMER_NO", "STRING(20)", "Customer No", "AMIUL", "CUSTOMER_NO", "CustOrdCustomer"),
  col("CUSTOMER_ORDER", "PRIORITY", "NUMBER", "Priority", "A-IU-", "PRIORITY"),
  col("CUSTOMER_ORDER", "STATE", "STRING(20)", "Status", "A----", "ROWSTATE", null, "CustomerOrderState"),
  col("CUSTOMER_ORDER_JOIN", "ORDER_NO", "STRING(12)", "Order No", "K---L", "ORDER_NO"),
  col("CUSTOMER_ORDER_JOIN", "CUSTOMER_NAME", "STRING(100)", "Customer Name", "A----", null),
];
const TAB_COLUMNS = [
  { TABLE_NAME: "CUSTOMER_ORDER_CFT", COLUMN_NAME: "ROWKEY", DATA_TYPE: "VARCHAR2", DATA_LENGTH: 50, NULLABLE: "N" },
  { TABLE_NAME: "CUSTOMER_ORDER_CFT", COLUMN_NAME: "CF$_NOTE", DATA_TYPE: "VARCHAR2", DATA_LENGTH: 100, NULLABLE: "Y" },
  { TABLE_NAME: "CUSTOMER_ORDER_CFT", COLUMN_NAME: "CF$_WEIGHT", DATA_TYPE: "NUMBER", DATA_PRECISION: 10, DATA_SCALE: 2, NULLABLE: "Y" },
];

// Rows keyed C1_A, C2_B … for the aliases asked for.
const out = (rows, aliases) => rows.map((r) => { const o = { "@odata.etag": "e" }; aliases.forEach((a, i) => { o["C" + (i + 1) + "_" + a] = r[a] == null ? null : r[a]; }); return o; });
const quoted = (s) => (s.match(/'([^']*)'/g) || []).map((x) => x.slice(1, -1));

function dictionary(sql) {
  let m;
  if (/'LU' kind/.test(sql)) {
    const lu = /UPPER\(lu_name\) = '([^']*)'/.exec(sql)[1];
    const tables = quoted(/direct_base_table IN \(([^)]*)\)/.exec(sql)[1]);
    const vnames = quoted(/view_name IN \(([^)]*)\)/.exec(sql)[1]);
    const viewLus = VIEWS.filter((v) => vnames.indexOf(v.VIEW_NAME) >= 0).map((v) => v.LU_NAME);
    const lus = LUS.filter((l) => l.LU_NAME.toUpperCase() === lu || tables.indexOf(l.BASE_TABLE) >= 0 || viewLus.indexOf(l.LU_NAME) >= 0)
      .map((l) => ({ KIND: "LU", LU_NAME: l.LU_NAME, MODULE: l.MODULE, VIEW_NAME: l.BASE_VIEW, TABLE_NAME: l.BASE_TABLE, PACKAGE_NAME: l.BASE_PACKAGE, PROMPT: l.LU_PROMPT }));
    const vws = VIEWS.filter((v) => vnames.indexOf(v.VIEW_NAME) >= 0).map((v) => ({ KIND: "VIEW", LU_NAME: v.LU_NAME, VIEW_NAME: v.VIEW_NAME, PROMPT: v.VIEW_PROMPT }));
    return out(lus.concat(vws), ["KIND", "LU_NAME", "MODULE", "VIEW_NAME", "TABLE_NAME", "PACKAGE_NAME", "PROMPT"]);
  }
  if ((m = /FROM dictionary_sys_lu_active WHERE UPPER\(lu_name\) LIKE '%([^%']*)%' OR UPPER\(lu_prompt\) LIKE '%([^%']*)%'/.exec(sql))) {
    return out(LUS.filter((l) => l.LU_NAME.toUpperCase().indexOf(m[1]) >= 0 || l.LU_PROMPT.toUpperCase().indexOf(m[2]) >= 0), ["LU_NAME", "MODULE", "BASE_VIEW", "BASE_TABLE", "LU_PROMPT"]);
  }
  if ((m = /FROM dictionary_sys_view WHERE lu_name = '([^']*)'/.exec(sql))) return out(VIEWS.filter((v) => v.LU_NAME === m[1]), ["VIEW_NAME", "TYPE_OF_VIEW", "VIEW_PROMPT"]);
  if ((m = /FROM dictionary_sys_view_column WHERE view_name = '([^']*)'/.exec(sql))) {
    return out(COLUMNS.filter((c) => c.VIEW_NAME === m[1]), ["COLUMN_NAME", "COLUMN_DATATYPE", "COLUMN_PROMPT", "TYPE_FLAG", "REQUIRED_FLAG", "INSERT_FLAG", "UPDATE_FLAG", "LOV_FLAG", "TABLE_COLUMN_NAME", "COLUMN_REFERENCE", "ENUMERATION"]);
  }
  if ((m = /FROM dictionary_sys_tab_columns WHERE table_name = '([^']*)'/.exec(sql))) {
    return out(TAB_COLUMNS.filter((c) => c.TABLE_NAME === m[1]), ["COLUMN_NAME", "DATA_TYPE", "DATA_LENGTH", "DATA_PRECISION", "DATA_SCALE", "NULLABLE"]);
  }
  return [];
}

async function tests(ok, has, lacks, { hub, st, L }) {
  let r = await L.describe(hub, { name: "CustomerOrder" });
  has(r, "LU CustomerOrder (ORDER) \"Customer Order\" - base view CUSTOMER_ORDER, table CUSTOMER_ORDER_TAB, package CUSTOMER_ORDER_API", "describe: an LU's base objects");
  has(r, "other views (1): CUSTOMER_ORDER_JOIN", "describe: the LU's other views");
  has(r, "columns of CUSTOMER_ORDER (4; FLAGS: K key", "describe: the base view's columns, with the flags explained");
  ok(/ORDER_NO\s+STRING\(12\)\s+Order No\s+KMI-L\s+=/.test(r), "describe: a key column, its prompt and flags", r);
  ok(/CUSTOMER_NO\s+STRING\(20\)\s+Customer No\s+AMIUL\s+=\s+CustOrdCustomer/.test(r), "describe: a reference", r);
  ok(/STATE\s+STRING\(20\)\s+Status\s+A----\s+ROWSTATE\s+enum CustomerOrderState/.test(r), "describe: the table column behind a view column, and its enumeration", r);
  ok(/dictionary_sys_view_column WHERE view_name = 'CUSTOMER_ORDER'/.test(st.sql), "describe: read through the scratch Quick Report", st.sql);

  r = await L.describe(hub, { name: "customer_order_tab" });
  has(r, "CUSTOMER_ORDER_TAB is its table: an event on it fires on that table, and its NEW/OLD parameters are table columns", "describe: a table leads to its LU and says what an event needs");
  r = await L.describe(hub, { name: "CUSTOMER_ORDER_JOIN" });
  has(r, "view CUSTOMER_ORDER_JOIN \"Customer Order Join\" of LU CustomerOrder", "describe: a view that is not an LU's base view");
  has(r, "CUSTOMER_NAME", "describe: its columns");
  r = await L.describe(hub, { name: "CUSTOMER_ORDER_CFT" });
  has(r, "table CUSTOMER_ORDER_CFT (owned by no LU in IFS's dictionary; its columns from the database):", "describe: a custom-field table");
  ok(/CF\$_NOTE\s+VARCHAR2\(100\)/.test(r) && /CF\$_WEIGHT\s+NUMBER\(10,2\)/.test(r) && /ROWKEY\s+VARCHAR2\(50\)\s+not null/.test(r), "describe: the table's column types", r);
  r = await L.describe(hub, { name: "CUSTOMER_ORDER_CHARGE" });
  has(r, "LU OrderCharge (ORDER) \"Order Charge\" - base view CUSTOMER_ORDER_CHARGE, table CUSTOMER_ORDER_CHARGE_TAB", "describe: a base view leads to its LU when the names differ");
  r = await L.describe(hub, { name: "CUSTOMER_ORDER_CHARGE_TAB" });
  has(r, "CUSTOMER_ORDER_CHARGE_TAB is its table", "describe: so does a base table");
  ok(st.sqlLog.some((x) => /dictionary_sys_/.test(x)) && !st.sqlLog.some((x) => /\bbase_(view|table)\s+(IN|LIKE|=)/i.test(x)), "describe: never filters on the computed base_view or base_table (a full dictionary scan on a real environment)", st.sqlLog.join("\n"));
  r = await L.describe(hub, { name: "CustomerOrder", filter: "cust" });
  has(r, "columns of CUSTOMER_ORDER (1 of 4 matching cust", "describe: filter narrows the columns");
  lacks(r, "PRIORITY", "describe: and leaves the rest out");
  r = await L.describe(hub, { search: "customer order" });
  has(r, "2 LUs matching \"customer order\"", "describe: search by prompt");
  has(r, "CustomerOrderLine", "describe: search lists each LU");
  has(await L.describe(hub, { name: "NoSuchThing" }), "No LU, view or table NoSuchThing (or NO_SUCH_THING) in IFS's dictionary", "describe: nothing found");
  const before = st.sql;
  has(await L.describe(hub, { name: "X' OR 1=1 --" }), "name is an LU", "describe: a name that is not an identifier is refused");
  has(await L.describe(hub, { search: "a'; drop" }), "search is 2-60 letters", "describe: so is a search with quotes");
  ok(st.sql === before, "describe: and nothing was sent for them");
}

module.exports = tests;
module.exports.dictionary = dictionary;
