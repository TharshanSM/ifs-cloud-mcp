# What's new

Every release, newest first: what you can do now that you couldn't before,
what changed, and what was fixed. To update, see the README's
[Updating](README.md#updating).

## 0.3.7 — 2026-12-26

**Fixed**

- **Passwords and keys inside XML and JSON are hidden**, as in the text of an
  integration message, its headers and its address: `ifs_env_get`,
  `ifs_env_sql`, the files of `ifs_env_export_csv` and test runs give
  "(hidden)" for them too. Earlier versions showed them: if you read one that
  way, consider changing it.
- **Keys and logins in a web address** are hidden wherever it stands in a text,
  such as an error.
- **SQL with such a "(hidden)" in it** is refused for an event and a Quick
  Report: it would take the real key's place.

## 0.3.6 — 2026-12-25

**Fixed**

- **Passwords and keys are hidden in what is read**: `ifs_env_get`,
  `ifs_env_sql`, the files of `ifs_env_export_csv` and test runs give "(hidden)"
  for one, such as a routing address's `ApiKey`. Earlier versions showed them:
  if you read one that way, consider changing it.
- **In the history log and in settings too**, where one field names it and
  another has it, as `COLUMN_NAME` with `OLD_VALUE` and `NEW_VALUE`.
- **What IFS has encrypted is hidden**, whatever its field is called.

## 0.3.5 — 2026-12-24

**Fixed**

- **Fewer sign-in tabs**: a short network break while a sign-in is renewed, or
  several calls at the same time, no longer throws the sign-in away. The browser
  opens again only when IFS has ended it.
- **Signing in when IFS does not answer for a moment**: it is asked once more,
  and then the message says the real reason.
- **`"realm"` in `config.json`** is used when IFS names no realm, as the message
  says.

## 0.3.4 — 2026-12-23

**Fixed**

- **`ifs_env_get`, `ifs_env_sql`, `ifs_env_export_csv`** and a Quick Report's test
  run no longer show the login and keys of an event's REST action either; 0.3.3
  hid them in `ifs_env_events` only.

## 0.3.3 — 2026-12-23

**Fixed**

- **`ifs_env_events`** no longer shows the login, password and keys that a REST
  action of an event holds. Earlier versions wrote them into the chat: if you
  opened such an event with one, consider changing that login.

## 0.3.2 — 2026-12-23

**Fixed**

- **Lobby bar charts** sorted by a column's number (`ORDER BY 2 DESC`) are sorted
  by that column now; IFS took another one. A chart made before stays as it was
  saved: make it again, or write the column's name in Lobby Designer.
- **Queries** with a column OBJKEY, OBJID or OBJVERSION are answered again. IFS
  itself leaves those columns out; the answer now says so, and what to do.

## 0.3.1 — 2026-12-22

**Fixed**

- **Queries run at the same time** no longer fail or show each other's rows,
  also when two AI apps are open. They now run one after another.
- **Removing an event that a configuration package holds** works now; IFS
  refused to take the event's actions out of the package.

## 0.3.0 — 2026-12-17

**Added**

- **Tool groups.** `"tools"` in `config.json` (or `IFS_TOOLS`, or the Claude
  Desktop extension's *Tool groups* setting) picks what is offered: `live`
  (the default, everything below in earlier releases), `admin`, `source`, or
  `all`. Fewer tools leave more of each conversation for the work.
- **Admin group:** configuration packages (ACPs) and which one holds an item;
  workflows with their versions and the events that run them; permissions —
  who can use a projection and how, what a permission set, user or group has,
  two sets compared, and grants and revokes on a permission set (dry run
  first, checked before it starts); page configurations — contexts, publish
  state, what is behind the code, what each command runs, who can use a page.
- **Source group:** exact lookups in your own IFS source checkout — entities,
  methods, packages, enumerations, projections, pages (`.client`), reports and
  layouts, call sites, text search — and `ifs_check`, which checks a
  customer-layer workspace against Core before you deploy it. Name the
  folders under `"releases"` and build the index with
  `scripts/build-index.js`.
- **Add-ons:** tools of your own, from files on your PC (`"add_ons"`), run
  inside the same server.
- **Choose the browser for the sign-in** (`"browser"`): a program with its
  arguments, such as Chrome with the profile you use IFS in, or `"none"` to
  just get the sign-in address.
- **"Give me the sign-in link"** answers at once with the address, to open in
  whichever browser you like.
- **`node setup.js`** sets the server up for Claude Desktop's chats: it asks
  for your IFS host names, writes them to `~/.ifs-cloud-mcp/config.json` and
  adds the server to Claude Desktop's configuration, keeping everything else
  and a copy of each file as it was. No JSON to edit by hand.
- **Read production, when you allow it.** `"allow_prod": true` on a
  production environment (or `IFS_ALLOW_PROD`, or the extension's
  *Production environments to read*) lets you ask about the live data there:
  queries, CSV export, the data dictionary and every read run as you, with
  your own IFS permissions. Nothing that changes IFS runs there, not even a
  dry run. Queries go through your own scratch Quick Report, saved there once.
  Tested against a stand-in for IFS; not yet tried on a real production.

**Changed**

- The README's Claude Desktop steps start from **Code > Download ZIP** and
  `node setup.js`; editing the files by hand is still described, folded away.
- The plugin's description is a short how-to: what it does and the two setup
  steps, as Claude's plugin pages show it.
- Release notes say which install route fits which Claude: the `.mcpb` is
  only for Claude Desktop versions with Settings > Extensions.
- When the browser opens but the sign-in isn't finished, the address comes
  back after 15 seconds instead of 30, and the message says what to do if the
  wrong browser or profile opened.

**Fixed**

- When no browser can be started (a configured program that is not there, or
  a PC without a way to open one), the server no longer stops; the message
  says so and still gives the sign-in address.

## 0.2.2 — 2026-12-16

**Added**

- README: setting it up in Claude Desktop versions that have a Plugins page
  instead of Settings > Extensions (the `claude_desktop_config.json` route).

**Changed**

- The Claude Code plugin names its server in `.mcp.json`, the form Claude's
  plugin uploads accept.

**Fixed**

- The extension's settings text pointed at the wrong README step for the IAM
  client.

After 0.2.2 (2026-12-17, README only): troubleshooting for Claude Desktop
(tools not listed, `node` not found, a plugin uploaded on the Plugins page)
and a clearer issue form.

## 0.2.1 — 2026-12-16

**Added**

- Remove what you made: a custom event with its actions (or one action), a
  custom field (as Entity Configuration does it), a Quick Report. Items a
  configuration package holds are refused unless you say to take them out of
  the package first.
- Publish an entity's approved custom fields.

**Fixed**

- Lobby pages with a section heading failed to save.
- A new Quick Report's first test run could fail for a few seconds after
  saving; it now waits and tries again.

## 0.2.0 — 2026-12-16

**Added**

- `ifs_env_check`: which tools work on an environment's IFS release and with
  your grants — and every write runs the same check before it starts.
- Find a screen by its menu label: menu path, projection, a link that opens it.
- Export a query's rows to a CSV file instead of the conversation.
- Read-only environments: writes there always stay dry runs.
- One-click Claude Desktop extension (`.mcpb`) and a Claude Code plugin.

## 0.1.0 — 2026-12-16

First release: work in IFS Cloud as yourself, never in production — read-only
SQL, IFS's data dictionary, any projection read; custom events with Execute
Online SQL actions, custom fields, Quick Reports and lobby pages, each a dry
run first.
