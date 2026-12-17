"use strict";
// IFS naming conventions. The code generator derives database names from
// model names: CustomerOrder -> Customer_Order_API, CUSTOMER_ORDER_TAB,
// CUSTOMER_ORDER; attribute OrderNo -> column ORDER_NO, parameter order_no_.
// A model can override them (DB_TABLE_NAME, DB_VIEW_NAME, DB_COLUMN_NAME);
// callers pass those in and they win.

// An ATTRIBUTE becomes a column with an underscore before every capital
// except the first; digits stay attached. Checked against the 25.1.3 source
// (every attribute whose candidate spellings differ, matched against its own
// entity's code): OrderNo -> ORDER_NO, KPINo -> K_P_I_NO,
// SoftwareID -> SOFTWARE_I_D, Address1 -> ADDRESS1, B2bOrder -> B2B_ORDER.
// A name that already has an underscore keeps it (Erp_No_Text -> ERP_NO_TEXT).
function snake(name) {
  return String(name).replace(/(?<!^)(?<!_)([A-Z])/g, "_$1");
}

// An ENTITY's package, table and view follow no single rule: JobKPI is
// Job_K_P_I_API / JOB_K_P_I_TAB, DataCaptureGS1AI is Data_Capture_Gs1_Ai_API,
// TechnicalSpecAttr3 is Technical_Spec_Attr3_API. The index takes a package's
// name from how the code spells it, and tables and views follow the package;
// this is only the fallback for a package the code never calls.
function luSnake(name) {
  return snake(name);
}

// Lookup key: case and underscores ignored, so Customer_Order_API,
// CUSTOMER_ORDER_API and customerorderapi meet.
function key(name) {
  return String(name || "").toLowerCase().replace(/[^a-z0-9$#]/g, "");
}

function upperSnake(name) {
  return snake(name).toUpperCase();
}

function luUpper(name) {
  return luSnake(name).toUpperCase();
}

function paramName(attr) {
  return snake(attr).toLowerCase() + "_";
}

module.exports = { snake, luSnake, key, upperSnake, luUpper, paramName };
