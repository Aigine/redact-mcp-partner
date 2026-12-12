# Changelog

All notable changes to the Redact MCP partner server are recorded here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/) (see `docs/releasing.md`).

This server has its own version number, separate from the public Aigine Redact MCP server (`../server-ovh.js`).

## [Unreleased]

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
[1.0.0]: #100---2026-12-12
