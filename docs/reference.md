# Reference

Applies to the version in `package.json`. Update this file in the same change as the code (see `releasing.md`).

## Settings (`.env`)

The server and `tenants.js` read `.env` next to `server.js` (another file can be given with `REDACT_PARTNER_ENV`). Variables already set in the environment take precedence.

| Setting | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3200` | Local port |
| `LISTEN_HOST` | `127.0.0.1` | Interface to listen on; keep it local and put nginx in front |
| `PUBLIC_BASE_URL` | none | Public HTTPS address without `/mcp` and without a trailing slash. It may include a path when the server runs under a prefix (`https://example.com/redact`, with nginx stripping the prefix). Without it, links are built from request headers. |
| `REDACT_BACKEND_URL` | none | Redact backend for all customers; a customer can override it with `backendUrl` |
| `ALLOW_SELF_SIGNED` | `false` | Accept self-signed backend certificates (test backends only) |
| `BRAND_NAME` | `Redact` | Name shown to users, in the widget and as MCP server title |
| `BRAND_LOGO_PATH` | `logo.png` | Logo (PNG, JPG or SVG) for the widget, upload page and MCP server icon; missing file = no logo |
| `BRAND_WEBSITE_URL` | empty | Opened by the (i) button in the upload widget (empty: https://aigine.se/en/home/) and sent as `websiteUrl` in the MCP server info when set |
| `BRAND_TERMS_URL` | empty | Terms link on the upload page |
| `BRAND_PRIVACY_URL` | empty | Privacy policy link on the upload page |
| `DATA_REGION` | empty | Shown as "<region> · Ingen lagring" and mentioned to agents; empty = no region is stated |
| `UI_LANGUAGE` | `sv` | Default user interface language: `sv` (Swedish), `fi` (Finnish) or `en` (English). The agent can override it per upload with `create_upload_link` `language`. |
| `DEFAULT_POLICY` | `Privacy` | `Privacy`, `Secrecy` or `Privacy and Secrecy` |
| `MAX_FILE_SIZE_MB` | `50` | Largest accepted file; JSON bodies may be 1.5 times larger (base64) |
| `EPHEMERAL_TTL_MINUTES` | `15` | Lifetime of upload slots and download links |
| `REVIEW_TTL_MINUTES` | `60` | Unfinished review sessions are deleted from the backend after this |
| `TENANTS_FILE` | `tenants.json` | Customer registry (relative paths are relative to the server folder) |
| `USAGE_DIR` | `usage-data` | Usage log folder |

Changing `BRAND_NAME`, the logo, `BRAND_WEBSITE_URL`, `UI_LANGUAGE`, `DATA_REGION`, `DEFAULT_POLICY` or `MAX_FILE_SIZE_MB` changes the widget address (`ui://<slug>/widget-<hash>.html`), and MCP clients may ask users to approve the connector again. Earlier addresses keep working: the server answers every `ui://<slug>/widget-<anything>.html` with the current widget, because ChatGPT can keep the address from when the connection was added (since 1.4.0).

## Customer registry (`tenants.json`)

Written by `tenants.js`; edit by hand only when the server is stopped.

```json
{
  "version": 1,
  "tenants": [
    {
      "id": "customer-ab",
      "name": "Customer AB",
      "keyHash": "<sha256 hex of the key>",
      "active": true,
      "apiToken": "<customer's backend API token>",
      "linkToken": "<customer's link token, empty = no web review>",
      "backendUrl": "",
      "dailyLimit": 0,
      "createdAt": "2026-12-11T10:00:00.000Z",
      "keyRotatedAt": "2026-12-11T10:00:00.000Z"
    }
  ]
}
```

## Command line (`tenants.js`)

| Command | Effect |
| --- | --- |
| `add --name <name> [--api-token ..] [--link-token ..] [--backend-url ..] [--daily-limit n] [--id ..]` | Adds a customer and prints its MCP address once |
| `list` | Lists customers (no tokens or keys) |
| `rotate <id>` | New address; the old one stops working |
| `disable <id>` / `enable <id>` | Stops or restarts a customer's address |
| `set <id> [--name ..] [--api-token ..] [--link-token ..] [--backend-url ..] [--daily-limit n] [--from-env yes]` | Changes fields; `--from-env yes` reads tokens from the environment |
| `usage [--month YYYY-MM]` | Documents, pages, direct, reviewed and errors per customer |

`add` reads `TENANT_API_TOKEN` and `TENANT_LINK_TOKEN` when the flags are missing. The server picks up changes within about 2 seconds.

## HTTP endpoints

| Method and path | Purpose |
| --- | --- |
| `GET /mcp/health` | Status, version and number of active customers |
| `POST/GET/DELETE /mcp/k/<key>` | The customer's MCP endpoint (Streamable HTTP, stateless) |
| `GET /mcp/k/<key>/sse`, `POST /mcp/messages?sessionId=` | Legacy SSE transport |
| `POST /mcp/k/<key>/api/upload` | Raw file upload for agents (header `X-Filename`); returns `upload_id` |
| `POST /mcp/api/upload/<upload_id>` | Upload into an existing slot (upload page and widget) |
| `GET /mcp/upload/<upload_id>` | Upload page for people, in the language chosen for the upload (or `?lang=sv|fi|en`, else `UI_LANGUAGE`) |
| `GET /mcp/download/<token>` | Masked PDF; `?inline=1` opens it in the browser |
| `/mcp` | Always 404; not a customer address |

Unknown or disabled keys answer 404, like any unknown path. Upload pages, download links and review links never contain the customer key.

## MCP tools

| Tool | Available | Input | Result |
| --- | --- | --- | --- |
| `create_upload_link` | Always | `language?` (`sv`, `fi`, `en`: the language the user writes in, not the document's; `en` for any other language), `policy?`, `require_human_review?`: the choices the user already made in the chat | `upload_id`, `upload_url`; shows the upload widget in that language |
| `propose_masking` | Always | exactly one of `upload_id`, `document_base64`, `file_url`; `filename?`, `policy?`, `require_human_review?` | `download_url` (status `processed`) or `review_url` + `doc_id` (status `awaiting_review`) |
| `fetch_reviewed_document` | Customers with a link token | `doc_id` | `download_url` for the reviewed PDF; deletes the backend copy |

The agent instructions tell the AI agent to always pass `language` in a chat with a person, to take it from the language the user writes in rather than from the document, to use `en` for languages other than Swedish and Finnish, and to pass a new language on the next upload if the user switches language. An upload box already shown keeps its language.

`require_human_review` only exists for customers with a link token.

When `create_upload_link` gets every choice (the policy, plus `require_human_review` for customers with a link token), the widget hides the choices behind a one-line summary with a change button and starts masking as soon as a file is chosen. With some choices missing it shows the given ones preselected and waits for the user. After an error it shows the choices and the button again. Results are JSON in `content[0].text` and `structuredContent`; errors have `isError: true` and `status: "error"`.

## Backend calls

All calls use the customer's own `Authorization: Bearer <apiToken>` against the customer's backend URL:

| Call | When |
| --- | --- |
| `POST /api/doc/upload/form` | Every masking (with `claimable` and `linkToken` for review) |
| `GET /api/doc/<id>/ai-progress` | Polling until analysis is complete (up to 355 s) |
| `POST /api/doc/<id>/redact` | Burning in the masks |
| `GET /api/doc/<id>/resource?type=PROCESSED` | Fetching the masked PDF |
| `GET /api/doc/<id>` | Review status |
| `DELETE /api/doc/<id>` | After delivery, on errors and when a review expires |

## Usage log

One JSON line per event in `usage-data/usage-YYYY-MM.jsonl`:

| Field | Values |
| --- | --- |
| `ts` | ISO time |
| `tenant` | Customer id |
| `event` | `masked`, `review_started`, `error` |
| `mode` | `direct` or `review` |
| `policy` | Policy used |
| `pages` | Pages masked (for `masked`) |
| `bytes` | Input size (direct masking only) |

A reviewed document is logged as `masked` once, when it is finished (by `fetch_reviewed_document` or by the review watcher that checks open reviews every 20 seconds).
