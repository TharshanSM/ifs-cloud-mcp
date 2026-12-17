# ifs-cloud-mcp

An [MCP](https://modelcontextprotocol.io) server that lets an AI assistant
(Claude Code, Claude Desktop or any MCP client) work in an IFS Cloud
environment **as you**: answer functional questions from the data, and build
the configuration consultants make every day — custom events, custom fields,
Quick Reports and lobby pages.

- **Never production.** A production host is refused before anything is sent.
- **Every change is a dry run first.** You see each call it would make; nothing
  is written until you say so.
- **Your own permissions.** It signs in through IFS's normal login in your
  browser, so it can do exactly what you can do in IFS — no more.
- **Easy to install.** One click in Claude Desktop, one command in Claude Code;
  no npm packages, nothing else to install.

> Not affiliated with or endorsed by IFS. IFS and IFS Cloud are trademarks of
> their respective owner. Built against IFS Cloud 25R1 (25.1.x).

**Contents:** [Getting started](#getting-started) ·
[Optional: the IFS source](#optional-give-the-assistant-the-ifs-source) ·
[Everyday recipes](#everyday-recipes) · [Tools](#tools) ·
[Limits](#what-it-does-not-do-yet) · [Safety](#safety) ·
[Troubleshooting](#troubleshooting) · [Privacy](#privacy) ·
[Development](#development) · [Licence](#licence)

## Getting started

Three steps, about 15 minutes. Step 1 is done once per environment, by
someone with IAM administration rights; step 2 once per PC.

### Step 1 — Create the IAM client in IFS (once per environment)

An IAM client is how IFS registers an application that may ask users to sign
in, and the one address IFS may send them back to afterwards. This server needs
its own: a public client (no secret) whose only address is
`http://127.0.0.1:47823/callback` — `127.0.0.1` is always the PC you work
on, so the address is the same for every environment and every person.

The client is a record **in each environment**: create it once in CFG, once in
UAT, and so on. Everyone using this server on that environment shares it. You
need IAM administration rights; if you don't have them, send these steps to the
customer's IFS administrator.

1. Sign in to the environment (CFG, UAT, DEV …) in your browser.
2. Open the navigator and go to **Solution Manager > Access Control >
   Identity and Access Manager > IAM Clients**.
3. Check that `IFS_Cloud_MCP` is not in the list already (filter on Client
   ID). If it is, this environment is done.
4. Click the **+** button above the list.

   ![The IAM Clients page and its + button](docs/images/01-iam-clients.png)

5. The **Create New Client** assistant opens. In **Basic**:

   | Field | Value |
   |---|---|
   | Client ID | `IFS_Cloud_MCP` |
   | Enabled | **On** — it starts off, switch it on |
   | Description | any text, e.g. `ifs-cloud-mcp - AI assistant sign-in` |
   | Public Client | **On** |
   | Service Accounts | Off |
   | Direct Access Grants | Off |

   *Type* shows *Custom Client* by itself.

6. In **Redirect Uri**, click **+** and enter exactly:

   ```
   http://127.0.0.1:47823/callback
   ```

   ![The Create New Client assistant, empty](docs/images/02-create-new-client.png)

7. Click **OK**. `IFS_Cloud_MCP` is now in the list. Opening it (*Edit
   Client Details*) shows it like this — Enabled and Public Client on, the
   other two off, one redirect URI:

   ![The finished client](docs/images/03-client-done.png)

That's all IFS needs. The client can't sign in by itself: each person signs in
with their own IFS user, in their own browser, and gets only their own
permissions. To stop all use of the server on an environment, disable or
delete this client.

### Step 2 — Install it (pick one)

Each way asks for your environments: their **host names**, each named by its
suffix — `acme-cfg.ifs.cloud` is **CFG**, `acme-uat.ifs.cloud` is **UAT**,
`acme-dev1.ifs.cloud` is **DEV1**. Production hosts are refused. An
environment can also be marked **read-only**: there, every write stays a dry
run even if you say *apply* — good for UAT, or for colleagues who only ask
questions.

#### A. Claude Desktop

**If your Claude Desktop has Settings > Extensions** — one click:

1. Download `ifs-cloud-mcp-<version>.mcpb` from the
   [latest release](https://github.com/TharshanSM/ifs-cloud-mcp/releases/latest).
2. Double-click it (or in Claude Desktop: **Settings > Extensions**, and
   install it there). Claude Desktop shows what it is and asks for:
   - **IFS environments:** `acme-cfg.ifs.cloud, acme-uat.ifs.cloud`
   - **Read-only environments** (optional): e.g. `UAT`, or `*` for all.
3. Enable it. Claude Desktop runs it with its own Node.js, so there is nothing
   else to install.

To update, install the newer `.mcpb` the same way; your settings stay.

**If it has a Plugins page instead (newer versions)** — add the server to
Claude Desktop's own configuration. Don't upload it on the Plugins page: a
plugin uploaded there is installed for Claude Code, not for Claude Desktop's
chats (for Claude Code, use B).

1. Node.js 20 or later (`node --version`; on Windows
   `winget install OpenJS.NodeJS.LTS`, on a Mac `brew install node`).
2. Get the code into a folder that stays:

   ```
   git clone https://github.com/TharshanSM/ifs-cloud-mcp.git C:/Tools/ifs-cloud-mcp
   ```

3. Name your environments in `.ifs-cloud-mcp\config.json` in your home folder
   (`C:\Users\<you>\.ifs-cloud-mcp\config.json`; on a Mac
   `~/.ifs-cloud-mcp/config.json`):

   ```json
   { "environments": { "CFG": { "host": "acme-cfg.ifs.cloud" } } }
   ```

4. Quit Claude Desktop completely: right-click its icon in the system tray
   and choose **Quit**. Closing the window leaves it running, and it can write
   its configuration back over your change.
5. Open `%APPDATA%\Claude\claude_desktop_config.json` (on a Mac
   `~/Library/Application Support/Claude/claude_desktop_config.json`) and add
   an `mcpServers` section to what is already there:

   ```json
   "mcpServers": {
     "ifs-cloud": {
       "command": "node",
       "args": ["C:/Tools/ifs-cloud-mcp/server.js"]
     }
   }
   ```

   If Claude Desktop cannot find `node`, give its full path (`where node`
   shows it).
6. Open Claude Desktop and start a new chat. *"Which IFS environments can you
   reach?"* now runs `ifs_env_status`:

   ![Claude Desktop answering through the tools](docs/images/08-desktop-chat.png)

To update: `git pull` in that folder, then quit and reopen Claude Desktop.

#### B. Claude Code — as a plugin

You need Node.js 20 or later (`node --version`; to install it on Windows:
`winget install OpenJS.NodeJS.LTS`, on a Mac: `brew install node`). Then:

```
claude plugin marketplace add TharshanSM/ifs-cloud-mcp
claude plugin install ifs-cloud-mcp@ifs-cloud-mcp
```

Name your environments in `.ifs-cloud-mcp\config.json` in your home folder
(`C:\Users\<you>\.ifs-cloud-mcp\config.json`; on a Mac
`~/.ifs-cloud-mcp/config.json`):

```json
{ "environments": {
    "CFG": { "host": "acme-cfg.ifs.cloud" },
    "UAT": { "host": "acme-uat.ifs.cloud", "read_only": true }
} }
```

To update: `claude plugin marketplace update ifs-cloud-mcp`, then start a new
session. The file in your home folder stays.

#### C. From the code — any MCP client

1. Node.js 20 or later, as in B.
2. Get the code (or download the ZIP from the repository page and unpack it):

   ```
   git clone https://github.com/TharshanSM/ifs-cloud-mcp.git C:/Tools/ifs-cloud-mcp
   ```

3. Add it to your client, with your own folder and hosts:

   **Claude Code:**

   ```
   claude mcp add --scope user --env IFS_ENVIRONMENTS=acme-cfg.ifs.cloud,acme-uat.ifs.cloud ifs-cloud -- node C:/Tools/ifs-cloud-mcp/server.js
   ```

   **Claude Desktop** — Settings > Developer > Edit Config, then add to
   `claude_desktop_config.json` and restart Claude Desktop:

   ```json
   { "mcpServers": {
       "ifs-cloud": {
         "command": "node",
         "args": ["C:/Tools/ifs-cloud-mcp/server.js"],
         "env": { "IFS_ENVIRONMENTS": "acme-cfg.ifs.cloud,acme-uat.ifs.cloud" }
       }
   } }
   ```

   **Another MCP client:** have it run `node C:/Tools/ifs-cloud-mcp/server.js`
   (stdio) with the same `IFS_ENVIRONMENTS` variable.

   Read-only environments: add `IFS_READ_ONLY=UAT` the same way. Prefer a
   file? Use `config.json` as in B — in your home folder's `.ifs-cloud-mcp`
   folder, or next to `server.js` (copy `config.example.json`).

Working for two customers whose hosts would both be CFG? Name them yourself:
`ACME_CFG=acme-cfg.ifs.cloud,ZETA_CFG=zeta-cfg.ifs.cloud` (or two names in
`config.json`).

### Step 3 — Your first session

Start a new Claude session and type these one at a time:

1. **"Which IFS environments can you reach?"** — it lists them:

   ```
   CFG  acme-cfg.ifs.cloud  (CFG, client IFS_Cloud_MCP)  not signed in - the first call opens the sign-in
   UAT  acme-uat.ifs.cloud  (UAT, client IFS_Cloud_MCP)  not signed in - the first call opens the sign-in
   ```

2. **"Sign me in to CFG."** — your browser opens IFS's sign-in. Sign in as
   usual; the tab says you can close it, and Claude says
   *Signed in to CFG … as YOUR.USER*. The sign-in lasts for the session and
   renews itself. If no browser window opens, Claude gives you the sign-in
   link after 30 seconds: open it, sign in, then tell Claude you're done.

   ![The browser tab after signing in](docs/images/04-signed-in.png)

3. **"Check CFG."** — the environment's IFS release, and which tools work
   there: it reads what each tool calls from the environment's own
   descriptions, and writes nothing. On 25R1 every tool is ready; on another
   release see [Releases](#releases).
4. **"On CFG, describe CustomerOrder."** — the LU's view, table and package,
   and every column with its prompt and flags. This is how the assistant
   learns names instead of guessing them.
5. **"On CFG, how many customer orders are there in each status?"** — it
   writes a query, runs it and shows the rows.
6. **"On CFG, where do I find Customer Order in the menu?"** — the screen's
   menu path, the projection behind it, and a link that opens it.

If all six work, you're set. If not, see [Troubleshooting](#troubleshooting).

There is nothing to build, install or refresh: from now on, start Claude and
ask. The sign-in renews itself during a session; a new session signs in again
(one click while your browser is still signed in to IFS).

### Updating

- **Claude Desktop extension:** install the newer `.mcpb`.
- **Claude Code plugin:** `claude plugin marketplace update ifs-cloud-mcp`.
- **Cloned:** run `git pull` in the folder, then start a new Claude session
  (in Claude Code, `/mcp` reconnects the server without a new session).
- **Forked:** your fork doesn't follow this repository by itself. Click
  **Sync fork** on your fork's GitHub page, then `git pull` on your PC.
- **Downloaded as a ZIP:** download it again and unpack it over the old folder
  (keep your `config.json` if you have one there).

You only need a fork if you want to change the code; to use it, any of the
others is enough.

## Optional: give the assistant the IFS source

Everything above works without any source code. This step is **only to make
the assistant more accurate**: it adds no tools, and the safety rules stay
the same. With the source it can:

- check the exact name and parameters of an IFS method before calling it in
  event SQL (`Customer_Order_API.Get_Objstate`, …);
- explain how Core really behaves (what a state change does, which checks run);
- see the customer's existing customizations, so new events and reports don't
  clash with them.

You need two folders on your PC, **read-only** for the assistant:

- **Core** — the IFS Cloud source for the customer's release (from the
  customer's build place or your Developer Studio checkout).
- **Customer solution** — the customer's own repository (the `-Cust` files).

IFS source is licensed: keep it on your PC, and never copy it into this
repository or share it.

How (Claude Code):

1. Make a working folder for the customer, e.g. `C:/IFS/acme/work`.
2. Copy [`examples/CLAUDE.md`](examples/CLAUDE.md) into it and fill in the
   paths of the two folders and the environment names. It tells the assistant
   where the source is, how to search it, and that it must never change it.
3. Start Claude Code in the working folder with both folders added:

   ```
   cd C:/IFS/acme/work
   claude --add-dir C:/IFS/25.1.3/core --add-dir C:/IFS/acme/solution
   ```

   (In a session that's already running: `/add-dir C:/IFS/25.1.3/core`.)
4. Try it: **"Using the Core source, what does IFS check before a customer
   order can be released?"**

Claude Desktop can't read local folders by itself; use Claude Code for this.

## Everyday recipes

Each recipe is a conversation: you ask, the assistant looks things up and
shows a **dry run**, you check it and say **apply**. Name the environment in
every request.

### Answer a functional question

1. Ask the question in plain words: *"On UAT, which purchase orders for site
   S01 are Released but have had no receipt for 30 days? Show order, supplier,
   buyer and date."*
2. The assistant describes the views it needs, writes the query and runs it.
   Ask *"show me the SQL"* if you want to check it, or *"add the order total"*
   to refine it.
3. Want to share it with users? Go on with the Quick Report recipe.

### Find a screen

*"On UAT, where do I find supplier invoices?"* — every screen with that in its
menu label: its menu path (*Financials > Supplier Invoice > …*), whether your
user may open it, the projection behind it, and a link that opens it. The
customer's own menu entries are included.

### Export rows to Excel

*"On UAT, export all open customer orders for site S01 to
C:\Users\me\Documents\open_orders.csv."* — the assistant tries the query on a
few rows first, then writes up to 100,000 rows to the file. Only the row count
and column names come back into the conversation, not the data.

### Create a custom event

1. Say what should happen, when, and on which environment: *"On CFG, when a
   customer order is released and the customer's credit is blocked, stop the
   release with the message 'Customer credit blocked - contact Finance'.
   Create it disabled."*
2. The assistant describes the table, picks the NEW/OLD parameters, writes the
   PL/SQL and shows the dry run: the event, its parameters, and the action's SQL.
3. Read the SQL. Ask for changes (*"use the customer's credit block flag
   instead"*) until it's right, then say **apply**.
4. *"Enable action 1 of that event"* when you're ready to test, then try it in
   IFS.
5. Later changes: *"Change action 1 so it also checks …"* — the dry run shows
   only the lines that change.

### Add a custom field

1. *"On CFG, add a text field 'Delivery Note' (200 characters) to
   CustomerOrder, and publish it."*
2. Check the dry run (name `CF$_DELIVERY_NOTE`, type, length), then
   **apply**. Publishing regenerates the entity's custom-field table and view,
   so do it when users are not busy in that area.
3. Place the field on the page in IFS's Page Designer.

### Make a Quick Report

1. Start with the question, as in the first recipe, until the rows are right.
2. *"Make it a Quick Report 'Overdue POs by buyer' in category Purchasing,
   with Site as a mandatory parameter, and publish it."*
3. The dry run shows the SQL, the parameters users will be asked for
   (`&[M]SITE`), and the category. **Apply** — it saves the report and runs it
   once to prove it works.

### Build a lobby page

1. Describe the page: *"On CFG, create a lobby 'Sales today': a counter of
   orders entered today, a counter of orders released today, and a bar chart
   of today's order value per salesman. Clicking the first counter opens
   customer orders."*
2. Each counter and chart gets its own data source, and every query is
   test-run before anything is saved. Check the dry run, then **apply**.
3. Open the link it gives you. To start over: *"Remove lobby page … with its
   parts"* (dry run first, as always).

### Remove what you made

- *"On CFG, remove event C_ORDER_RELEASED on CustomerOrder."* The dry run
  lists each action, then the event, and names any configuration package that
  holds them. If one does, it stops there until you say *"take it out of the
  package"*.
- *"Remove custom field DELIVERY_NOTE from CustomerOrder."* If the field was
  published, removing it publishes the entity again, with any other approved
  change on it. Its data stays unless you also say *"and drop its data"*.
- *"Delete Quick Report 1234."*

### Tips

- Name the environment every time (*"on CFG"*).
- Say *"dry run first"* if you're unsure — it always does, but it doesn't hurt.
- Ask it to *"describe X first"* when names matter.
- Keep results small (*"top 20"*, *"only these columns"*): everything it reads
  goes into the conversation. For many rows, export them to a CSV file instead.

## Tools

You talk; the assistant picks these. Listed here for reference.

| Tool | Does |
|---|---|
| `ifs_env_status` | Which environments are configured, and who is signed in to each |
| `ifs_env_setup` | The one-time setup for an environment, filled in |
| `ifs_env_login` | Signs in up front (any other tool signs in on first use) |
| `ifs_env_check` | The environment's IFS release, and for each tool whether everything it calls is there and granted to you; ends with text to report what is missing |
| `ifs_env_describe` | IFS's own data dictionary: an LU's base view, table and package, its other views, and every column with its prompt, flags (key, mandatory, insertable, updatable, LOV), the table column behind it, references and enumerations. Search LUs by name or prompt. Columns of custom-field (`_CFT`) tables |
| `ifs_env_navigator` | Finds a screen by its menu label: the menu path, page, projection, whether you may open it, and a link |
| `ifs_env_sql` | Runs a read-only `SELECT` / `WITH` query (up to 1,000 rows), with `&NAME` parameters |
| `ifs_env_export_csv` | The same query, its rows (up to 100,000) written to a CSV file on your PC instead of into the conversation |
| `ifs_env_get` | Any read of a projection (`<Projection>.svc/…`), e.g. a record, a background job, an application message |
| `ifs_env_events` | Custom and application events: one in full (table, triggers, NEW/OLD parameters, every action with its SQL), all events on an LU, or a search |
| `ifs_env_create_event` | **Write:** a custom event with NEW/OLD parameters and an Execute Online SQL action; or parameters or an action added to an existing event |
| `ifs_env_set_action` | **Write:** one event action's SQL, enabled flag or description — the dry run shows the lines that change |
| `ifs_env_remove_event` | **Write:** deletes a custom event with its actions (each action first, then the event), or one action. One that a configuration package holds is refused, naming the package, unless you say to take it out of the package first |
| `ifs_env_custom_fields` | An entity's custom fields and its configuration's state |
| `ifs_env_create_custom_field` | **Write:** a persistent text, number or date custom field, approved, and published if asked |
| `ifs_env_publish_custom_fields` | **Write:** publishes an entity's approved custom fields, approving its configuration first if needed; the dry run lists what is waiting |
| `ifs_env_remove_custom_field` | **Write:** deletes a custom field as Entity Configuration does: disapprove, publish without it (if it was published), delete. The column's data is dropped only if you ask; one in a configuration package is refused unless you say to take it out |
| `ifs_env_quick_report` | **Write:** a SQL Quick Report — create one, show or change one (SQL, title, comments, category), optionally publish it, or delete one; lists the parameters users will be asked for and runs it once after saving |
| `ifs_env_lobby` | **Write:** lobby pages — list them; show a page, element or data source (with its SQL and what uses it); create a page of Counters and Bar Charts (each on a new SQL data source that is test-run before anything is saved), existing elements and section headings; remove a page, element or data source that nothing else uses |

## What it does not do (yet)

- **Events:** only Execute Online SQL actions are created (not e-mail, REST,
  workflow or other action types); action conditions are set in IFS.
- **Custom fields:** persistent text, number and date fields only. Enumeration,
  reference, read-only (expression) fields and custom LUs are made in IFS, and
  placing a field on a page is done in Page Designer. Unpublishing (it takes
  every custom field of the entity offline) is done in IFS.
- **Quick Reports:** SQL Quick Reports only. One that a configuration package
  holds is taken out of the package in IFS before it can be deleted.
- **Lobbies:** new pages with Counter and Bar Chart elements (plus any existing
  element by id). Other element types, and editing an existing page, are done
  in Lobby Designer.
- **SQL** is read-only: `SELECT` / `WITH` only. Data changes go through events
  or IFS itself.
- **Hosting:** IFS-hosted environments (`<customer>-<env>.ifs.cloud`) only. A
  customer's own domain or an on-premises installation is not supported.

### Status

Every call sequence is the one IFS's own pages make, read from the 25R1
projections and Lobby Designer, and every tool is tested against a stub of IFS.
The event, event action, Quick Report, SQL and `ifs_env_describe` sequences
have been proven on real 25R1 environments. `ifs_env_create_custom_field` is
proven on a 25R1 DEV up to approving the field; publishing it through the tool
is not yet. Lobby pages are proven on a 25R1 DEV end to end: a page with a
section heading, a Counter and a Bar Chart on new SQL data sources, saved, read
back, then removed with its parts. `ifs_env_check`, and the same check before every write, are proven on
a 25R1 DEV (every tool ready) and tested against a stub that leaves fields,
actions, projections, grants and views out. Deleting events, custom fields and
Quick Reports, and publishing custom fields, follow calls captured from IFS's
own pages on a 25R1 DEV. The tool has deleted an event with its action, an
approved custom field that was never published, and a Quick Report on a 25R1
DEV, each read back as gone. Taking an item out of its configuration package
first, removing a published field, and publishing are not yet proven through
the tool.

### Releases

Built and tested on **IFS Cloud 25R1** (25.1.x). It uses the same
projections IFS's own pages use, and IFS changes those between releases.
Nothing in the setup changes per release; what can change is whether a call
is still there. So on any environment, and after an IFS update, check first:

**"Check CFG."** — `ifs_env_check` reads the release from IFS's module
register, then, for each tool, whether every projection, entity set, field,
action, parameter, view and column it calls is on that environment and
granted to you. It reads each projection's own description (`$metadata`)
and runs a query that returns no rows per view; nothing is written. It takes
about ten seconds; the answer is kept for the session (*"check CFG again,
fresh"* reads everything again, e.g. after a new permission set).

- **Ready** — the tool's calls are all there.
- **NOT ready** — the answer names what is missing, e.g.
  *EntityConfigHandling: CustomAttributesVirtuals has no TextFormat*. The
  other tools still work.
- ***not granted to you*** — a permission set, not the release: ask your IFS
  administrator for one that grants that projection.

Writes run the same check before they start, even a dry run: a tool that is
not ready answers *Not started - … needs what this environment does not
have* and sends nothing. Whatever is missing for a reason other than a grant,
the check's answer ends with a few lines for an issue (the release and what is
missing, no host names); open one with them and the tool will be adapted.

The check sees what is there, not how it behaves: a field can be there and
mean something else, and Lobby Designer's save and remove calls are not
described anywhere. On a release other than 25R1, still try a write's dry run,
then the write itself, on a DEV environment first.

Releases reported to work, as they come in:

- 25R1 (25.1.x) — every tool ready; proven as described under [Status](#status).

## Safety

- **No production.** Hosts follow IFS's naming: `<customer>-cfg.ifs.cloud`
  (CFG), `-uat`, `-dev`, `-test`, `-acc`, `-fix`, `-demo`, `-trn`, `-sandbox`,
  with an optional number (`-dev1`), and build-platform hosts
  (`*.build.ifs.cloud`). A bare `<customer>.ifs.cloud` is production and is
  refused, for reads and writes alike, before anything is sent; so is any host
  it cannot identify.
- **Dry run first.** Every write lists the exact calls and changes nothing
  unless you say *apply*. Applied, it stops at the first refusal and says
  which steps were made.
- **Read-only environments.** Mark an environment read-only (the setting in
  Claude Desktop, `"read_only": true` in `config.json`, or `IFS_READ_ONLY`)
  and every write there stays a dry run, whatever is asked. Queries still run,
  through your scratch Quick Report.
- **Your permissions.** Each call carries your own sign-in. Creating events
  needs the right to define custom events with SQL; custom fields need Entity
  Configuration rights; lobbies need Lobby Designer access (a SQL data source
  also the system privilege `LOBBY DATASOURCE DESIGNER`).
- **Nothing on disk.** The sign-in lives in memory only; a new session signs
  in again — one click while your browser still has an IFS session. The only
  file it ever writes is a CSV export you name, and it never replaces an
  existing file unless you say so.
- **One scratch Quick Report.** Queries run through a Quick Report of your own
  titled `IFS MCP Scratch - <USER>`, made on first use and reused; its SQL is
  replaced on every query.
- **Lobby removals** never touch IFS's locked objects, or an element or data
  source that another page still uses.
- **Removals and packages.** An event, action or custom field that a
  configuration package (ACP) holds is not deleted unless you say to take it
  out of the package first; the package then no longer delivers it. A custom
  field's column and data stay in the table unless you ask to drop them.

## Troubleshooting

| You see | Do |
|---|---|
| The sign-in page says *Client not found* | Step 1 hasn't been done in **that** environment — the client is a record per environment (DEV's doesn't serve CFG). |
| *Invalid parameter: redirect_uri* | The IAM client's redirect URI must be exactly `http://127.0.0.1:47823/callback`. |
| *127.0.0.1 refused to connect* in the browser | The sign-in tab was loaded again more than two minutes after the sign-in. Close it; *"Which IFS environments can you reach?"* shows whether you are signed in. |
| *Waiting for the sign-in … open this address* | No browser window opened, or the sign-in isn't finished yet. Open the address, sign in, then tell Claude you're done. |
| *Not started - … needs what this environment does not have* | This environment's IFS release (or your grants) lacks something the tool calls; nothing was sent. *"Check CFG"* lists what works there — see [Releases](#releases). |
| *IFS answered with an earlier query's result* | Another session signed in as the same user ran a query at the same moment. Ask again. |
| *Port 47823 is in use* | Another sign-in is open, or another program uses the port. Close it — or use another port: set `"port"` for the environment in `config.json` and the same number in the IAM client's redirect URI. |
| *… is PRODUCTION* | By design. Use a CFG, UAT, DEV or other non-production environment. |
| *Insufficient privileges* or 403 | Your IFS user lacks that permission; the same action in IFS would fail too. |
| *No IFS environments are configured* | Step 2: the environments setting (or `config.json`). |
| Claude Code doesn't list the `ifs_env_` tools | Start a new session after step 2; `claude mcp list` shows whether `ifs-cloud` is connected. |
| Claude Desktop doesn't list the `ifs_env_` tools, or says it can't connect | Quit it from the system tray (closing the window leaves it running), open it again and start a new chat. If that doesn't help, open `claude_desktop_config.json` again: your `mcpServers` section must still be there (Claude Desktop can write the file back if it was running while you edited it), and the file must still be valid JSON — a missing comma or bracket breaks it (VS Code underlines it). |
| The server doesn't start (`node` not found) | Give Node's full path as `command` (`where node` on Windows, `which node` on a Mac). To try the server on its own, run `node C:/Tools/ifs-cloud-mcp/server.js` in a terminal: it starts and waits without a word (Ctrl+C stops it); an error in `config.json` is printed. `node test/run.js` in the folder runs every test on your PC. |
| A plugin uploaded on Claude Desktop's Plugins page never answers in chats | That page installs plugins for Claude Code. Remove it there, and use the configuration steps in 2A. |

## Privacy

What the tools read — records, query results, and any source the assistant
opens — goes into the conversation with the AI model, like anything else you
show it. Follow the customer's data policy: prefer non-production environments
with test or masked data, and ask for what the question needs — or export
the rows to a CSV file, which keeps them out of the conversation. This server
stores nothing: the sign-in lives in memory, and there are no logs on disk.

## Development

- `node test/run.js` runs every tool against a stub IFS Cloud on 127.0.0.1
  (`test/live.js`): the gateway's 401, discovery, a sign-in that redirects
  back, the token endpoint, the projection calls, Lobby Designer's web server
  and a made-up data dictionary (`test/describe.js`) — then speaks MCP to
  `server.js` over stdio. Every name and value in the tests is made up.
- `lib/hosts.js` — which environment a host is, and the production refusal.
- `lib/auth.js` — the browser sign-in (authorization code + PKCE, loopback
  redirect) and token refresh. `lib/client.js` — calls to projections (and
  Lobby Designer), with one retry on IFS's "metadata outdated" error.
- `lib/tools.js` — the tools. Queries are saved into the scratch Quick Report
  at least a second apart: IFS versions the report's generated projection to
  the second, so two saves within one second would be answered with the first
  query's rows. Each answer is also checked against the columns IFS derived
  from the SQL (`DataTypesAttr`). The data dictionary is never filtered on
  `base_view` or `base_table`: both are computed per LU, so filtering on them
  scans every LU (over a minute).
  `lib/config.js` — environments from
  `IFS_ENVIRONMENTS` or `config.json`. `server.js` — the MCP protocol (stdio,
  JSON-RPC 2.0) and the tool schemas.
- `lib/compat.js` — what each tool calls (`NEEDS`), read against an
  environment's `$metadata` and views by `ifs_env_check` and before every
  write. The tests fail when a tool sends a call, field or parameter its
  `NEEDS` doesn't list, so the check can't miss one.
- `node scripts/pack-mcpb.js` builds the Claude Desktop extension
  (`dist/ifs-cloud-mcp-<version>.mcpb`) from `manifest.json`; the Claude Code
  plugin is `.claude-plugin/`, its server in `.mcp.json` (plugin uploads accept
  `mcpServers` only as a file path). Claude Code opened on this folder offers
  that file as a project server: decline it, it is the plugin's. Pushing a
  tag `v<version>` publishes a release with the `.mcpb`
  (`.github/workflows/release.yml`).
- Every push and pull request runs the tests on Windows and Linux
  (`.github/workflows/ci.yml`). How to contribute: [CONTRIBUTING.md](CONTRIBUTING.md);
  reporting a vulnerability: [SECURITY.md](SECURITY.md).
- No npm packages, on purpose: nothing to install or update, nothing from a
  registry runs on your machine.

## Licence

[MIT](LICENSE) — use it, change it, share it; keep the copyright notice. No
warranty: check every dry run before you apply it.
