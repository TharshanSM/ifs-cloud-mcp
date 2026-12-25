# Security

## Reporting a vulnerability

Please report it privately: on this repository's **Security** tab, choose
**Report a vulnerability**. Don't open a public issue for it.

Leave out customer, person and host names, and real data, here too.

## What counts

Anything that lets this server do more than the signed-in user asked for, or
reach further than it says, for example:

- a call reaching a production host the user did not allow, anything but a
  read (or the user's scratch Quick Report's saves) reaching one they did,
  or a call reaching any host other than the configured environment's own;
- a write happening without `apply: true`, or on an environment marked
  read-only;
- SQL other than a single `SELECT` or `WITH` getting through `ifs_env_sql` or
  `ifs_env_export_csv`;
- a token leaving the process, other than to the environment's own sign-in and
  projections;
- `ifs_env_export_csv` writing anywhere other than the `.csv` file it was
  given.

## How it is built to be safe

- It signs in as the user, through IFS's own login (OAuth authorization code
  with PKCE, no client secret), and can do only what that user can do in IFS.
- Tokens live in the server's memory only; nothing is written to disk except
  a CSV file the user names, without the passwords and keys a query returns.
- Production hosts are refused before anything is sent, unless the user
  allows one - and then only reads reach it.
- Every write is a dry run unless `apply` is true; a read-only environment
  never writes.
- No npm packages: only Node's own modules run.
