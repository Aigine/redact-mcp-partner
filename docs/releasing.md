# Versioning and releasing

## Version numbers

The partner server uses [Semantic Versioning](https://semver.org/), separate from the public Aigine Redact MCP server:

- **Patch** (1.0.1): bug fixes, no change in behaviour that partners or agents depend on.
- **Minor** (1.1.0): new features that are backward compatible, for example a new optional tool parameter or setting.
- **Major** (2.0.0): changes that require action from partners or customers, for example a changed address format, a removed setting or a changed `tenants.json` format.

The version is defined once, in `package.json`. `server.js` reads it from there and reports it in `/mcp/health`, the MCP server info and the agent instructions. It is also stated in `README.md`, as a heading in `CHANGELOG.md` and in the two guides (`docs/installation-guide.md`, `docs/customer-it-guide.md`); the test fails if these differ.

## Every change

1. Change the code.
2. Update the documentation in the same change: `docs/reference.md` (settings, commands, endpoints, tools, backend calls, usage log), `docs/operations.md`, `docs/security.md`, `README.md`, and the two guides `docs/installation-guide.md` and `docs/customer-it-guide.md` when they are affected. All documentation is in English; only the user interface is translated.
3. Add a line under `## [Unreleased]` in `CHANGELOG.md` (Added, Changed, Fixed, Removed or Security).
4. Run the test: `bash test-local.sh`. It must pass.

## Release

1. Set the new version everywhere at once:

   ```bash
   node scripts/bump-version.mjs 1.1.0
   ```

   This updates `package.json`, the version line in `README.md`, the version stated in the guides in `docs/`, and turns `## [Unreleased]` in `CHANGELOG.md` into `## [1.1.0] - <today>` with a new empty Unreleased section.
2. Run `bash test-local.sh` (includes the version consistency check).
3. Commit and tag:

   ```bash
   git add -A
   git commit -m "Release 1.1.0"
   git tag -a v1.1.0 -m "Release 1.1.0"
   ```

4. Deliver the program files (`server.js`, `tenants.js`, `tenant-store.js`, `usage-log.js`, `i18n.js`, `package.json`) and the changelog to the partner.

## Testing

`test/run-tests.mjs` starts the server against a mock Redact backend with two fictitious customers and checks access control, isolation between customers, per-customer tokens, direct masking, review, upload API, usage report, daily limit, disable, enable, rotate, the absence of keys, tokens and file names in the log, and version consistency. Run it with `bash test-local.sh`: it copies the source to a temporary folder, installs the dependencies there with `npm ci` and runs the test, so a synced folder such as OneDrive cannot block it (needs internet access for npm). Results are saved to `test-results.txt`.
