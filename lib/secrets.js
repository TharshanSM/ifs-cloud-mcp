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
//   inside a text    XML and JSON, as an integration message is: its elements, attributes and names
//                    are gone through by the same rules, and so are the headers behind an answer;
//                    and a web address anywhere in a text, such as an error, a note or code

const HIDDEN = "(hidden)";
const text = (v) => (v == null ? "" : String(v)).trim();
// as IFS encrypts some of them itself when it saves
const encrypted = (v) => typeof v === "string" && /^[\^#]\t/.test(v);

// ---------------------------------------------------------------- part of a value
const PART = /auth|passw|pwd|secret|(api|app|access|account|subscription|functions)[-_ ]?key|token|signature|cookie|session|credential|^(sig|code|key)$/i;
const HEADERS = /[,\r\n]+/, QUERY = /[&,;\r\n]+/, LINE = /[\r\n]+/, FORM = /&/;
const LOGIN_IN_URL = /^([a-z][a-z0-9+.-]*:\/\/)[^/?#]*@/i;
const nameOf = (part) => part.split(/[:=]/)[0].trim();
const nameIsSecret = (name) => PART.test(name) && !/^(?:\$|%24)/.test(name);   // $skiptoken is OData's own
// a header is one too by any name with key at its end (X-Acme-Key); what is shown of it: its name, and the kind of login
const isPart = (name, by) => nameIsSecret(name) || ((by === HEADERS || by === LINE) && /key$/i.test(name));
const BEFORE = /^[^:=]*[:=]\s*/, LOGIN_KIND = /^(?:basic|bearer|digest|azure ?shared ?key|clientcredentials|ropc)\s+/i;
// one without a value has nothing to hide, nor has one whose value is put in when it is sent
function hidePart(p, by) {
  const name = nameOf(p), before = isPart(name, by) && BEFORE.exec(p);
  if (!before) return p;
  const v = p.slice(before[0].length), login = /auth/i.test(name) && LOGIN_KIND.exec(v);
  return !v || VARIABLE.test(v) ? p : before[0] + (login ? login[0] : "") + HIDDEN;
}
const hideParts = (v, by) => text(v).split(new RegExp("(" + by.source + ")")).map((p) => hidePart(p, by)).join("");
// kind: headers, query, url, options (an integration message's: a header a line, or some with commas between) or
// document; any other value comes back as it is
function hideIn(kind, v) {
  if (kind === "document") return IS_FORM.test(v) ? hideParts(v, FORM) : inDocument(v);
  if (/^(headers|query|url|options)$/.test(kind) && IS_XML.test(v)) return inDocument(v, true);
  if (kind === "headers") return hideParts(v, HEADERS);
  if (kind === "options") return text(v).replace(/[^\r\n]+/g, (l) => hideParts(l, isPart(nameOf(l), LINE) ? LINE : HEADERS));
  if (kind === "query") return hideParts(v, QUERY);
  if (kind === "url") { const t = text(v).replace(LOGIN_IN_URL, "$1" + HIDDEN + "@"), i = t.indexOf("?"); return i < 0 ? t : t.slice(0, i + 1) + hideParts(t.slice(i + 1), QUERY); }
  return v;
}

// ---------------------------------------------------------------- an address anywhere in a text
// Also one that is not whole, which is what an error is often about ("no protocol: acme/a?api_key=…"), or
// that code puts together ('&api_key=…'), and a form as it was sent. A text is gone through word by word.
const WORD = /[^\s"'<>\\]+(?:'(?=\w)[^\s"'<>\\]*)*/g, ASKS = /[?#&](?:amp;)*[\w.%+$~[\]-]+=/;
// user:password@ up to the last @ before the path. One with a / ? or # in the password is no right address, so
// that one goes by its :, unless a port follows it: https://acme.example:8080/users/me@acme.example has no login
const LOGIN_INSIDE = /:\/\/(?:[^\s/?#"'<>\\]*(?:'(?=\w)[^\s/?#"'<>\\]*)*|[^\s/?#:"'<>\\&{}$[]+:(?!\d*(?:[/?#\s]|$)|[{$&])[^\s"'<>\\]{0,300})@/g;
// where a word ends without the sentence's signs; a bracket is one of them when the word does not open it
function wordEnd(w, from) {
  const part = w.slice(from), over = Object.fromEntries(["()", "[]", "{}"].map(([open, close]) => [close, part.split(close).length - part.split(open).length]));
  let to = w.length;
  for (; to > from; to--) {
    const c = w[to - 1];
    if (over[c] > 0) over[c]--; else if (!".,;:!?".includes(c)) break;
  }
  return to;
}
function inText(v) {
  const t = v.replace(LOGIN_INSIDE, "://" + HIDDEN + "@");
  return !ASKS.test(t) ? t : t.replace(WORD, (w) => {
    const m = ASKS.exec(w);
    if (!m) return w;
    const from = w[m.index] === "&" && w.slice(0, m.index).includes("=") ? 0 : m.index + 1, to = wordEnd(w, from);   // a form begins with a name of its own
    return w.slice(0, from) + hideParts(w.slice(from, to), QUERY) + w.slice(to);
  });
}
// JSON can write some signs with a \: https:\/\/acme.example\/a?b=1\u0026code=5, and a text in it as {\u0022password\u0022: …
const SIGNS = { 22: "\"", 26: "&", 27: "'", "3c": "<", "3d": "=", "3e": ">" };
const plainly = (t) => t.replace(/(?<!\\)(\\+)(?:(\/)|u00(2[267]|3[cde]))/gi, (m, slashes, slash, sign) => slash || (sign === "22" ? "\\".repeat(2 * slashes.length - 1) : "") + SIGNS[sign.toLowerCase()]);

// ---------------------------------------------------------------- a field
const SECRET = /password|passwd|pwd|passphrase|secret(?!ar)|credential|apikey|(encryption|private|prv|shared|subscription|functions)key|(^|_|access|refresh|bearer|session|user|offline|auth|api)token$|^authparams?\d*$|^(mapparameters|behavioranalytkey)$/i;   // the last: system parameters
const ABOUT = /(Type|Label|Name|DisplayText|File|Time)$/;
// not a …Header, which is a caption or a message's text, nor other AddressData, a postal address
const KINDS = [[/^(c\d+)?(message(text|value)|parameters)$/i, "document"], [/^(c\d+)?options$/i, "options"], [/headers$|headers?params?$/i, "headers"], [/(query|endpoint|url)\w*param(eter)?s?$|connectionstring$|customaddressdata$/i, "query"], [/ur[li]$|endpoint$/i, "url"],
  [/^(c\d+)?(column|field|attribute|attr|param(eter)?|property|setting|variable)$|(column|field|attribute|attr|param(eter)?|property|setting|variable)(name|id)$/i, "name"], [/[Vv]alues?$|Vals?$/, "value"]];
// ApiKey, also as "Api Key", as a view's API_KEY and as a Quick Report's C1_API_KEY
function spelled(name) {
  const n = String(name);
  return [n, (/[a-z]/.test(n) ? n : n.toLowerCase()).replace(/(?:^|[\s_.-]+)(\w)/g, (m, c) => c.toUpperCase())];
}
// secret, or what can hold one, as in hideIn; name and value, as above; null for any other field
function kind(name) {
  const as = spelled(name), is = (re) => as.some((n) => re.test(n));
  return is(SECRET) && !is(ABOUT) ? "secret" : (KINDS.find(([re]) => is(re)) || [])[1] || null;
}
const kinds = new Map();   // field -> its kind: an export asks for each of its cells
const kindOf = (field) => { if (kinds.size > 5000) kinds.clear(); if (!kinds.has(field)) kinds.set(field, kind(field)); return kinds.get(field); };   // a document can have any number of names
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
  if (holds(k)) return byKind(k, v);
  if (typeof v !== "string" || /^@/.test(name)) return v;   // @odata.nextLink is to be read on with
  return byKind(IS_DOCUMENT.test(v) ? "document" : IS_URL.test(v) ? "url" : "text", v);
}
function byKind(k, v) {
  if (k === "secret") return /^\s*(true|false|yes|no|y|n)?\s*$/i.test(v) ? v : HIDDEN;
  if (typeof v !== "string") return v;
  const a = k === "document" ? answerOf(v) : null;
  if (a) {
    const body = byKind(k, a.body), headers = inText(inDocument(a.headers)).replace(/[^\r\n]+/g, hideRest);
    return body === a.body && headers === a.headers ? v : a.before + body + headers;
  }
  const given = plainly(v), t = inText(hideIn(k, given));
  return t === given || t === given.trim() ? v : t;
}

// ---------------------------------------------------------------- inside XML and JSON
// Also where one is a text in another (&lt;Password&gt;, \"password\"), and where what was read begins or
// ends inside one. any: in a request's headers and parameters, as IFS keeps them with a message
// (<HEADER_PARAMS>&lt;X&gt;&lt;X-Acme-Key&gt;…), where a name is taken as a header's.
const IS_XML = /^\s*(?:<|&(?:amp;)*lt;)[\w!?]/, IS_DOCUMENT = /^\s*(?:[<{[]|&(?:amp;)*lt;|[1-5]\d\d#\d+#)/, IS_FORM = /^\s*[\w.%+-]+=[^&\s]*(?:&[\w.%+-]+=[^&\s]*)+\s*$/, IS_URL = /^\s*[a-z][a-z0-9+.-]*:\/\/\S+\s*$/i;
const HERE = /^(proxy[-_]?)?authorization$|^(set[-_]?)?cookie$|token$/i;   // as a field of IFS these say something else
const ruleOf = (name, any) => (HERE.test(name) || (any && isPart(name, HEADERS)) ? "secret" : holds(kindOf(name)) ? kindOf(name) : null);
// the same by another value that says what this one is of: <Header name="Authorization" value="…"/>
const named = (n, any) => (n && n.length < 100 && SHORT.test(n) ? ruleOf(n, any) : null);
const beside = (t, at, re, any) => named((re.exec(t.slice(Math.max(0, at - 300), at)) || []).pop(), any);
// what an event action or a workflow puts in when it runs is none: &NEW:PASSWORD, Bearer ${token}, <<CONFIG:KEY>>
const VARIABLE = /^\s*(?:(?:basic|bearer)\s+)?(?:&(?:NEW|OLD):\w+|[$#]\{[^}]*\}|(?:<|&lt;){2}CONFIG:\w+(?:>|&gt;){2})\s*$/i;
const byRule = (rule, v) => (rule === "secret" && VARIABLE.test(v) ? v : byKind(rule, v));

const S = "(?:\\s|\\\\[nrt])", Q = "\\\\{0,7}[\"']|&(?:amp;)*(?:quot|apos);";
const ATTRIBUTE = new RegExp("([\\w.-]+)(" + S + "*=" + S + "*)(" + Q + ")((?:(?!\\3)[\\s\\S])*)(\\3|$)", "g");
const NAMING = /^(name|key|id|type|field|param(eter)?|property|attribute)$/i;
// <a b="c">text, &lt;a b=&quot;c&quot;&gt;text and once more: its <, name, attributes, >, what is before the text, <![CDATA[, the text
const TAGS = ["", "&", "&amp;"].map((amp) => {
  const lt = amp ? amp + "lt;" : "<", gt = amp ? "(?:" + amp + "gt;|>)" : ">";
  return new RegExp("(" + lt + "(?:[\\w.-]+:)?)([A-Za-z_][\\w.-]*)((?:" + S + "+[\\w.:-]+" + S + "*=" + S + "*(" + Q + ")(?:(?!\\4)[^<])*(?:\\4|$))*)(" + S + "*/?(?:" + gt + "|$))"
    + "((?:\\s|" + lt + "!--(?:(?!--)[\\s\\S])*--" + gt + ")*)(?:(" + lt + "!\\[CDATA\\[)([\\s\\S]*?)(?=\\]\\]" + gt + "|$)|((?:(?!" + lt + ")[^<])*))", "g");
});
const TAG_BEFORE = /(?:>|&(?:amp;)*gt;)\s*([^<>&]{1,100}?)\s*(?:<|&(?:amp;)*lt;)\/[\w.:-]+(?:>|&(?:amp;)*gt;)\s*$/;
function inXml(t, any) {
  for (const tags of TAGS) t = t.replace(tags, (all, open, name, attrs, quote, close, gap, cdata = "", inside, plain, at, whole) => {
    const v = cdata ? inside : plain, given = attrs ? [...attrs.matchAll(ATTRIBUTE)] : [];
    const said = given.filter((a) => NAMING.test(a[1])).map((a) => named(a[4], any)).find(Boolean);
    const kept = given.length ? attrs.replace(ATTRIBUTE, (one, n, is, q, x, end) => { const rule = ruleOf(n) || (kindOf(n) === "value" && said); return rule ? n + is + q + byRule(rule, x) + end : one; }) : attrs;
    const rule = /\//.test(close) ? null : ruleOf(name, any) || said || (kindOf(name) === "value" && beside(whole, at, TAG_BEFORE, any));
    return open + name + kept + close + gap + cdata + (rule ? byRule(rule, v) : v);
  });
  return t;
}

// where a JSON text that began with this quote ends: \" is a quote inside it, and \\\" is one inside a text in it
const ends = (slashes, own) => slashes % 2 === 0 || (own > 0 && ends((slashes - 1) / 2, (own - 1) / 2));
function endOf(t, from, quote) {
  const mark = quote.replace(/\\/g, ""), own = quote.length - mark.length;
  for (let i = t.indexOf(mark, from); i >= 0; i = t.indexOf(mark, i + 1)) {
    let n = 0;
    while (i - n > from && t[i - n - 1] === "\\") n++;
    if (ends(n, own)) return i - Math.min(n, own);
  }
  return t.length;
}
const PAIR = /(\\{0,7}"|&(?:amp;)*quot;)([\w .$@:-]{1,100})\1\s*:\s*/g, PAIR_BEFORE = /:\s*(\\{0,7}"|&(?:amp;)*quot;)([^"&\\]{1,100})\1\s*,\s*$/;
function inJson(t, any) {
  const pairs = new RegExp(PAIR);
  let out = "", done = 0, m;
  while ((m = pairs.exec(t))) {
    const quote = m[1], rule = ruleOf(m[2], any) || (kindOf(m[2]) === "value" && beside(t, m.index, PAIR_BEFORE, any));
    if (!rule) continue;
    const list = /^\[\s*/.exec(t.slice(pairs.lastIndex, pairs.lastIndex + 50)), at = pairs.lastIndex + (list ? list[0].length : 0);
    const number = rule === "secret" && !list && /^-?\d[\d.e+-]*/i.exec(t.slice(at, at + 50));
    if (!number && !t.startsWith(quote, at)) continue;   // an object: its own names say it
    const from = number ? at : at + quote.length;
    const end = number ? at + number[0].length : list ? Math.max(from, t.lastIndexOf(quote, (t.indexOf("]", from) + 1 || t.length + 1) - 1)) : endOf(t, from, quote);
    const v = t.slice(from, end), lines = /^(headers|options)$/.test(rule) ? v.replace(/(?:\\+[rn])+/g, "\n") : v;   // a header a line
    const shown = number ? quote + HIDDEN + quote : byRule(rule, lines);
    if (shown !== lines) { out += t.slice(done, from) + (lines === v ? shown : shown.replace(/\n/g, "\\n")); done = end; }
    pairs.lastIndex = end;
  }
  return out + t.slice(done);
}
const inDocument = (v, any) => inJson(inXml(v, any), any);

// The answer to a REST call, as IFS keeps it when its headers are asked for too: <status>#<the body's length
// in bytes>#<body><headers>. How the headers are kept apart is not known, so of a line with a password or
// key among them nothing is shown from there on.
function answerOf(t) {
  const m = /^\s*([1-5]\d\d)#(\d+)#/.exec(t);
  if (!m) return null;
  const rest = Buffer.from(t.slice(m[0].length)), n = Number(m[2]);
  return { before: m[0], status: m[1], body: rest.subarray(0, n).toString(), headers: rest.subarray(n).toString() };
}
function hideRest(line) {
  const m = [...line.matchAll(/([\w-]+)\s*[:=]\s*(?=\S)/g)].find((x) => isPart(x[1], HEADERS));
  return m ? line.slice(0, m.index + m[0].length) + HIDDEN : line;
}

// "(hidden)" given back as a password or key, as in SQL that was copied from an answer.
const IN_ADDRESS = /:\/\/\(hidden\)@|[\w.%+$~[\]-]=\(hidden\)/;
const isHidden = (name, v) => String(v).indexOf(HIDDEN) >= 0 && (holds(kindOf(name)) || kindOf(name) === "value" || IS_DOCUMENT.test(v) || IS_URL.test(v) || IN_ADDRESS.test(v));

module.exports = { HIDDEN, kindOf, holds, valuesOf, hide, isHidden, hideIn, nameIsSecret };
