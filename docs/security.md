# Security and data protection

## What is stored where

| Data | Where | Protection |
| --- | --- | --- |
| Customer address keys | Nowhere in plain text | SHA-256 hashes in `tenants.json`; keys are 256-bit random values |
| Customer backend tokens | `tenants.json` | File mode 0600, readable by the service user only; encrypt backups |
| Uploaded and masked documents | Temporary folder (`os.tmpdir()`, removed at shutdown) | Deleted after `EPHEMERAL_TTL_MINUTES` (15); deleted from the backend right after delivery |
| Unfinished reviews | Redact backend | Deleted after `REVIEW_TTL_MINUTES` (60) |
| Usage | `usage-data/` | Metadata only: customer id, time, event, mode, policy, pages, size. No file names, content, IP addresses or keys |
| Server log | stdout / journald | No keys, backend tokens or file names (checked by the test) |

## Access control

- A customer is identified only by the key in its address. Unknown and disabled keys get the same 404 as any unknown path, so the server does not reveal which customers exist.
- Upload slots, review sessions and reviewed documents are bound to the customer that created them; another customer's address cannot use them.
- Links given to people (upload page, download, review) never contain the customer key. Download links are random 192-bit tokens and expire.
- `file_url` downloads refuse private and internal network addresses and redirects (SSRF protection).
- Only nginx should be reachable from outside; the server listens on `127.0.0.1` by default.

## Key handling

- `add` and `rotate` print the address once. If it is lost or leaked, `rotate` issues a new one and the old one stops working within about 2 seconds.
- Give backend tokens through `TENANT_API_TOKEN` / `TENANT_LINK_TOKEN` rather than on the command line, so they stay out of shell history and the process list.
- Anyone holding a customer's address can use that customer's subscription. In MCP clients where each user configures servers themselves (Cursor, VS Code, Claude Code), every such user sees the address.

## Logs outside the server

nginx logs the full request line by default, which includes the key. Use an access log format that masks `/mcp/k/<key>` and keep the error log at level `crit` (see the installation guide).
