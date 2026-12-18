# Changelog

All notable changes to the Redact MCP partner server are recorded here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/) (see `docs/releasing.md`).

This server has its own version number, separate from the public Aigine Redact MCP server.

## [Unreleased]

## [1.4.0] - 2026-12-18

### Fixed
- ChatGPT could show "Couldn't open …" instead of the upload box after an upgrade or a branding change: it can keep the widget address from when the connection was added, and that address changes with the widget and the branding. The server now answers every earlier widget address of its own (`ui://<slug>/widget-<anything>.html`) with the current widget. Found on the public Aigine Redact app in ChatGPT, where ChatGPT asked for an address that no longer existed.

### Changed
- Troubleshooting for ChatGPT's "Couldn't open …" in both guides; `docs/reference.md` describes the earlier addresses.

## [1.3.1] - 2026-12-14

### Added
- Troubleshooting in both guides: when Claude uses Redact but shows no upload box (for example after an upgrade), start a new chat, or remove and add the connection again.

## [1.3.0] - 2026-12-14

### Added
- The AI agent can choose the user interface language per upload: `create_upload_link` takes `language` (`sv`, `fi` or `en`). The upload widget carries all three languages and switches at once; the upload page follows the same choice (or `?lang=`). `UI_LANGUAGE` is the default. The agent instructions have a section on it: always pass `language` in a chat with a person, take it from the language the user writes in (not the document's), `en` for any other language.
- `LICENSE`: Aigine Redact MCP Server Licence 1.0 (source-available: read, run and modify, also to serve your own customers with a Redact subscription; no selling or licensing of the code).
- Installation guide: sections on why Redact matters, use cases, and deployment options including on-premises at the customer.
- Finnish user interface: `UI_LANGUAGE=fi` (upload widget and upload page).
- Guides in the repository, in English: `docs/installation-guide.md` (for the partner) and `docs/customer-it-guide.md` (for the partner's customers' IT, with placeholders for the partner's name and domain). They state the version they apply to; `scripts/bump-version.mjs` updates it and the test checks it.

### Changed
- `test-local.sh` runs the test on a copy in a temporary folder with freshly installed dependencies, so a synced folder (OneDrive, iCloud, Dropbox) cannot block it. The test now reports clearly when the server does not start within 30 seconds.
- The widget address changes with this version (all languages built in), so MCP clients may ask users to approve the connector once more after the upgrade.

## [1.2.1] - 2026-12-12

### Fixed
- The server can run under a path prefix (for example `PUBLIC_BASE_URL=https://example.com/redact` with nginx stripping `/redact`): the widget's content security policy now lists only the origin, not the full address.

## [1.2.0] - 2026-12-12

### Added
- Information button (i) in the upload widget header. It opens `BRAND_WEBSITE_URL`, or https://aigine.se/en/home/ when no website is set.

### Changed
- The widget address changes with this version (new button), so MCP clients may ask users to approve the connector once more after the upgrade.

## [1.1.0] - 2026-12-12

### Added
- The agent can pass the user's choices (policy and, for customers with web review, direct or review) to `create_upload_link`. When every choice is given, the upload widget does not ask again: it shows the choices as a short summary and starts masking as soon as the user drops the file. The user can still open and change the choices (pencil button). With only some choices given, the widget shows them preselected and waits, as before. After an error the choices and the button come back so the user can retry.
- Test of the widget behaviour with a simulated host.

### Changed
- Agent instructions and the descriptions of `create_upload_link` explain the new behaviour.
- The widget address (`ui://<slug>/widget-<hash>.html`) changes with this version, so MCP clients may ask users to approve the connector once more after the upgrade.

## [1.0.0] - 2026-12-12

First release: a separate, multi-customer copy of the Aigine Redact MCP server for partners that resell Redact as SaaS.

### Added
- One secret MCP address per customer: `<PUBLIC_BASE_URL>/mcp/k/<key>` (256-bit key, 43 characters). Only SHA-256 hashes of the keys are stored.
- Customer registry `tenants.json` (file mode 0600) with each customer's own Redact backend API token, optional link token (web review), optional backend URL and optional daily document limit. Reloaded automatically when changed.
- Command line tool `tenants.js`: `add`, `list`, `rotate`, `disable`, `enable`, `set`, `usage`. Tokens can be given as environment variables (`TENANT_API_TOKEN`, `TENANT_LINK_TOKEN`) to keep them out of shell history.
- Per-customer usage log (`usage-data/usage-YYYY-MM.jsonl`, metadata only) and monthly report per customer (`tenants.js usage`).
- MCP tools `create_upload_link`, `propose_masking` and, for customers with a link token, `fetch_reviewed_document`; inline upload widget (MCP Apps); upload page; download links; legacy SSE transport.
- Partner branding through `.env`: name, logo, website, terms and privacy links, optional data region label.
- Swedish user interface (upload widget and upload page), English as an option (`UI_LANGUAGE`). Agent-facing texts are in English and never mention Aigine or a free tier.
- Isolation between customers: upload slots, review sessions and reviewed documents are bound to the customer that created them.
- Zero retention: documents are deleted from the backend after delivery; temporary files expire after 15 minutes, unfinished reviews after 60 minutes.
- Keys, backend tokens and file names are never written to the server log.
- End-to-end test against a mock backend (`test/run-tests.mjs`, `test-local.sh`), including a version consistency check.
- Documentation: `docs/reference.md`, `docs/operations.md`, `docs/security.md`, `docs/releasing.md`.
- Versioning: the version is defined once in `package.json`; `scripts/bump-version.mjs` updates README and CHANGELOG with it; `scripts/init-git.sh` creates the repository and tag after a passing test run.

### Differences from the public Aigine Redact MCP server
- No free tier, no watermark logic and no per-IP limit; optional daily limit per customer instead.
- No Aigine metrics dashboard, SKILL.md, llms.txt or OpenAI domain verification routes.
- The plain `/mcp` address is not a customer address and answers 404.

[Unreleased]: #unreleased
[1.4.0]: #140---2026-12-18
[1.3.1]: #131---2026-12-14
[1.3.0]: #130---2026-12-14
[1.2.1]: #121---2026-12-12
[1.2.0]: #120---2026-12-12
[1.1.0]: #110---2026-12-12
[1.0.0]: #100---2026-12-12
