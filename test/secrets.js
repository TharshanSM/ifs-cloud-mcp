"use strict";
// Passwords and keys (lib/secrets.js) in what is read: no answer and no CSV file has one.
// test/live.js calls it with its stub IFS. Every name and value here is made up.

const fs = require("fs");
const os = require("os");
const path = require("path");

const HOME = path.resolve(__dirname, "..");
const { hide, isHidden, valuesOf } = require(path.join(HOME, "lib/secrets"));
const { hideLogins, hideInRows } = require(path.join(HOME, "lib/tools"));

module.exports = async (ok, has, lacks, { st, hub, L, writes }) => {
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
  bad = [["HttpHeaders", "Authorization="], ["HeaderParams", "Authorization="], ["AdditionalHeadersParam", "Authorization="], ["QueryParams", "api_key="], ["UrlParameter", "api_key="], ["EndpointParams", "api_key="], ["ConnectionString", "Server=a;Password="], ["CustomAddressData", "client_secret="], ["Uri", "https://a.example/?api_key="], ["RestRootEndPoint", "https://a.example/?api_key="],
    ["ADDITIONAL_HEADERS", "Authorization="], ["C7_TOKEN_ENDPOINT_PARAMETERS", "api_key="], ["CUSTOM_ADDRESS_DATA", "client_secret="], ["C8_REST_ROOT_END_POINT", "https://a.example/?api_key="]].filter(([n, t]) => hide(n, t + V) !== t + H);
  ok(!bad.length, "secrets: ... in each field that can hold one", JSON.stringify(bad));
  bad = ["Authorization", "password", "pwd", "client_secret", "X-Api-Key", "api key", "id_token", "signature", "Cookie", "X-Session", "credential", "sig", "code", "key"].filter((w) => hide("AdditionalHeaders", "a=1," + w + "=" + V) !== "a=1," + w + "=(hidden)")
    .concat(["Accept", "grant_type", "keyword", "postcode", "signal"].filter((w) => hide("AdditionalHeaders", w + "=" + V) !== w + "=" + V));
  ok(!bad.length, "secrets: ... by its name there, and nothing else", bad);
  ok(hide("AdditionalHeaders", " Accept=json ") === " Accept=json " && hide("ReportParameters", "CODE=5") === "CODE=5", "secrets: headers without one, and other parameters, stay as they are");
  bad = ["Header", "HEADER", "ColumnHeader", "C1_COLUMN_HEADER", "AddressData", "ADDRESS_DATA", "Note"].filter((n) => hide(n, "Code: 5, Signature: Jo") !== "Code: 5, Signature: Jo");
  ok(!bad.length, "secrets: ... and so do a caption, a message's text and a postal address", bad);
  ok(hide("ParameterValue", "^\tx1") === H && hide("Note", "#\tx1") === H && hide("Note", "^x1") === "^x1" && hide("Note", "a ^\tx1") === "a ^\tx1", "secrets: one that IFS has encrypted, whatever its field");

  // ---- inside XML and JSON: an integration message's text, and how it is to be sent
  const xml = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;"), json = JSON.stringify;   // as IFS writes one text into another
  const wrong = (list) => list.filter(([given, to]) => hide("MESSAGE_TEXT", given) !== (to === undefined ? given : to)).map(([given]) => given + "  ->  " + hide("MESSAGE_TEXT", given));
  const all = (t) => [t, t.split(V).join(H)];
  const one = "<A><Password>" + V + "</Password><b:Token x=\"1\">" + V + "</b:Token><Name>acme</Name></A>", two = json({ client_id: "acme", client_secret: V, access_token: V, sasToken: V, "Ocp-Apim-Subscription-Key": V, order: "1" });
  bad = wrong([one, two, "<a user=\"u\" password=\"" + V + "\" note='n'/>", "<a apiKey = '" + V + "' b=\"2\">text</a>", "<A>\r\n  <CLIENT_SECRET>\r\n    " + V + "</CLIENT_SECRET>\r\n</A>", json({ a: { password: V }, b: [{ token: V, c: 1 }] }, null, 2)].map(all));
  ok(!bad.length, "secrets: inside XML and JSON, by its name", bad);
  bad = wrong([["<A><Password><![CDATA[" + V + "<b>]]></Password></A>", "<A><Password><![CDATA[(hidden)]]></Password></A>"], ["<A><Password><!-- old -->" + V + "</Password></A>", "<A><Password><!-- old -->(hidden)</Password></A>"],
    ["<A><Password>" + V + "&lt;b&gt;&amp;</Password><B>1</B></A>", "<A><Password>(hidden)</Password><B>1</B></A>"], [json({ password: V + "\"q\\", b: "1" }), json({ password: H, b: "1" })]]);
  ok(!bad.length, "secrets: ... as a whole, whatever signs are in it", bad);
  bad = wrong(["<A><B>" + xml(one) + "</B></A>", "<A><B>" + xml("<X><B>" + xml(one) + "</B></X>") + "</B></A>", json({ body: two, z: "kept" }), json({ body: json({ in: two }) }), json({ xml: one + "\n<login password=\"" + V + "\"/>" }), "<A><B>" + xml(two) + "</B><C>" + two + "</C></A>"].map(all)
    .concat([[json({ body: json({ password: V + "\"q\\", b: "1" }), z: "kept" }), json({ body: json({ password: H, b: "1" }), z: "kept" })], ["<A><B>" + xml("<Password>" + V + "&lt;b</Password>") + "</B></A>", "<A><B>" + xml("<Password>(hidden)</Password>") + "</B></A>"]]));
  ok(!bad.length, "secrets: ... and in one that is a text in another", bad);
  bad = wrong(["<add key=\"Authorization\" value=\"" + V + "\"/>", "<Param name=\"ApiKey\">" + V + "</Param>", "<H><Name>Authorization</Name>\n<Value>" + V + "</Value><Name>Accept</Name><Value>json</Value></H>", json([{ key: "Authorization", value: V }, { key: "Accept", value: "json" }]), json({ a: json([{ key: "X-Api-Key", value: V }]) })].map(all));
  ok(!bad.length, "secrets: ... by the name beside it", bad);
  bad = wrong([[json({ Authorization: ["Bearer " + V, V], b: ["1"] }), json({ Authorization: [H], b: ["1"] })], [json({ password: 12345, b: 5 }), json({ password: H, b: 5 })], [json({ x: json({ password: 12345 }) }), json({ x: json({ password: H }) })],
    [json({ url: "https://me:" + V + "@acme.example/a?code=" + V }), json({ url: "https://(hidden)@acme.example/a?code=(hidden)" })], ["<Url>https://acme.example/a?b=1&amp;code=" + V + "</Url>", "<Url>https://acme.example/a?b=1&amp;code=(hidden)</Url>"],
    [json({ headers: "Accept: json\r\nAuthorization: Bearer " + V + "\r\nX-Acme: 1" }), json({ headers: "Accept: json\nAuthorization: Bearer (hidden)\nX-Acme: 1" })]]);
  ok(!bad.length, "secrets: ... in a list, as a number, in an address and among headers", bad);
  bad = wrong([["me</Name><Token>" + V, "me</Name><Token>(hidden)"], ["bc\",\"note\":\"n\",\"client_secret\":\"" + V, "bc\",\"note\":\"n\",\"client_secret\":\"(hidden)"], ["ue=\"1\"/><login password=\"" + V, "ue=\"1\"/><login password=\"(hidden)"], ["EF>1</KEY_REF><AUTH_PARAMS>" + V, "EF>1</KEY_REF><AUTH_PARAMS>(hidden)"], ["<A><Password><![CDATA[" + V, "<A><Password><![CDATA[(hidden)"],
    ["grant_type=password&client_id=acme&client_secret=" + V + ",b&scope=a", "grant_type=password&client_id=acme&client_secret=(hidden)&scope=a"]]);
  ok(!bad.length && hide("PARAMETERS", "me=\"1\"/><AUTH_PARAMS>" + V) === "me=\"1\"/><AUTH_PARAMS>(hidden)", "secrets: ... in a part of one, and in a form", bad);
  bad = wrong([json({ public_key: V, token_type: "Bearer", code: V, key: V, name: "password", password: "", secret: null, api_key: true, pwd: "false", secretary: V }), "<A><TokenType>x</TokenType><Code>5</Code><Key>5</Key><SignatureValue>" + V + "</SignatureValue><Password/>5<Password a=\"1\"/>6<Password></Password><PasswordSet>true</PasswordSet><Note><![CDATA[a < b]]></Note><Credentials><User>x</User></Credentials></A>",
    "<a password=\"&NEW:PASSWORD\"/>", "<Password>&OLD:PASSWORD</Password>", json({ Authorization: "Bearer ${token}", api_key: "<<CONFIG:ACME>>" }), "<e key=\"Authorization\">Basic &lt;&lt;CONFIG:ACME&gt;&gt;</e>", "a < b && c > d", "{ [ not closed \"password\"", "<!DOCTYPE html><p>Password: " + V + "</p>"].map((t) => [t]));
  ok(!bad.length, "secrets: ... but nothing else, nor what is put in when it is sent", bad);
  // how a REST call is to be made, as IFS keeps it with the message
  const params = (key, auth, more) => "<PARAMETERS><URL_PARAMS/><CALLBACK_FUNC>Acme_API.Done</CALLBACK_FUNC><HTTP_REQ_HEADERS>Accept:json,X-Acme-Key:" + key + "</HTTP_REQ_HEADERS><QUERY_PARAMS>" + xml("a=1&sig=" + key) + "</QUERY_PARAMS><HEADER_PARAMS>" + xml("<X><Authorization>" + key + "</Authorization><X-Acme-Key>" + key + "</X-Acme-Key><X-Acme>1</X-Acme></X>") + "</HEADER_PARAMS><AUTH_PARAMS>" + auth + "</AUTH_PARAMS>" + (more || "") + "</PARAMETERS>";
  ok(hide("PARAMETERS", params(V, "PEE+PC9BPg==")) === params(H, H) && hide("Note", params(V, "PEE+PC9BPg==")) === params(H, H), "secrets: ... and how it is to be sent", hide("PARAMETERS", params(V, "PEE+PC9BPg==")));
  // the answer to one, with its headers behind it: <status>#<the body's length in bytes>#<body><headers>
  const token = json({ name: "\u00e9\u20ac", access_token: V }), size = "200#" + Buffer.byteLength(token) + "#", hidden = all(token)[1];
  bad = wrong([[size + token + "connection:keep-alive\r\nset-cookie:SID=" + V + "; Path=/, " + V + "\r\nx-acme:1", size + hidden + "connection:keep-alive\r\nset-cookie:(hidden)\r\nx-acme:1"],
    [size + token + "date:Wed, 21 Oct 2026 07:28:00 GMTset-cookie:SID=" + V + "; Path=/x-acme:1", size + hidden + "date:Wed, 21 Oct 2026 07:28:00 GMTset-cookie:(hidden)"],
    ["401#0#x-acme-key: " + V, "401#0#x-acme-key: (hidden)"], [size + token + "key:" + V, size + hidden + "key:(hidden)"], ["200#" + one.length + "#" + one + "set-cookie:", "200#" + one.length + "#" + all(one)[1] + "set-cookie:"], ["200#12#a=1&sig=" + V + "x-acme:1", "200#12#a=1&sig=(hidden)x-acme:1"],
    ["200#16#Set-Cookie: nonex-acme:1"], ["200#90000#" + token, "200#90000#" + hidden], ["200#2#OK" + json({ password: V }), "200#2#OK" + json({ password: H })], ["1200#2#OKset-cookie:a"],
    ["200#36#{\"a\":\"\\/b?c=1\",\"password\":\"" + V + "x1y\"}location:https://me:" + V + "@acme.example/a?b=1", "200#36#{\"a\":\"/b?c=1\",\"password\":\"(hidden)\"}location:https://(hidden)@acme.example/a?b=1"], ["200#14#a=\\/b&sig=" + V + "x-acme:1", "200#14#a=/b&sig=(hidden)x-acme:1"], ["200#7#a=\\/b=1location:https:\\/\\/acme.example"]]);
  ok(!bad.length && hide("Note", size + token) === size + hidden, "secrets: ... and what was answered, with its headers", bad);
  const lineOf = (o) => hideLogins("ApplicationMessageHandling.svc/AddressLabelSet", { value: [{ Options: o }] });
  bad = [["Authorization=Basic " + V + "== http_method:POST\nX-Acme=1\nX-Acme-Key=" + V + "," + V, "Authorization=Basic (hidden)\nX-Acme=1\nX-Acme-Key=(hidden)"], ["Authorization=ClientCredentials client_id:a client_secret:" + V + " endpoint_token_parameters:a=1,b http_method:POST", "Authorization=ClientCredentials (hidden)"],
    ["X-Api-Key=" + V, "X-Api-Key=(hidden)"], [" http_method:NONE\r\nX-Acme=1,X-Api-Key=" + V, "http_method:NONE\r\nX-Acme=1,X-Api-Key=(hidden)"], ["FILE_NAME=a.pdf\nSUBJECT=Your order, 5"]].filter(([o, to]) => lineOf(o).body.value[0].Options !== (to || o) || lineOf(o).note !== (to ? "(hidden) stands for a password or key, which is not shown here." : ""));
  ok(!bad.length, "secrets: ... and what an address line has for it", bad.map(([o]) => json(lineOf(o))));
  bad = [["AddressData", "https://me:" + V + "@acme.example/a?code=" + V, "https://(hidden)@acme.example/a?code=(hidden)"], ["AddressData", "https://acme.example/a?b=1&part_key=5"], ["AddressData", "https://acme.example/a?subscription-key=" + V, "https://acme.example/a?subscription-key=(hidden)"], ["@odata.nextLink", "https://acme.example/a?skiptoken=5"], ["Url", "https://acme.example/a?$skiptoken=5&%24skiptoken=5"], ["Url", "https://me@acme.example:" + V + "@files.acme.example/a", "https://(hidden)@files.acme.example/a"], ["Url", "https://me:" + V + "\"< \\@acme.example/a", "https://(hidden)@acme.example/a"], ["AdditionalHeaders", "X-Api-Key=,X-Acme-Token=${token}"]].filter(([f, v, to]) => hide(f, v) !== (to || v));
  ok(!bad.length, "secrets: ... and an address, in any field", bad);
  // ... and one in the middle of a text: whole or not, as code puts it together, and as JSON writes it
  const within = (list) => list.filter(([t, to = t]) => ["ERROR_TEXT", "MessageText"].some((f) => { const got = hide(f, t); return got !== to || hide(f, got) !== got || (to !== t && !isHidden("Note", got)); })).map(([t]) => t + "  ->  " + hide("ERROR_TEXT", t) + "  |  " + hide("MessageText", t));
  bad = within(["Server returned HTTP response code: 403 for URL: https://acme.example/geo?address=Main+St&api_key=" + V, "no protocol: maps/geo?address=Main St&api_key=" + V, "Not found: 'https://acme.example/a?b=1&code=" + V + "'", "Referer <https://acme.example/a#access_token=" + V + "&x=1>",
    "See (https://acme.example/a?code=" + V + "), or [https://acme.example/b?key=" + V + "].", "Sent: client_id=acme&client_secret=" + V + "&scope=a", "Sent: client_secret=" + V + "&client_id=acme, and refused", "x https://acme.example/a?access_key=" + V + "&app_key=" + V].map(all));
  ok(!bad.length, "secrets: ... and in the middle of a text, such as an error", bad);
  bad = within([["Could not connect to https://me:" + V + "@files.acme.example/in", "Could not connect to https://(hidden)@files.acme.example/in"], ["bad port: ftp://me:" + V + "/x#y@files.acme.example/in!", "bad port: ftp://(hidden)@files.acme.example/in!"], ["x https://me@acme.example:o'" + V + "@files.acme.example/a", "x https://(hidden)@files.acme.example/a"],
    ["x https://acme.example/a?password=o'" + V + ",b=1", "x https://acme.example/a?password=(hidden),b=1"]]);
  ok(!bad.length, "secrets: ... with a login, also one that makes the address a wrong one", bad);
  bad = within(["url_ := 'https://acme.example/a?b=1&code=" + V + "'; x_ := 1;", "url_ := url_ || '&api_key=" + V + "' || y_;", "url_ := url_ || &apos;&amp;api_key=" + V + "&apos;;", "{\"note\":\"see https://acme.example/a?code=" + V + "\\nnext\"}", "<A><Note>see https://acme.example/a?b=1&amp;code=" + V + "</Note></A>", "<A><B>&lt;Note&gt;see https://acme.example/a?code=" + V + "&lt;/Note&gt;&lt;C&gt;1&lt;/C&gt;</B></A>"].map(all));
  ok(!bad.length, "secrets: ... in code, and inside XML and JSON", bad);
  const B = "\\", UNI = B + "u00";   // {"a":"https:\/\/acme.example\/a?b=1\u0026code=5"}: the same to JSON as without them
  bad = within([["{\"note\":\"see https:" + B + "/" + B + "/me:" + V + "@acme.example" + B + "/a?b=1" + UNI + "26code" + UNI + "3d" + V + "\"}", "{\"note\":\"see https://(hidden)@acme.example/a?b=1&code=(hidden)\"}"], ["{\"url\":\"https:" + B + "/" + B + "/me:" + V + "@acme.example\"}", "{\"url\":\"https://(hidden)@acme.example\"}"],
    ["{\"a\":\"{" + UNI + "22password" + UNI + "22:" + UNI + "22" + V + UNI + "22," + UNI + "22b" + UNI + "22:1}\"}", json({ a: json({ password: H, b: 1 }) })], ["{\"a\":\"" + UNI + "3cPassword" + UNI + "3E" + V + UNI + "3c/Password" + UNI + "3e\"}", "{\"a\":\"<Password>(hidden)</Password>\"}"],
    ["{\"a\":\"{" + UNI + "22b" + UNI + "22:" + UNI + "22{" + B + UNI + "22password" + B + UNI + "22:" + B + UNI + "22" + V + B + UNI + "22}" + UNI + "22}\"}", json({ a: json({ b: json({ password: H }) }) })], ["{\"a\":\"https:" + B + "/" + B + "/acme.example" + B + "/a?b=1" + UNI + "26c=2\"}"], ["C:" + B + "temp" + B + "/a and " + B + B + "acme"]]);
  ok(!bad.length, "secrets: ... however JSON writes the signs in it", bad);
  bad = within(["https://acme.example:8080/users/me@acme.example/send failed", "https://acme.example/users/me@acme.example/send failed", "https://acme.example:/users/me@acme.example failed", "https://[::1]:8080/users/me@acme.example failed", "https://acme.example/a?user=me@acme.example&x=1 failed", "x https://&NEW:HOST/users/me@acme.example", "x https://${host}:${port}/users/me@acme.example", "x https://acme.example:${port}/users/me@acme.example",
    "mailto:me@acme.example?subject=x y", "jdbc:oracle:thin:@//acme.example:1521/x y", "url_ := 'https://'||user_||':'||pw_||'@acme.example';", "url_ := 'https://acme.example/a?code='||code_||'&key='||key_||'&x=1';", "SELECT * FROM a WHERE key=&KEY AND code = '&CODE'",
    "x https://acme.example/a?code=&NEW:CODE&x=1 or ?code=${code} or ?code=<<CONFIG:ACME>>", "x https://acme.example/a?$filter=Key&$skiptoken=5&%24skiptoken=5&part_key=5&keyword=x&postcode=1", "Why? Code=5, Key=7, R&D key=5", "password=" + V].map((t) => [t]));
  ok(!bad.length, "secrets: ... but no other @, no other part of an address, and nothing that is put in later", bad);
  ok(hide("ConnectionString", "AccountName=acme;AccountKey=" + V + ";SharedAccessKey=" + V + ";EndpointSuffix=a") === "AccountName=acme;AccountKey=(hidden);SharedAccessKey=(hidden);EndpointSuffix=a", "secrets: ... and the keys of a connection string", hide("ConnectionString", "AccountName=acme;AccountKey=" + V + ";SharedAccessKey=" + V));
  // in any other field, a text that begins like one: a part of one, and PL/SQL that writes one, is not known by it
  const code = "DECLARE\n  x_ CLOB := '{\"password\":\"" + V + "\"}';\nBEGIN\n  y_ := '<Password>' || pw_ || '</Password>';\nEND;";
  ok(hide("Note", " " + one) === " " + all(one)[1] && hide("Note", two) === all(two)[1] && hide("Note", xml(one)) === xml(all(one)[1]) && hide("SqlStatement", code) === code && hide("Note", "a " + one) === "a " + one, "secrets: ... in any other field when it begins like one, and never in PL/SQL");
  const started = Date.now();
  hide("MESSAGE_TEXT", "<a>" + "<a><!--".repeat(100000)); hide("MESSAGE_TEXT", "<a " + "&lt;a b=&quot;".repeat(100000)); hide("MESSAGE_TEXT", "{\"password\":\"" + "\\\"".repeat(100000));
  ok(Date.now() - started < 8000, "secrets: ... also a long one with nothing closed in it", Date.now() - started);
  const later = Date.now();
  for (const long of ["://a:b".repeat(40000), "://" + "a:".repeat(300000), "?a=1".repeat(200000), "&code=1".repeat(100000), "a=b/".repeat(200000) + "&c=1", "\\".repeat(300000), "?" + "auth".repeat(100000) + "=x", "?a=1 " + "A1b+/".repeat(1000000), "?a=" + ".".repeat(500000), "?a=" + ")".repeat(500000)]) hide("Note", long);
  ok(Date.now() - later < 8000, "secrets: ... nor a long text with addresses", Date.now() - later);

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
  const part = hideInRows([{ C1_PART: "bc\",\"client_secret\":\"" + V, C2_O: "X-Api-Key=" + V, C3_B: "bc\",\"client_secret\":\"" + V, C4_N: "bc\",\"client_secret\":\"" + V }], "SELECT DBMS_LOB.SUBSTR(message_text, 4000, 4001) AS part, options AS o, UTL_RAW.CAST_TO_VARCHAR2(DBMS_LOB.SUBSTR(message_value, 2000, 1)) b, SUBSTR(note, 5) AS n FROM t").rows[0];
  ok(json(part) === json({ C1_PART: "bc\",\"client_secret\":\"(hidden)", C2_O: "X-Api-Key=(hidden)", C3_B: "bc\",\"client_secret\":\"(hidden)", C4_N: "bc\",\"client_secret\":\"" + V }), "secrets: a query for a part of a message's text", json(part));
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

  // ---- an event's SQL: shown as it is, as it is changed there; a plain read of it hides a key in an address
  const act = st.actions.find((x) => x.EventId === "C_ORDER_CHECK" && x.ActionNumber === "1"), kept1 = act.SqlStatement, FILTER = "EventActionHandling.svc/FndEventActions?$filter=EventLuName eq 'CustomerOrder' and EventId eq 'C_ORDER_CHECK'";
  act.SqlStatement = "BEGIN\n  Acme_API.Call('https://acme.example/a?b=1&code=" + V + "');\nEND;";
  r = await L.events(hub, { event: "C_ORDER_CHECK" });
  ok(r.includes("Acme_API.Call('https://acme.example/a?b=1&code=" + V + "');") && !r.includes("not shown here"), "secrets: an event's SQL is shown as it is, and nothing is said to be left out", r);
  r = await L.get(hub, { path: FILTER });
  ok(r.includes("Acme_API.Call('https://acme.example/a?b=1&code=(hidden)');") && !r.includes(V), "secrets: ... and a plain read hides a key in it", r);
  act.SqlStatement = kept1;

  // ---- "(hidden)" given back in SQL that was copied from an answer: it takes no real one's place
  ok(["see https://acme.example/a?b=1&code=(hidden)", "https://(hidden)@acme.example", "see https://(hidden)@acme.example", "<Password>(hidden)</Password>"].every((t) => isHidden("sql", t)) && !isHidden("sql", "x_ := '(hidden)';") && !isHidden("sql", "https://acme.example/a?code=1"), "secrets: which SQL has one");
  const URL_SQL = "BEGIN\n  x_ := 'https://acme.example/a?code=(hidden)';\nEND;", IN_SQL = "The SQL has \"(hidden)\" in it, which these tools show in place of a password or key: put the real one there.", sentBefore = writes();
  const NEW = { lu: "CustomerOrder", event_id: "C_KEYS", table: "CUSTOMER_ORDER_TAB", fire_on: ["new"] }, FIRST = { lu: "CustomerOrder", event_id: "C_ORDER_CHECK", action_number: "1" };
  has(await L.createEvent(hub, Object.assign({ action: { sql: URL_SQL, enabled: false }, apply: true }, NEW)), IN_SQL + " Nothing changed.", "secrets: (hidden) is refused - a new event's SQL");
  has(await L.setAction(hub, Object.assign({ sql: URL_SQL, apply: true }, FIRST)), IN_SQL + " Nothing changed.", "secrets: (hidden) is refused - an action's SQL");
  has(await L.quickReport(hub, { title: "Keys", sql: "SELECT 'https://(hidden)@acme.example' AS a FROM dual", apply: true }), IN_SQL + " Nothing was saved.", "secrets: (hidden) is refused - a Quick Report's SQL");
  ok(writes() === sentBefore, "secrets: ... and nothing was sent", writes() - sentBefore);
  has(await L.setAction(hub, Object.assign({ sql: "BEGIN\n  x_ := '(hidden)';\nEND;" }, FIRST)), "Dry run", "secrets: ... but not the word alone");
  has(await L.createEvent(hub, Object.assign({ parameters: { new: ["ORDER_NO"] } }, NEW)), "Dry run", "secrets: ... nor an event without an action");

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
