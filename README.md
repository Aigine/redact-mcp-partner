# Redact MCP server for partners and on-premises

A multi-customer MCP server for Redact, the document masking service from Aigine. Partners run it to offer Redact to their own customers in their AI assistants, and organisations run it on their own premises for themselves.

- **One secret MCP address per customer**: `https://<server>/mcp/k/<key>`. The customer's IT adds it once as a connector (Claude, ChatGPT, Copilot Studio, Gemini Enterprise, Le Chat); users never enter a key.
- **One backend subscription per customer**: each customer's documents go to the Redact backend with that customer's own API token (and link token for web review).
- **Your branding, and a user interface in Swedish, Finnish or English**: name, logo, website, terms and privacy links. The AI agent picks the user's language for the upload widget and upload page. Agent-facing texts stay in English.
- **Usage per customer**: documents and pages per month (`node tenants.js usage`), metadata only.
- **Zero retention**: documents are deleted from the backend after delivery; temporary files expire after 15 minutes, review sessions after 60.

The server returns the masked document as a PDF download link. Returning masked text directly in the chat is planned for when the Redact backend supports text.

## Documentation

| Document | Content |
| --- | --- |
| [CHANGELOG.md](CHANGELOG.md) | What changed in each version |
| [docs/reference.md](docs/reference.md) | Settings, customer registry, command line, HTTP endpoints, MCP tools, backend calls, usage log |
| [docs/operations.md](docs/operations.md) | Install, customers, upgrade, backup, limits |
| [docs/security.md](docs/security.md) | What is stored where, access control, key handling |
| [docs/releasing.md](docs/releasing.md) | Version numbers, what to update on every change, release steps, tests |
| [docs/installation-guide.md](docs/installation-guide.md) | Step-by-step installation guide for the partner: install, configure, nginx, customers, usage, upgrade, security |
| [docs/customer-it-guide.md](docs/customer-it-guide.md) | Guide for the partner's customers' IT: Claude, ChatGPT, Copilot, Gemini Enterprise, Le Chat (the partner replaces the bracketed placeholders) |

## Files

| File | Purpose |
| --- | --- |
| `server.js` | The MCP server |
| `tenants.js` | Command line tool for customers and usage |
| `tenant-store.js` | Customer registry (`tenants.json`, key hashes only) |
| `usage-log.js` | Usage log (`usage-data/usage-YYYY-MM.jsonl`) |
| `i18n.js` | User-facing texts (sv, en) |
| `.env.example` | Settings; copy to `.env` |
| `scripts/bump-version.mjs` | Sets a new version everywhere |
| `scripts/init-git.sh` | Creates the git repository and the first version tag |
| `test/run-tests.mjs`, `test-local.sh` | End-to-end test against a mock backend |

## Quick start

```bash
npm install
cp .env.example .env        # fill in PUBLIC_BASE_URL, REDACT_BACKEND_URL, branding
node tenants.js add --name "Customer AB" --api-token <token> --link-token <token>
node server.js
```

Run the tests with `bash test-local.sh`.

## Licence

Source-available, not open source: you may read, run and modify the code, also to provide a masking service to your own customers with a Redact subscription, but not sell or license the code itself. See [LICENSE](LICENSE).

Version 1.3.0. This server has its own version number, separate from the public Aigine Redact MCP server.
