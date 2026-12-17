# Contributing

Thanks for helping. Bug reports, fixes for other IFS Cloud releases and new
tools are all welcome.

## Reporting a problem

Open an issue with the IFS Cloud release, the tool that ran and the error it
gave. On a release other than 25R1, ask the assistant to *"check"* the
environment first and paste the lines its answer ends with. **Leave out anything that identifies a customer or a person**: host
names, user names, company names and real data. Write `acme-cfg.ifs.cloud`
for a host and made-up values for data.

A security problem goes to [SECURITY.md](SECURITY.md), not to an issue.

## Changing the code

1. Fork the repository and make a branch.
2. Make the change, and add tests for it in `test/` (the stub IFS in
   `test/live.js` answers the calls the tools make), and a line for users in
   `CHANGELOG.md`'s newest section.
3. A new or changed call goes into the tool's `NEEDS` in `lib/compat.js`
   (projection, entity set or action, and the fields or parameters sent).
   `ifs_env_check` and every write's own check read only what is listed
   there, and the tests fail when a tool sends something that isn't.
4. Run `node test/run.js` until it says `0 failed`.
5. Open a pull request saying what changed, why, and on which IFS Cloud release
   you tried it (the release only, no host names).

The tests run again on every pull request, on Windows and Linux. The
maintainer reviews and merges.

## Ground rules

These keep the tool safe to hand to anyone, so a pull request that breaks one
is not merged:

- **Production stays refused**, before anything is sent (`lib/hosts.js`) -
  unless the user allows it, and then it is only read: `preflight` and `Run`
  in `lib/tools.js` refuse it, and `call` in `lib/client.js` sends it
  nothing but reads and the scratch Quick Report's saves (`prodAllows`).
- **Every write is a dry run first.** A write goes through the `Run` class in
  `lib/tools.js`, which lists the calls unless `apply` is true and keeps a
  read-only environment read-only. Before its `Run`, a write checks its
  `NEEDS` (`preflight`) and refuses if anything is missing.
- **The user's own sign-in only.** No service accounts, client secrets or
  stored passwords; tokens stay in memory.
- **No npm packages.** Node's own modules only, so there is nothing to install
  and nothing from a registry runs on a consultant's PC.
- **Call sequences come from IFS**, the ones its own pages make, read from
  that release's projections. Say in a comment which release you read them
  from, and which you proved on a real environment.
- **Made-up names in tests and docs.** No customer, person, host or real data
  anywhere in the repository.

## Releases (maintainer)

1. Set the new version in `package.json`, `manifest.json` and
   `.claude-plugin/plugin.json` (the tests check they match).
2. Write what changed for users in `CHANGELOG.md`, as the newest section
   (`## 0.3.0 — not released yet` while it is being made), and date it when
   releasing (`## 0.3.0 — 2026-12-20`).
3. Commit, then push a tag such as `v0.3.0`. The release workflow runs the
   tests, builds `dist/ifs-cloud-mcp-<version>.mcpb` and publishes it as a
   GitHub release, with that version's section of `CHANGELOG.md` as its notes
   (it refuses a section that is not dated).
