# Operations

Summary for whoever runs the server. The partner-facing installation guide (Swedish, with full nginx and systemd examples) is a separate document; keep both in step when something changes.

## Requirements

- Linux server, Node.js 20 or later, nginx with a TLS certificate, a public domain name.
- Outbound HTTPS to the Redact backend.
- Per customer: the customer's own backend API token, and a link token if the customer should be able to review in the web GUI.

## Install

1. Copy `server.js`, `tenants.js`, `tenant-store.js`, `usage-log.js`, `i18n.js`, `package.json` and `.env.example` to the server folder (example: `/opt/redact-mcp`).
2. `npm install --omit=dev`
3. Copy `.env.example` to `.env` (mode 0600) and fill it in (`reference.md`).
4. Run as a dedicated service user under systemd; put nginx in front with:
   - `proxy_buffering off` and `proxy_read_timeout` of at least 400 s (masking can take up to 355 s);
   - `client_max_body_size` of at least 1.5 × `MAX_FILE_SIZE_MB`;
   - an access log format that masks `/mcp/k/<key>`, and an error log at level `crit` (the error log can contain the request line).
5. Check: `curl -s http://127.0.0.1:3200/mcp/health` and the same through the public address.

## Customers

Run `tenants.js` as the service user so `tenants.json` keeps the right owner. See `reference.md` for all commands. The address printed by `add` and `rotate` is shown once; deliver it to the customer's IT over a secure channel together with the customer IT guide (Claude, ChatGPT, Copilot, Gemini Enterprise, Le Chat).

## Upgrade

1. Read `CHANGELOG.md` for the new version.
2. Copy the new program files over the old ones; `.env`, `tenants.json`, `usage-data/` and the logo are not touched.
3. `npm install --omit=dev`, restart the service, check `/mcp/health` shows the new version.

A restart interrupts uploads, downloads and reviews in progress (they are held in memory) and resets the daily counters.

## Backup

Back up `.env`, `tenants.json`, `usage-data/` and the logo. `tenants.json` contains the customers' backend tokens: encrypt the backup. Documents are never stored and need no backup.

## Limits

- Run one instance only: upload slots, download links and review sessions are in memory, so load balancing across instances does not work.
- Daily limits are counted in memory per instance and reset at restart.
- All users at a customer share one address, so usage is per customer, not per user.
