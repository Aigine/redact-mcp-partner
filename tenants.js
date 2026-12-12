#!/usr/bin/env node
// Manage customers (tenants) of the Redact MCP partner server.
//
//   node tenants.js add --name "Customer AB" --api-token <token> [--link-token <token>] [--backend-url <url>] [--daily-limit <n>]
//   node tenants.js list
//   node tenants.js rotate <id>          new secret address; the old one stops working
//   node tenants.js disable <id>         stop the customer's address
//   node tenants.js enable <id>
//   node tenants.js set <id> [--name ..] [--api-token ..] [--link-token ..] [--backend-url ..] [--daily-limit <n>]
//   node tenants.js usage [--month YYYY-MM]
//
// Tokens can be given in the environment instead of on the command line (keeps them
// out of shell history): TENANT_API_TOKEN and TENANT_LINK_TOKEN are used by `add`,
// and by `set` together with --from-env.
//
// The server picks up changes within a few seconds; no restart needed.

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { generateKey, hashKey, readRegistry, writeRegistry } from "./tenant-store.js";
import { summariseMonth } from "./usage-log.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Read .env (same file as the server) for PUBLIC_BASE_URL, TENANTS_FILE and USAGE_DIR.
const envPath = process.env.REDACT_PARTNER_ENV || path.join(__dirname, ".env");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#") || !t.includes("=")) continue;
    const k = t.slice(0, t.indexOf("=")).trim();
    let v = t.slice(t.indexOf("=") + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[k] === undefined) process.env[k] = v;
  }
}
const resolvePath = (p) => (path.isAbsolute(p) ? p : path.join(__dirname, p));
const TENANTS_FILE = resolvePath(process.env.TENANTS_FILE || "tenants.json");
const USAGE_DIR = resolvePath(process.env.USAGE_DIR || "usage-data");
const PUBLIC_ORIGIN = (process.env.PUBLIC_BASE_URL || "").replace(/\/+$/, "").replace(/\/mcp$/i, "");

function fail(msg) {
  console.error(`Error: ${msg}`);
  process.exit(1);
}

function parseFlags(args) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("--")) {
      const name = a.slice(2);
      const val = args[i + 1];
      if (val === undefined || val.startsWith("--")) fail(`--${name} needs a value`);
      flags[name] = val;
      i++;
    } else {
      rest.push(a);
    }
  }
  return { flags, rest };
}

function slugify(name) {
  return name.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "customer";
}

function addressFor(key) {
  const base = PUBLIC_ORIGIN || "https://<PUBLIC_BASE_URL>";
  return `${base}/mcp/k/${key}`;
}

function printAddress(tenant, key) {
  console.log("");
  console.log(`Customer:    ${tenant.name} (id: ${tenant.id})`);
  console.log(`MCP address: ${addressFor(key)}`);
  console.log("");
  console.log("Give this address to the customer's IT over a secure channel. It is shown only now:");
  console.log("only a hash is stored, so it cannot be shown again. If it is lost, run `rotate`.");
  if (!PUBLIC_ORIGIN) console.log("Note: PUBLIC_BASE_URL is not set in .env; replace <PUBLIC_BASE_URL> with your server's address.");
}

function tokensFromEnv(flags) {
  if (flags["api-token"] === undefined && process.env.TENANT_API_TOKEN) flags["api-token"] = process.env.TENANT_API_TOKEN;
  if (flags["link-token"] === undefined && process.env.TENANT_LINK_TOKEN) flags["link-token"] = process.env.TENANT_LINK_TOKEN;
}

function applyFields(tenant, flags) {
  if (flags.name !== undefined) tenant.name = flags.name;
  if (flags["api-token"] !== undefined) tenant.apiToken = flags["api-token"];
  if (flags["link-token"] !== undefined) tenant.linkToken = flags["link-token"];
  if (flags["backend-url"] !== undefined) tenant.backendUrl = flags["backend-url"].replace(/\/+$/, "");
  if (flags["daily-limit"] !== undefined) {
    const n = Number(flags["daily-limit"]);
    if (!Number.isInteger(n) || n < 0) fail("--daily-limit must be a whole number (0 = no limit)");
    tenant.dailyLimit = n;
  }
}

function findTenant(data, id) {
  const t = data.tenants.find((x) => x.id === id);
  if (!t) fail(`No customer with id "${id}". Run \`list\` to see the ids.`);
  return t;
}

const [command, ...args] = process.argv.slice(2);
const { flags, rest } = parseFlags(args);
const now = new Date().toISOString();

switch (command) {
  case "add": {
    if (!flags.name) fail("--name is required");
    tokensFromEnv(flags);
    if (!flags["api-token"]) fail("--api-token (or TENANT_API_TOKEN in the environment) is required: the customer's own backend API token");
    const data = readRegistry(TENANTS_FILE);
    let id = flags.id || slugify(flags.name);
    if (data.tenants.some((t) => t.id === id)) {
      let n = 2;
      while (data.tenants.some((t) => t.id === `${id}-${n}`)) n++;
      id = `${id}-${n}`;
    }
    const key = generateKey();
    const tenant = { id, name: flags.name, keyHash: hashKey(key), active: true, apiToken: "", linkToken: "", backendUrl: "", dailyLimit: 0, createdAt: now, keyRotatedAt: now };
    applyFields(tenant, flags);
    data.tenants.push(tenant);
    writeRegistry(TENANTS_FILE, data);
    printAddress(tenant, key);
    break;
  }
  case "list": {
    const data = readRegistry(TENANTS_FILE);
    if (data.tenants.length === 0) {
      console.log("No customers yet. Add one with: node tenants.js add --name \"Customer AB\" --api-token <token>");
      break;
    }
    const rows = data.tenants.map((t) => ({
      id: t.id,
      name: t.name,
      status: t.active === false ? "disabled" : "active",
      review: t.linkToken ? "yes" : "no",
      dailyLimit: t.dailyLimit ? String(t.dailyLimit) : "-",
      backend: t.backendUrl || "(default)",
      keyRotated: (t.keyRotatedAt || t.createdAt || "").slice(0, 10)
    }));
    console.table(rows);
    break;
  }
  case "rotate": {
    const id = rest[0] || fail("Give the customer id: node tenants.js rotate <id>");
    const data = readRegistry(TENANTS_FILE);
    const tenant = findTenant(data, id);
    const key = generateKey();
    tenant.keyHash = hashKey(key);
    tenant.keyRotatedAt = now;
    writeRegistry(TENANTS_FILE, data);
    console.log("The old address has stopped working.");
    printAddress(tenant, key);
    break;
  }
  case "disable":
  case "enable": {
    const id = rest[0] || fail(`Give the customer id: node tenants.js ${command} <id>`);
    const data = readRegistry(TENANTS_FILE);
    const tenant = findTenant(data, id);
    tenant.active = command === "enable";
    tenant.updatedAt = now;
    writeRegistry(TENANTS_FILE, data);
    console.log(`${tenant.name} (${tenant.id}) is now ${tenant.active ? "active" : "disabled"}.`);
    break;
  }
  case "set": {
    const id = rest[0] || fail("Give the customer id: node tenants.js set <id> --api-token <token> ...");
    const data = readRegistry(TENANTS_FILE);
    const tenant = findTenant(data, id);
    if (flags["from-env"] !== undefined) {
      delete flags["from-env"];
      tokensFromEnv(flags);
    }
    applyFields(tenant, flags);
    tenant.updatedAt = now;
    writeRegistry(TENANTS_FILE, data);
    console.log(`Updated ${tenant.name} (${tenant.id}).`);
    break;
  }
  case "usage": {
    const month = flags.month || now.slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(month)) fail("--month must look like 2026-12");
    const data = readRegistry(TENANTS_FILE);
    const names = new Map(data.tenants.map((t) => [t.id, t.name]));
    const summary = summariseMonth(USAGE_DIR, month);
    if (summary.size === 0) {
      console.log(`No usage recorded for ${month}.`);
      break;
    }
    const rows = [...summary.entries()].map(([id, s]) => ({ customer: names.get(id) || id, id, documents: s.documents, pages: s.pages, direct: s.direct, reviewed: s.reviewed, errors: s.errors }));
    rows.sort((a, b) => b.pages - a.pages);
    console.log(`Usage ${month}`);
    console.table(rows);
    break;
  }
  default:
    console.log(`Manage customers of the Redact MCP partner server.

  node tenants.js add --name "Customer AB" --api-token <token> [--link-token <token>] [--backend-url <url>] [--daily-limit <n>]
  node tenants.js list
  node tenants.js rotate <id>
  node tenants.js disable <id>
  node tenants.js enable <id>
  node tenants.js set <id> [--name ..] [--api-token ..] [--link-token ..] [--backend-url ..] [--daily-limit <n>] [--from-env yes]
  node tenants.js usage [--month YYYY-MM]

Tokens can come from TENANT_API_TOKEN / TENANT_LINK_TOKEN instead of the command line.`);
    if (command && command !== "help") process.exit(1);
}
