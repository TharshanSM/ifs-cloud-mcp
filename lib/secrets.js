"use strict";
// Passwords and keys. No answer shows one, and no CSV file gets one: "(hidden)" stands in its place.
//   a field          is one by its name. Of the 25.1.3 source's this finds 36 (Password, PassPhrase,
//                    ClientSecret, ApiKey, MailAccessToken, EncryptionKey, Credential …), but not what
//                    is about one (PasswordType, SecretName), nor the hundreds of other …Key fields
//   part of a value  headers, a request's parameters and addresses can hold one (Authorization=…,
//                    client_secret=…, https://user:password@…): only that part is hidden
//   a named value    where one field of a row says what the value in another is: a change in the
//                    history log (COLUMN_NAME with OLD_VALUE and NEW_VALUE), a setting (PARAMETER_NAME
//                    with PARAMETER_VALUE)

const HIDDEN = "(hidden)";
const text = (v) => (v == null ? "" : String(v)).trim();
// as IFS encrypts some of them itself when it saves
const encrypted = (v) => typeof v === "string" && /^[\^#]\t/.test(v);

// ---------------------------------------------------------------- part of a value
const PART = /auth|passw|pwd|secret|api[-_ ]?key|token|signature|cookie|session|credential|^(sig|code|key)$/i;
const HEADERS = /[,\r\n]+/, QUERY = /[&,;\r\n]+/;
const LOGIN_IN_URL = /^([a-z][a-z0-9+.-]*:\/\/)[^/?#@]*@/i;
const nameOf = (part) => part.split(/[:=]/)[0].trim();
const nameIsSecret = (name) => PART.test(name);
const hideParts = (v, by) => text(v).split(new RegExp("(" + by.source + ")")).map((p) => (nameIsSecret(nameOf(p)) && /[:=]/.test(p) ? /^[^:=]*[:=]\s*/.exec(p)[0] + HIDDEN : p)).join("");
// kind: headers, query or url; any other value comes back as it is
function hideIn(kind, v) {
  if (kind === "headers") return hideParts(v, HEADERS);
  if (kind === "query") return hideParts(v, QUERY);
  if (kind === "url") { const t = text(v).replace(LOGIN_IN_URL, "$1" + HIDDEN + "@"), i = t.indexOf("?"); return i < 0 ? t : t.slice(0, i + 1) + hideParts(t.slice(i + 1), QUERY); }
  return v;
}

// ---------------------------------------------------------------- a field
const SECRET = /password|passwd|pwd|passphrase|secret(?!ar)|credential|apikey|(encryption|private|prv|shared)key|(^|_|access|refresh|bearer|session|user|offline|auth|api)token$|^(mapparameters|behavioranalytkey)$/i;   // the last: system parameters
const ABOUT = /(Type|Label|Name|DisplayText|File|Time)$/;
// not a …Header, which is a caption or a message's text, nor other AddressData, a postal address
const KINDS = [[/headers$|headers?params?$/i, "headers"], [/(query|endpoint|url)\w*param(eter)?s?$|connectionstring$|customaddressdata$/i, "query"], [/ur[li]$|endpoint$/i, "url"],
  [/^(c\d+)?(column|field|attribute|attr|param(eter)?|property|setting|variable)$|(column|field|attribute|attr|param(eter)?|property|setting|variable)(name|id)$/i, "name"], [/[Vv]alues?$|Vals?$/, "value"]];
// ApiKey, also as "Api Key", as a view's API_KEY and as a Quick Report's C1_API_KEY
function spelled(name) {
  const n = String(name);
  return [n, (/[a-z]/.test(n) ? n : n.toLowerCase()).replace(/(?:^|[\s_.-]+)(\w)/g, (m, c) => c.toUpperCase())];
}
// secret, or what can hold one: headers, query, url; name and value, as above; null for any other field
function kind(name) {
  const as = spelled(name), is = (re) => as.some((n) => re.test(n));
  return is(SECRET) && !is(ABOUT) ? "secret" : (KINDS.find(([re]) => is(re)) || [])[1] || null;
}
const kinds = new Map();   // field -> its kind: an export asks for each of its cells
const kindOf = (field) => { if (!kinds.has(field)) kinds.set(field, kind(field)); return kinds.get(field); };
const holds = (k) => !!k && k !== "name" && k !== "value";

// The password or key that a row's …Value fields are of, by its name. A field such as ColumnName or
// Parameter says it; where there is none, any short text of the row can (Description: "Mail password"),
// and so can what was asked for (WHERE column_name = 'API_KEY').
// row: [[field, value], …]; asked: the names in what was asked
const LIKELY = /pass|pwd|secret|credential|key|token|header|param|connection|address|ur[li]|end.?point/i;   // most texts are none: an export has millions
const SHORT = /^(?!.*(?:[^\s_.-]pwd|pwd(?!\d*$)))[\w$.-]+( [\w$.-]+){0,2}$/i;   // PWD as its last word only: a part number or a ROWID can have these letters
function valuesOf(row, asked) {
  if (!row.some(([field]) => kindOf(field) === "value")) return undefined;
  const texts = row.filter(([field, v]) => typeof v === "string" && kindOf(field) !== "value");
  let names = texts.filter(([field, v]) => kindOf(field) === "name" && /\D/.test(v)).map(([, v]) => v);   // a number is no name
  if (!names.length) names = texts.map(([, v]) => v).concat(asked).filter((n) => n.length < 100 && LIKELY.test(n) && SHORT.test(n));
  names = names.map((n) => [n, kind(n)]);
  return (names.find(([, k]) => k === "secret") || names.find(([, k]) => holds(k)) || [])[0];
}

// A field's value as it may be shown. Empty stays empty, and a yes or no is no password; what IFS has
// encrypted is one, whatever its field. whose: what valuesOf says of its row.
function hide(name, v, whose) {
  if (v == null || v === "") return v;
  if (encrypted(v)) return HIDDEN;
  const k = kindOf(whose && kindOf(name) === "value" ? whose : name);
  if (k === "secret") return /^(true|false|yes|no|y|n)$/i.test(v) ? v : HIDDEN;
  if (!holds(k) || typeof v !== "string") return v;
  const t = hideIn(k, v);
  return t === v.trim() ? v : t;
}

module.exports = { HIDDEN, kindOf, holds, valuesOf, hide, hideIn, nameIsSecret };
