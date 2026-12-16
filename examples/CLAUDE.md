# IFS work for <Customer>

Copy this file into your working folder for the customer, fill in the
<placeholders>, and start Claude Code there with both source folders added:

    claude --add-dir <core folder> --add-dir <solution folder>

## Environments

The ifs-cloud MCP server reaches: <CFG, UAT>. Never production.
Name the environment in every live request.

## Reference source - READ ONLY

- IFS Cloud Core, release <25.1.x>: <C:/IFS/25.1.x/core>
- <Customer>'s solution (the customer layer): <C:/IFS/customer/solution>

Never create, change, move or delete anything in these folders, and never
copy IFS source into a chat, a file or a repository.

How to use them:

- Layout: `<component>/model/<component>/` holds `<Entity>.entity`,
  `.projection`, `.client`, `.fragment`; `<component>/source/<component>/database/`
  holds `<Entity>.plsql` and `.views`. Component folders are lower case
  (`order`, `purch`, `invent` ...).
- The solution's `-Cust` files lay over Core's (`CustomerOrder-Cust.plsql`
  over `CustomerOrder.plsql`): when both exist, the solution's version is
  the one that runs.
- Before calling an IFS method in event SQL, find its declaration
  (`FUNCTION Get_...` / `PROCEDURE ...`) in the `.plsql` and use its exact
  parameters.
- Before writing SQL, a Quick Report or a lobby query, confirm view, table and
  column names in the environment with ifs_env_describe - the environment is
  the truth; the source explains it.
- To explain Core behaviour, read the method that does it and say which file
  and line it comes from.

## Working rules

- Show me the dry run of every write; apply only after I say "apply".
- New events start disabled unless I say otherwise.
- Keep query results small: only the columns and rows the question needs.
