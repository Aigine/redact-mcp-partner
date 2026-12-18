# Redact MCP server for partners and on-premises – installation guide

This guide applies to **version 1.4.0** of the server. Changes between versions are listed in [CHANGELOG.md](../CHANGELOG.md). The guide for your customers' IT is [customer-it-guide.md](customer-it-guide.md).

## Overview

With the Redact MCP server, people can mask documents directly in their AI assistants (Claude, ChatGPT, Microsoft 365 Copilot, Gemini Enterprise, Le Chat and others). The server is run either by a partner for its customers, or by an organisation on its own premises (see Deployment options). Each customer gets its own secret address and uses its own Redact subscription.

How a document passes through the service:

1. The customer's AI assistant calls the customer's unique address, `https://<your-domain>/mcp/k/<key>`.
2. nginx receives the request over HTTPS and passes it to the MCP server.
3. The MCP server identifies the customer from the key and sends the document to the Redact backend with the customer's own API token.
4. The masked document is delivered to the user and deleted from the backend right after delivery.

The key in the address replaces sign-in: the customer's IT adds the address once, and users never enter a key. The server stores only a hash of the key, so the addresses cannot be read back even by someone with access to the server's files.

The user interface (the upload box in the chat and the upload page) is available in Swedish, Finnish and English and shows your name and logo. The AI agent chooses the language the user writes in; `UI_LANGUAGE` is the default when it does not. Instructions to the AI agent are always in English, since agents follow English most reliably.

## Why Redact

Redact masks personal data and confidential information in a document **before** it reaches an AI model or leaves the organisation, so the model only sees what the task needs.

- **GDPR applies outside the EU.** Under [Art. 3(2)](https://gdpr-info.eu/art-3-gdpr/), organisations anywhere that process personal data of people in the EU/EEA when offering them goods or services, or monitoring their behaviour, fall under the GDPR.
- **Transfers to non-EU AI providers need a legal basis.** Sending personal data to a provider outside the EU/EEA is a third-country transfer ([Art. 44–49](https://gdpr-info.eu/art-44-gdpr/)) and needs an adequacy decision or other safeguards such as Standard Contractual Clauses. The EU–US Data Privacy Framework is in force, but an appeal against it is pending before the CJEU, and its predecessors Safe Harbor and Privacy Shield were both invalidated. A provider's "no training" or "zero retention" policy does not by itself replace a transfer mechanism.
- **Data minimisation.** Art. 5(1)(c) and Art. 25 require personal data to be limited to what the purpose needs. Masking what the task does not need is the most direct way to do this.
- **Statutory secrecy (Swedish OSL 2009:400).** Handing unmasked records covered by secrecy to an external cloud party is a disclosure and can amount to unlawful disclosure (*röjande*). Since 1 July 2023, Chapter 10, Section 2 a OSL allows disclosure to a provider engaged only to technically process or store the information, unless that is inappropriate in the circumstances. Whether AI analysis counts as "only technical" processing depends on the contract, the tool and the use, and there is no guiding case law yet; the assessment rests with each authority. For the most sensitive information, masking, or an on-premises deployment, is often the most workable route.
- **Trade secrets.** Pricing, R&D, M&A details, tender bids and security details should not reach an external model unmasked.
- **Encoder AI, not an LLM.** Redact uses non-generative encoder models that evaluate context and group attributes per person (PID clusters). They catch indirect personal data (a job title, employer or date that identifies someone in combination), are deterministic, and do not follow instructions hidden in the document. Rule-based pattern matching over-redacts, and generative LLM anonymisation is non-deterministic and can be redirected by text in the document.
- **Measured accuracy.** On a held-out set of real documents annotated by lawyers and subject-matter experts (GDPR and OSL): precision 98.30 %, recall 93.17 %, F1 95.67 %.
- **Human review where judgement is needed.** Secrecy and access-to-information decisions often require a harm or prejudice assessment that no AI can make. The web review lets the user add or remove masks before they are burned in.
- **Irreversible result.** The output is a flattened PDF with the masks burned in; nothing can be recovered from under them.

## Use cases

| Who | Typical documents | Why mask first |
| --- | --- | --- |
| Municipalities and authorities | Case files, social-care and school records, decisions, FOIA requests | Statutory secrecy and GDPR before AI analysis or release to the public |
| Law firms and legal departments | Contracts, due diligence, litigation material | Client confidentiality and trade secrets before AI review |
| HR | CVs, investigations, employment files | Personal data, including special categories such as health and union membership |
| Healthcare and care providers | Records, referrals, incident reports | Health data (Art. 9) before summaries or translations by AI |
| Procurement | Tenders, bids, price breakdowns | Suppliers' trade secrets, for example unit prices, while what must stay public (such as the total amount payable on an invoice to a public body) is left unmasked |
| Customer service | Ticket and chat exports, complaints | Customers' personal data before analysis or training |
| Whistleblowing and compliance | Reports, investigation material | Protecting the reporter and the people named |
| AI and data teams | Documents feeding agents and automated pipelines | Masking as a fixed step before any external model, with no person in the loop |

## Deployment options

| | Hosted by a partner | On-premises at the customer |
| --- | --- | --- |
| Who runs the server | The partner, for many customers | The customer's own IT, for its own organisation |
| Customers in `tenants.json` | One per customer organisation | Usually one: the organisation itself (or one per department, to follow usage separately) |
| Redact backend | The partner's or Aigine's | Often the customer's own, on-premises (it can run on CPU only) |
| Who can reach the server | AI platforms over the internet | AI platforms over the internet, or only AI clients inside the network (see below) |

The installation steps below are the same for both. For an on-premises installation:

- **Reachability.** Cloud AI services (Claude, ChatGPT, Microsoft 365 Copilot, Gemini Enterprise, Le Chat) connect to the server from their own cloud, so the server must be reachable from the internet over HTTPS, even when it runs on-premises. The secret key in the address protects it. To keep the server internal only, use AI clients that run inside your network and connect from there, such as Claude Code, Visual Studio Code, Cursor, or a self-hosted chat platform with MCP support (for example LibreChat).
- **Internal certificates.** If the Redact backend uses a certificate from your own certificate authority, give Node.js the CA certificate instead of turning off verification: add `Environment=NODE_EXTRA_CA_CERTS=/path/to/internal-ca.pem` to the systemd service.
- **One customer.** Add your own organisation as the only customer with `tenants.js add --name "<your organisation>"` and its own backend tokens. The usage report then shows your own consumption.
- **Classified material.** Under Aigine's terms, production workloads containing statutorily classified material (for example at public authorities and state or municipally owned companies under OSL) require a dedicated or on-premises deployment.

## Requirements

| What | Requirement |
| --- | --- |
| Server | Linux, for example Ubuntu 24.04, with 2 GB RAM. The MCP server does no AI analysis itself, so it needs no GPU. |
| Node.js | Version 20 or later |
| Domain and HTTPS | Your own domain name, for example `mcp.example.com`, and a TLS certificate (for example Let's Encrypt) |
| Web server | nginx in front of the MCP server |
| Redact backend | The address of the Redact backend your customers use, and outbound HTTPS from the server to it |
| Per customer | The customer's own backend API token, and a link token if the customer should be able to review in the web interface |

The server must be reachable from the internet over HTTPS, because the AI platforms connect from their own cloud services, not from the customer's network.

## Install

This guide assumes the server is installed in `/opt/redact-mcp` and runs as a dedicated service user, `redact-mcp`.

1. Install Node.js 20 or later and nginx, if they are missing:

```bash
sudo apt update
sudo apt install -y nodejs npm nginx
node -v
```

2. Create the service user and the folder, and copy the files from the delivery (`server.js`, `tenants.js`, `tenant-store.js`, `usage-log.js`, `i18n.js`, `package.json`, `.env.example`):

```bash
sudo useradd --system --home /opt/redact-mcp --shell /usr/sbin/nologin redact-mcp
sudo mkdir -p /opt/redact-mcp
sudo cp server.js tenants.js tenant-store.js usage-log.js i18n.js package.json .env.example /opt/redact-mcp/
```

3. Install the dependencies and give the folder to the service user:

```bash
cd /opt/redact-mcp
sudo npm install --omit=dev --no-audit --no-fund
sudo chown -R redact-mcp:redact-mcp /opt/redact-mcp
sudo chmod 750 /opt/redact-mcp
```

If your distribution's Node.js is older than version 20, install a newer one from [nodejs.org](https://nodejs.org).

## Configure

Copy the example file and fill in your details:

```bash
cd /opt/redact-mcp
sudo -u redact-mcp cp .env.example .env
sudo -u redact-mcp chmod 600 .env
sudo -u redact-mcp nano .env
```

| Setting | Example | Meaning |
| --- | --- | --- |
| `PUBLIC_BASE_URL` | `https://mcp.example.com` | The server's public address, without `/mcp` and without a trailing slash. Required. |
| `REDACT_BACKEND_URL` | `https://redact.example.com` | Redact backend for all customers. A single customer can have its own. |
| `PORT` | `3200` | Local port that nginx forwards traffic to |
| `BRAND_NAME` | `Redact` | The name shown to users and in the AI assistant |
| `BRAND_LOGO_PATH` | `logo.png` | Your logo (PNG, JPG or SVG), in the folder or with a full path |
| `BRAND_WEBSITE_URL` | `https://example.com` | Your website. Opened by the (i) button in the upload box and shown in AI clients that support it. When empty, the (i) button goes to https://aigine.se/en/home/ |
| `BRAND_TERMS_URL` | `https://example.com/terms` | Link to your terms on the upload page |
| `BRAND_PRIVACY_URL` | `https://example.com/privacy` | Link to your privacy policy on the upload page |
| `DATA_REGION` | `EU` | Shown next to "zero retention" in the upload box. Leave empty if you do not want to state a region. |
| `UI_LANGUAGE` | `sv` | Default language for users: `sv` (Swedish), `fi` (Finnish) or `en` (English). The AI agent can choose another one per upload, matching the language the user writes in. |
| `DEFAULT_POLICY` | `Privacy` | Policy when the agent does not choose one: `Privacy`, `Secrecy` or `Privacy and Secrecy` |
| `MAX_FILE_SIZE_MB` | `50` | Largest file accepted |
| `EPHEMERAL_TTL_MINUTES` | `15` | How long uploaded and masked files remain available for download |
| `REVIEW_TTL_MINUTES` | `60` | When an unfinished review is deleted |
| `TENANTS_FILE` | `tenants.json` | The file with your customers: names, a hash of each customer's secret key (the key itself is never stored), the customer's backend tokens, status and any daily limit. Created and updated with `tenants.js`; do not edit it by hand. Readable by the service user only. Change it only if the file should live elsewhere, for example on an encrypted disk. |
| `USAGE_DIR` | `usage-data` | Folder for the usage log |

Put the logo in the folder and give the service user read access:

```bash
sudo cp logo.png /opt/redact-mcp/logo.png
sudo chown redact-mcp:redact-mcp /opt/redact-mcp/logo.png
```

A square logo of 256 × 256 pixels works best, since AI clients show it as a small icon. If you change the name, logo, website or language, your customers' AI clients may ask users to approve the connection again.

## Run as a service

Create the file `/etc/systemd/system/redact-mcp.service`. Check the path to Node.js with `which node` and change `ExecStart` if it is not `/usr/bin/node`.

```ini
[Unit]
Description=Redact MCP partner server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=redact-mcp
Group=redact-mcp
WorkingDirectory=/opt/redact-mcp
ExecStart=/usr/bin/node /opt/redact-mcp/server.js
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/opt/redact-mcp

[Install]
WantedBy=multi-user.target
```

Start the service and check that it answers:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now redact-mcp
sudo systemctl status redact-mcp
curl -s http://127.0.0.1:3200/mcp/health
```

The server's own log (`journalctl -u redact-mcp`) never contains customer keys, tokens or file names.

## nginx with HTTPS

Get a certificate, for example with Let's Encrypt:

```bash
sudo apt install -y certbot python3-certbot-nginx
sudo certbot certonly --nginx -d mcp.example.com
```

The customer key is part of the address. nginx normally logs the full address, so the log format below replaces the key with `***`. Create `/etc/nginx/conf.d/redact-mcp-log.conf`:

```nginx
# Hides the customer key in /mcp/k/<key> in access logs.
map $request_uri $redact_safe_uri {
    "~^/mcp/k/[^/?]+(.*)$"  "/mcp/k/***$1";
    default                 $request_uri;
}
log_format redact_safe '$remote_addr - [$time_local] "$request_method $redact_safe_uri" $status $body_bytes_sent $request_time';
```

Then create `/etc/nginx/sites-available/redact-mcp` and replace `mcp.example.com` with your domain:

```nginx
server {
    listen 80;
    server_name mcp.example.com;
    access_log /var/log/nginx/redact-mcp.access.log redact_safe;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    server_name mcp.example.com;

    ssl_certificate     /etc/letsencrypt/live/mcp.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/mcp.example.com/privkey.pem;

    access_log /var/log/nginx/redact-mcp.access.log redact_safe;
    # The error log can contain the full request line, so only critical errors are kept.
    error_log  /var/log/nginx/redact-mcp.error.log crit;

    # Uploads up to 50 MB; base64 in JSON is about a third larger.
    client_max_body_size 80m;

    location /mcp {
        proxy_pass http://127.0.0.1:3200;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection "";
        proxy_buffering off;
        # Masking a large document can take up to six minutes.
        proxy_read_timeout 400s;
        proxy_send_timeout 400s;
    }

    location / {
        return 404;
    }
}
```

Enable the configuration and check it:

```bash
sudo ln -s /etc/nginx/sites-available/redact-mcp /etc/nginx/sites-enabled/redact-mcp
sudo nginx -t
sudo systemctl reload nginx
curl -s https://mcp.example.com/mcp/health
```

The response should contain `"status":"ok"`.

The server can also run under a path on an existing domain, for example `https://example.com/redact/`. Set `PUBLIC_BASE_URL=https://example.com/redact` and use `location ^~ /redact/ { proxy_pass http://127.0.0.1:3200/; ... }` so nginx strips the prefix.

## Customers

Customers are managed with the `tenants.js` command. Always run it as the service user, so the customer file keeps the right owner. Changes take effect within a few seconds, without a restart.

### Add a customer

Give the customer's tokens as environment variables, so they do not end up in the shell history:

```bash
read -rs -p "API token: " TENANT_API_TOKEN; echo
read -rs -p "Link token (empty = no review): " TENANT_LINK_TOKEN; echo
export TENANT_API_TOKEN TENANT_LINK_TOKEN
sudo --preserve-env=TENANT_API_TOKEN,TENANT_LINK_TOKEN -u redact-mcp node /opt/redact-mcp/tenants.js add --name "Customer AB"
unset TENANT_API_TOKEN TENANT_LINK_TOKEN
```

The command prints the customer's id and unique MCP address:

```
Customer:    Customer AB (id: customer-ab)
MCP address: https://mcp.example.com/mcp/k/Xq7…(43 characters)…k2M
```

**The address is shown only this once.** The server stores only a hash, so it cannot be shown again. If it is lost, create a new one with `rotate`.

Options for `add`: `--daily-limit <number>` limits the number of documents per day, and `--backend-url <address>` sets a separate backend for that customer.

### Hand over the address

Send the address to the customer's IT contact over a secure channel, for example encrypted email or a password manager, together with the [customer IT guide](customer-it-guide.md). Anyone holding the address can use the customer's subscription.

### Manage customers

| Command | What it does |
| --- | --- |
| `tenants.js list` | Shows all customers, status, whether review is on, and daily limit |
| `tenants.js rotate <id>` | Creates a new address. The old one stops working immediately. |
| `tenants.js disable <id>` | Stops the customer's address, for example when the contract ends |
| `tenants.js enable <id>` | Turns the address back on |
| `tenants.js set <id> --daily-limit 500` | Changes the daily limit (0 = no limit) |
| `tenants.js set <id> --name "New name AB"` | Changes the customer's name |
| `tenants.js set <id> --from-env yes` | Replaces the tokens, read from `TENANT_API_TOKEN` and `TENANT_LINK_TOKEN` |

All commands are run the same way as above, for example:

```bash
sudo -u redact-mcp node /opt/redact-mcp/tenants.js rotate customer-ab
```

A customer without a link token gets no review in the web interface, and the review tool is not shown to that customer's AI assistant.

## Usage per customer

The server logs every masked document per customer. Show a month like this (without `--month`, the current month is shown):

```bash
sudo -u redact-mcp node /opt/redact-mcp/tenants.js usage --month 2026-12
```

| Column | Meaning |
| --- | --- |
| `documents` | Masked documents |
| `pages` | Masked pages |
| `direct` | Documents masked directly |
| `reviewed` | Documents reviewed in the web interface |
| `errors` | Failed attempts |

The log is in `usage-data/usage-YYYY-MM.jsonl`, one line per event. It holds only the customer id, time, mode, policy, number of pages and file size, never file names, content or IP addresses. Since each customer uses its own subscription, usage per customer is also visible in the Redact backend.

## Test

Add a test customer and call its address. Use a test customer so that no real customer's address ends up in the shell history, and disable the test customer afterwards.

```bash
curl -s -X POST "https://mcp.example.com/mcp/k/<test customer key>" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}'
```

The response should contain your name (`BRAND_NAME`). Then connect the test customer in a real AI assistant following the customer IT guide, and mask a document without real personal data. The address `https://mcp.example.com/mcp` without a key must answer 404.

## Upgrade

When you receive a new version, read `CHANGELOG.md` first. If the major number has changed (for example from 1.x to 2.0), the upgrade requires action from you, described in the changelog. Then copy the new files over the old ones. `.env`, `tenants.json`, `usage-data` and the logo are not affected.

```bash
sudo cp server.js tenants.js tenant-store.js usage-log.js i18n.js package.json /opt/redact-mcp/
cd /opt/redact-mcp && sudo npm install --omit=dev --no-audit --no-fund
sudo chown -R redact-mcp:redact-mcp /opt/redact-mcp
sudo systemctl restart redact-mcp
curl -s http://127.0.0.1:3200/mcp/health
```

The version number is shown in the `health` response.

When the upload box changes (see the changelog), Claude may show no upload box in chats that already used Redact, because it remembers the earlier box. A new chat fixes it; if not, the user removes the connection and adds it again. ChatGPT can keep the box's earlier address and show "Couldn't open …"; the server answers earlier addresses too (since 1.4.0), and Retry, a new chat or refreshing the connection in ChatGPT's settings clears what ChatGPT kept. The same applies after you change the branding (name, logo, website, language). The customer guide says the same under Troubleshooting.

## Backup

Back up `.env`, `tenants.json`, `usage-data` and the logo. `tenants.json` contains your customers' backend tokens: encrypt the backup. Documents are never stored and need no backup.

## Security and data protection

| What | Where | Protection |
| --- | --- | --- |
| Customers' address keys | Nowhere in plain text | Only SHA-256 hashes in `tenants.json` |
| Customers' backend tokens | `tenants.json` | Readable by the service user only (0600). Encrypt backups of it. |
| Uploaded and masked documents | Temporary folder on the server | Deleted after 15 minutes, and from the backend right after delivery |
| Unfinished reviews | Redact backend | Deleted after 60 minutes |
| Usage | `usage-data` | Metadata only, never file names, content or IP addresses |
| Logs | journald and nginx | No keys, tokens or file names, if the nginx log format above is used |

An unknown or disabled address gets the same answer (404) as a wrong path, so the server does not reveal whether a customer exists. The keys are 256 bits long and cannot be guessed.

## Limits

- **One instance.** Uploads, downloads and reviews in progress are held in the server's memory. Run one instance only, with no load balancing across several. A restart interrupts uploads in progress.
- **The daily limit** is counted in memory and resets at restart.
- **Shared address.** All users at a customer share the same address, so usage is visible per customer but not per user.
