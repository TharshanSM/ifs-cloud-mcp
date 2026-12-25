"use strict";
// Passwords and keys (lib/secrets.js) in what is read: no answer and no CSV file has one.
// test/live.js calls it with its stub IFS. Every name and value here is made up.

const fs = require("fs");
const os = require("os");
const path = require("path");

const HOME = path.resolve(__dirname, "..");
const { hide, valuesOf } = require(path.join(HOME, "lib/secrets"));
const { hideLogins, hideInRows } = require(path.join(HOME, "lib/tools"));

module.exports = async (ok, has, lacks, { st, hub, L }) => {
  // ---- which fields, by the names IFS has
  const shows = (list, v) => list.filter((n) => hide(n, v) !== "(hidden)"), V = "x1y2", H = "(hidden)";
  const NAMES = ["Password", "LocationPassword", "PasswordVertex", "Cf_Passwd", "Cf_Pwd", "PassPhrase", "PASS_PHRASE", "ClientSecret", "SenderSharedSecret", "Credential", "ApiKey", "API_KEY", "Api Key", "EncryptionKey", "PrivateKey", "PrvkeyContent", "SharedKey",
    "Token", "Cf_Erp_Token", "MailAccessToken", "MailRefreshToken", "BearerToken", "SessionToken", "UserToken", "OfflineToken", "AuthToken", "ApiToken"];
  let bad = shows(NAMES, V);
  ok(!bad.length, "secrets: a password or key, by its name", bad);
  const not = ["PasswordType", "SecretName", "SharedSecretLabel", "ApiKeyTypeDisplayText", "PrvkeyFile", "ProcessToken", "PublicKey", "InvoiceAccessKey", "ObjectKey", "Cf_Secretary", "TokenEndpoint", "UserId"];
  ok(shows(not, V).length === not.length, "secrets: not what is about one, nor another key", shows(not, V));
  bad = shows(["CLIENT_SECRET", "MAIL_ACCESS_TOKEN", "C1_API_KEY", "C12_PASSWORD", "C3_ApiKey"], V).concat(["PASSWORD_TYPE", "C2_API_KEY_LABEL", "C4_PUBLIC_KEY", "KEY", "C5_OBJKEY"].filter((n) => hide(n, V) !== V));
  ok(!bad.length, "secrets: ... as a view or a Quick Report's rows name them", bad);
  ok(hide("ShowPassword", true) === true && ["true", "FALSE", "Yes", "NO", "y", "N"].every((v) => hide("Cf_Password_Set", v) === v) && hide("Password", null) === null && hide("Password", "") === "" && hide("Url", 5) === 5, "secrets: a yes or no, and an empty one, are shown");
  ok(hide("Password", 12345) === H && hide("Password", "no1") === H && hide("Password", "any") === H, "secrets: ... but not one given as a number, or with such a word in it");
  ok(hide("AdditionalHeaders", "X-Api-Key=" + V + "\nAccept=json") === "X-Api-Key=(hidden)\nAccept=json" && hide("TokenEndpointParameters", "grant_type=password&client_secret=" + V) === "grant_type=password&client_secret=(hidden)" &&
    hide("Url", "https://me:" + V + "@acme.example/a?x=1&code=" + V) === "https://(hidden)@acme.example/a?x=1&code=(hidden)", "secrets: one inside headers, parameters and an address");
  bad = [["HttpHeaders", "Authorization="], ["HeaderParams", "Authorization="], ["AdditionalHeadersParam", "Authorization="], ["QueryParams", "a=1&api_key="], ["UrlParameter", "a=1&api_key="], ["EndpointParams", "a=1&api_key="], ["ConnectionString", "Server=a;Password="], ["CustomAddressData", "a=1&client_secret="], ["Uri", "https://a.example/?api_key="], ["RestRootEndPoint", "https://a.example/?api_key="],
    ["ADDITIONAL_HEADERS", "Authorization="], ["C7_TOKEN_ENDPOINT_PARAMETERS", "a=1&api_key="], ["CUSTOM_ADDRESS_DATA", "a=1&client_secret="], ["C8_REST_ROOT_END_POINT", "https://a.example/?api_key="]].filter(([n, t]) => hide(n, t + V) !== t + H);
  ok(!bad.length, "secrets: ... in each field that can hold one", JSON.stringify(bad));
  bad = ["Authorization", "password", "pwd", "client_secret", "X-Api-Key", "api key", "id_token", "signature", "Cookie", "X-Session", "credential", "sig", "code", "key"].filter((w) => hide("AdditionalHeaders", "a=1," + w + "=" + V) !== "a=1," + w + "=(hidden)")
    .concat(["Accept", "grant_type", "keyword", "postcode", "signal"].filter((w) => hide("AdditionalHeaders", w + "=" + V) !== w + "=" + V));
  ok(!bad.length, "secrets: ... by its name there, and nothing else", bad);
  ok(hide("AdditionalHeaders", " Accept=json ") === " Accept=json " && hide("ReportParameters", "CODE=5") === "CODE=5", "secrets: headers without one, and other parameters, stay as they are");
  bad = ["Header", "HEADER", "ColumnHeader", "C1_COLUMN_HEADER", "AddressData", "ADDRESS_DATA", "Note"].filter((n) => hide(n, "Code: 5, Signature: Jo") !== "Code: 5, Signature: Jo");
  ok(!bad.length, "secrets: ... and so do a caption, a message's text and a postal address", bad);
  ok(hide("ParameterValue", "^\tx1") === H && hide("Note", "#\tx1") === H && hide("Note", "^x1") === "^x1" && hide("Note", "a ^\tx1") === "a ^\tx1", "secrets: one that IFS has encrypted, whatever its field");

  // ---- a value that another field of its row names: the history log, settings
  const of = (row, asked) => valuesOf(Object.entries(row), asked || []), K = "API_KEY";
  bad = ["ColumnName", "COLUMN_NAME", "ColumnId", "DbColumnName", "Column", "Field", "FIELD_NAME", "Attribute", "AttributeId", "Attr", "AttrName", "Param", "ParamName", "Parameter", "PARAMETER_NAME", "C3_PARAMETER", "Property", "PropertyId", "Setting", "SettingName", "Variable", "VariableName"]
    .filter((f) => of({ [f]: K, NewValue: V }) !== K || of({ [f]: "NOTE", Name: K, NewValue: V }, [K]));
  ok(!bad.length, "secrets: a field that says what the value is of decides alone", bad);
  bad = NAMES.concat(["AdditionalHeaders", "HeaderParam", "QueryParams", "ConnectionString", "CustomAddressData", "Url", "Uri", "Token endpoint", "RestRootEndPoint", "REST_ROOT_END_POINT", "smtp.password", "smtp.api.key", "CF$_API_KEY", "MAP_PARAMETERS", "BEHAVIOR_ANALYT_KEY", "SMTP-PWD", "db pwd2", "Mail server password"]).filter((n) => of({ Description: n, Value: V }) !== n);
  ok(!bad.length, "secrets: ... without one, any short text can say it", bad);
  bad = ["PASSWORD_TYPE", "Password type", "CREDENTIALS_EXPIRATION_TIME", "Secretary", "Token ring", "KEY", "PWD-1200", "AAAWdEAAAAInAAAPwd", "BEHAVIOR_ANALYT_KEY_ID", "The password of the mail server", "x".repeat(95) + "password"].filter((n) => of({ Description: n, Value: V }, [n]));
  ok(!bad.length, "secrets: ... but not what is about one, a part number, a row's id or a long text", bad);
  ok(of({ Name: K, ValueIsParameter: "FALSE", Value: V }) === K && of({ Name: "ACME", Value: V }, [K]) === K && of({ SettingId: "12", Value: V }, [K]) === K && of({ SettingId: 12, Value: V }, [K]) === K && of({ Parameter: null, Value: V }, [K]) === K,
    "secrets: ... nor does a yes or no, another's name or a number say what it is of");
  ok(of({ Name: K, Note: V }) === undefined && of({ Value: K }) === undefined && of({ Description: "Url", Name: K, Value: V }) === K && of({ Type: "Parameter", Name: "Url", Value: V }) === "Url", "secrets: ... a row without a value names none, a value does not name itself, and a key comes before an address");

  // ---- a plain read. Every answer is looked through at the end
  const answers = [], said = (r) => { answers.push(r); return r; }, NOTE = "(hidden) stands for a password or key, which is not ";
  const at = "AddressHandling.svc/AddressSet(Name='ACME')";
  st.reads = { [at]: { "@odata.etag": "W/1", Name: "ACME", UserId: "MCP", Password: "pw-MadeUp-g", ApiKey: "key-MadeUp-g", AdditionalHeaders: "X-Api-Key=head-MadeUp-g,Accept=json" }, [at + "/ApiKey/$value"]: "key-MadeUp-v" };
  let r = said(await L.get(hub, { path: at }));
  ok(r.includes("\"UserId\": \"MCP\",\n \"Password\": \"(hidden)\",\n \"ApiKey\": \"(hidden)\",\n \"AdditionalHeaders\": \"X-Api-Key=(hidden),Accept=json\"") && r.includes("\n" + NOTE + "shown here.\n"), "secrets: a plain read, and it says so", r);
  r = said(await L.get(hub, { path: at + "/ApiKey/$value" }));
  ok(/\n\(hidden\)$/.test(r), "secrets: ... of one field alone", r);
  const read = (p, body) => hideLogins("AcmeHandling.svc/" + p, body), same = (got, want) => JSON.stringify(got) === JSON.stringify(want);
  const rec = { Name: "ACME", ApiKeyType: "BASIC", Token: 5, ShowPassword: true, Cf_Password_Set: "TRUE", Password: null, Secret: "", Url: "https://acme.example/a?id=1", Tags: ["a", "b"], Next: { Note: "n" } };
  ok(same(read("AcmeSet", { value: [rec] }), { body: { value: [rec] }, note: "" }), "secrets: a plain read without one is left as it is", JSON.stringify(read("AcmeSet", { value: [rec] })));
  let got = read("AcmeSet?$expand=Next", { value: [{ Name: "ACME", Next: { ClientSecret: V }, Lines: [{ AccessToken: V, ApiKey: [V, V] }], Url: "https://acme.example/a?code=" + V }] });
  ok(same(got.body, { value: [{ Name: "ACME", Next: { ClientSecret: H }, Lines: [{ AccessToken: H, ApiKey: [H, H] }], Url: "https://acme.example/a?code=(hidden)" }] }) && got.note === NOTE + "shown here.", "secrets: ... one read along with a record, in a list and in an address", JSON.stringify(got));
  bad = [["AcmeSet(Name='A')/ApiKey", { value: V }], ["AcmeSet(Name='A')/ApiKey/$value", V], ["GetUserToken(Name='A')", { value: V }], ["GetUserToken()", V]].filter(([p, b]) => JSON.stringify(read(p, b)).includes(V) || !read(p, b).note);
  bad = bad.concat([["AcmeSet(Name='A')/Note", { value: V }], ["AcmeSet(ApiKey='A')/Note/$value", V], ["GetName(Password='A')", { value: V }], ["AcmeSet/$count", "7"], ["", V]].filter(([p, b]) => !same(read(p, b), { body: b, note: "" })));
  ok(!bad.length, "secrets: ... one field, or what a function gives", JSON.stringify(bad));
  const action = (row) => hideLogins("EventActionHandling.svc/FndEventActions", { value: [Object.assign({ FndEventActionType: "RestCall" }, row)] }).body.value[0];
  ok(action({ ActionParameters: "!X\n$NEW=" + V }).ActionParameters === H && action({ RequestSignature: V }).RequestSignature === H, "secrets: a REST action's parameters as a whole, and a field of it not known here");
  got = read("AcmeSet?$expand=EventActionRef", { value: [{ ClientId: "A", EventActionRef: { EventId: "E", ClientId: V } }] });
  ok(same(got.body, { value: [{ ClientId: "A", EventActionRef: { EventId: "E", ClientId: H } }] }), "secrets: ... an action read along with another record, and not that record", JSON.stringify(got));
  // ... by the name beside it
  const LOG = { LogId: 5, ColumnName: K, ColumnNamePrompt: "Api Key", OldValue: V, NewValue: V }, NOTED = { LogId: 5, ColumnName: "NOTE", OldValue: V, NewValue: null };
  got = read("LogSet?$expand=LogLines", { value: [{ LogId: 5, LogLines: [LOG, NOTED] }] });
  ok(same(got.body, { value: [{ LogId: 5, LogLines: [Object.assign({}, LOG, { OldValue: H, NewValue: H }), NOTED] }] }) && got.note === NOTE + "shown here.", "secrets: the history log - a key's old and new value, and no other's", JSON.stringify(got));
  bad = ["Value", "VALUE", "OldValue", "NEW_VALUE", "PropValue", "PARAMVALUE", "Values", "C4_PARAMETER_VALUE", "OLD_VAL", "C2_VAL", "NewVals"].filter((f) => read("AcmeSet", { Name: K, [f]: V }).body[f] !== H)
    .concat(["Interval", "APPROVAL", "ValueType", "VALUE_DESC", "Note"].filter((f) => read("AcmeSet", { Name: K, [f]: V }).body[f] !== V));
  ok(!bad.length, "secrets: ... in each field for a value, and in no other", bad);
  bad = [[{ Name: K, Values: [V, V] }, { Name: K, Values: [H, H] }], [{ Name: "PASSWORD_CHECK", Value: "TRUE" }], [{ Name: K, Value: "" }], [{ Name: K, Value: null }], [{ Name: K, Value: 5 }], [{ Name: "Url", Value: "https://me:" + V + "@a.example" }, { Name: "Url", Value: "https://(hidden)@a.example" }],
    [{ Parameter: "ADDITIONAL_HEADERS", Value: "X-Api-Key=" + V + ",Accept=json" }, { Parameter: "ADDITIONAL_HEADERS", Value: "X-Api-Key=(hidden),Accept=json" }]].filter(([row, to]) => !same(read("AcmeSet", { value: [row] }).body, { value: [to || row] }));
  ok(!bad.length, "secrets: ... in a list, as a part of it, but not a yes or no, a number or an empty one", JSON.stringify(bad));
  bad = [["LogSet?$filter=ColumnName eq 'API_KEY'&$select=OldValue", { value: [{ OldValue: V }] }], ["LogSet?$filter=ColumnName%20eq%20%27API_KEY%27", { value: [{ OldValue: V }] }], ["LogSet(LogId=5,ColumnName='API_KEY')/OldValue", { value: V }], ["LogSet(LogId=5,ColumnName='API_KEY')/OldValue/$value", V],
    ["GetSetting(Parameter='API_KEY')", { value: V }], ["GetSettingValue(Parameter='API_KEY')", V]].filter(([p, b]) => JSON.stringify(read(p, b)).includes(V) || !read(p, b).note);
  bad = bad.concat([["LogSet?$filter=ColumnName eq 'NOTE'", { value: [{ OldValue: V }] }], ["LogSet(ColumnName='API_KEY')/Note", { value: V }], ["GetSetting(Parameter='NOTE')", { value: V }], ["GetFieldName(Id='API_KEY')", { value: V }]].filter(([p, b]) => !same(read(p, b), { body: b, note: "" })));
  ok(!bad.length, "secrets: ... or by what was asked for", JSON.stringify(bad));

  // ---- a query: by the column's name, also where the query gives it another
  const sql = "SELECT a.*, api_key AS k FROM acme_address a WHERE 'LOGIN_TEST' IS NOT NULL";
  st.loginRows = [{ C1_NAME: "ACME", C2_API_KEY: "key-MadeUp-r", C3_PASSWORD_TYPE: "PLAIN", C4_TOKEN: 77, C5_PASSWORD: null, C6_SHOW_PASSWORD: "TRUE", C7_ADDITIONAL_HEADERS: "X-Api-Key=head-MadeUp-r,Accept=json", C8_URL: "https://me:pw-MadeUp-r@acme.example/a", C9_NOTE: "n", C10_K: "key-MadeUp-k" }];
  r = said(await L.sql(hub, { sql }));
  has(r, "ACME\t(hidden)\tPLAIN\t77\t\tTRUE\tX-Api-Key=(hidden),Accept=json\thttps://(hidden)@acme.example/a\tn\t(hidden)", "secrets: a query");
  has(r, "\n" + NOTE + "shown here.\n", "secrets: ... and it says so");
  lacks(r, "REST action", "secrets: ... not as an event action's login");
  const as = (q, col) => hideInRows([{ [col]: V }], q).rows[0][col];
  bad = [["SELECT api_key AS k, name FROM a", "C1_K"], ["SELECT name, r.api_key k\nFROM a r", "C2_K"], ["SELECT api_key \"My key\", 1 x FROM a", "C1_MY_KEY"], ["SELECT api_key AS \"k\" FROM a", "C1_k"], ["WITH q AS (SELECT password AS p FROM a) SELECT p FROM q", "C1_P"], ["select client_secret url from a", "C1_URL"]].filter(([q, col]) => as(q, col) !== H);
  bad = bad.concat([["SELECT api_key_type AS k, api_key FROM a", "C1_K"], ["SELECT name AS n FROM password p", "C1_N"], ["SELECT LENGTH(api_key) AS k FROM a", "C1_K"], [undefined, "C1_K"]].filter(([q, col]) => as(q, col) !== V));
  ok(!bad.length, "secrets: a query that gives the column another name", JSON.stringify(bad));

  // ... by the name beside it
  const log = "SELECT column_name, old_value, new_value FROM history_log_attribute WHERE 'LOGIN_TEST' IS NOT NULL", keyRows = st.loginRows;
  const logRows = [{ C1_COLUMN_NAME: K, C2_OLD_VALUE: "key-MadeUp-old", C3_NEW_VALUE: "key-MadeUp-new" }, { C1_COLUMN_NAME: "NOTE", C2_OLD_VALUE: "one", C3_NEW_VALUE: "two" }];
  st.loginRows = logRows;
  r = said(await L.sql(hub, { sql: log }));
  ok(r.includes("API_KEY\t(hidden)\t(hidden)\nNOTE\tone\ttwo") && r.includes("\n" + NOTE + "shown here.\n"), "secrets: a query of the history log", r);
  st.loginRows = [{ C1_OLD_VALUE: "key-MadeUp-old" }];
  has(said(await L.sql(hub, { sql: "SELECT old_value FROM history_log_attribute WHERE column_name = '&COL' AND 'LOGIN_TEST' IS NOT NULL", params: { COL: K } })), "\n(hidden)", "secrets: ... by a parameter it was run with");
  const was = (q, row, params) => hideInRows([Object.assign({ C1_WAS: V }, row)], q, params).rows[0].C1_WAS, WHAT = { C2_WHAT: K };
  bad = [["SELECT old_value was, column_name AS what FROM t", WHAT], ["SELECT SUBSTR(a.old_value, 1, 200) AS was, a.column_name what FROM t a", WHAT], ["SELECT NVL(SUBSTR(old_value, 1, 9), '-') \"Was\", INITCAP(column_name) AS what FROM t", { C2_WHAT: "Api_Key" }], ["SELECT a.x, old_value AS was FROM t WHERE column_name LIKE '%API\\_KEY%' ESCAPE '\\'"],
    ["SELECT old_value AS was FROM t -- what's changed\nWHERE code LIKE '%27%' AND column_name = 'API_KEY'"], ["SELECT old_value AS was, name AS what FROM t WHERE column_name = 'API_KEY'", { C2_WHAT: "ACME" }]].filter(([q, row, params]) => was(q, row, params) !== H);
  bad = bad.concat([["SELECT old_value AS was, column_name AS what FROM t WHERE column_name IN ('NOTE', 'API_KEY')", { C2_WHAT: "NOTE" }], ["SELECT note AS was, column_name AS what FROM t", WHAT], ["SELECT old_value AS was FROM t"], ["SELECT old_value AS was FROM t WHERE column_name = '&COL'", {}, { COL: "NOTE" }]].filter(([q, row, params]) => was(q, row, params) !== V));
  ok(!bad.length, "secrets: ... under other names, through a function, or by what was asked for", JSON.stringify(bad));
  ok(was("SELECT note AS was, note_value AS api_key FROM t", { C2_API_KEY: V }) === V && hideInRows([{ C1_API_KEY: V, C2_VALUE: V }], "SELECT note_value AS api_key, password AS value FROM t").rows[0].C1_API_KEY === H && hideInRows([{ C2_VALUE: V }], "SELECT note_value AS api_key, password AS value FROM t").rows[0].C2_VALUE === H,
    "secrets: ... nor does a name for a value show a key, whichever of the two names says it is one");

  // ---- a query's file
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ifs-keys-")), file = path.join(dir, "a.csv");
  try {
    st.loginRows = keyRows;
    r = said(await L.exportCsv(hub, { sql, csv_file: file }));
    has(said(fs.readFileSync(file, "utf8")), "ACME,(hidden),PLAIN,77,,TRUE,\"X-Api-Key=(hidden),Accept=json\",https://(hidden)@acme.example/a,n,(hidden)", "secrets: a CSV file");
    has(r, "\n" + NOTE + "written to the file.\n", "secrets: ... and the answer says so");
    st.loginRows = logRows;
    r = said(await L.exportCsv(hub, { sql: log, csv_file: file, overwrite: true }));
    ok(/API_KEY,\(hidden\),\(hidden\)\r?\nNOTE,one,two/.test(said(fs.readFileSync(file, "utf8"))) && r.includes(NOTE + "written to the file."), "secrets: ... of the history log", r);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }

  // ---- a Quick Report's test run: a new one's, a saved one's, with a comment in its SQL, not read back
  const LAST = " FROM acme_address WHERE 'LOGIN_TEST' IS NOT NULL", keys = "SELECT name, api_key AS k" + LAST;
  st.loginRows = [{ C1_NAME: "ACME", C2_K: "key-MadeUp-q" }]; st.sql = keys;
  r = said(await L.quickReport(hub, { title: "Keys", sql: keys, apply: true }));
  has(r, "  NAME\tK\n  ACME\t(hidden)\n  " + NOTE + "shown here.", "secrets: a new Quick Report's test run");
  const kept = Object.values(st.reports).find((x) => x.Description === "Keys"), id = String(kept.QuickReportId);
  has(said(await L.quickReport(hub, { quick_report_id: id, title: "Keys two", apply: true })), "  ACME\t(hidden)\n", "secrets: ... and a saved one's, by its own SQL");
  kept.SqlExpression = "SELECT name, api_key AS k -- the key\n" + LAST;
  has(said(await L.quickReport(hub, { quick_report_id: id, title: "Keys again", apply: true })), "  ACME\t(hidden)\n", "secrets: ... and one with a comment in its SQL");
  st.noReadBack = "Keys last";
  r = said(await L.quickReport(hub, { quick_report_id: id, title: "Keys last", apply: true }));
  ok(r.includes("  ACME\t(hidden)\n") && !r.includes("  SQL:"), "secrets: ... and one that could not be read again after the change", r);
  st.noReadBack = "Keys three";
  r = said(await L.quickReport(hub, { title: "Keys three", sql: keys, apply: true }));
  ok(r.includes("  ACME\t(hidden)\n") && !r.includes("  SQL:"), "secrets: ... and one that could not be read back", r);
  st.noReadBack = null;
  st.loginRows = [{ C1_WAS: "key-MadeUp-old" }];
  r = said(await L.quickReport(hub, { title: "Keys four", sql: "SELECT old_value AS was -- what it was\nFROM history_log_attribute WHERE column_name = '&COL' AND 'LOGIN_TEST' IS NOT NULL", params: { COL: K }, apply: true }));
  has(r, "  WAS\n  (hidden)\n  " + NOTE + "shown here.", "secrets: ... and one of the history log, by its parameter");
  st.loginRows = [{ C1_NAME: "ACME" }]; kept.SqlExpression = null;
  has(await L.quickReport(hub, { quick_report_id: id, title: "Keys none", apply: true }), "test run: it answers", "secrets: ... and one whose SQL IFS does not give");
  for (const x of Object.values(st.reports)) if (/^Keys/.test(x.Description)) delete st.reports[x.QuickReportId];

  // ---- a lobby element's test run
  has(await L.lobby(hub, { title: "Keys", elements: [{ type: "BarChart", title: "Keys", sql: { view: "customer_order", columns: [{ column: "api_key", name: "Key" }, { column: "COUNT(*)", name: "N" }], group_by: "api_key" } }] }), "1 row(s); Key=(hidden), N=20", "secrets: a lobby element's test run");

  const shown = answers.filter((t) => /madeup/i.test(t));
  ok(answers.length > 14 && !shown.length, "secrets: in no answer, and in no file", shown[0]);
  st.reads = null;
};
