// Customer (tenant) registry for the Redact MCP partner server.
//
// Each customer gets its own secret MCP address: <PUBLIC_BASE_URL>/mcp/k/<key>.
// Only a SHA-256 hash of the key is stored, so the addresses cannot be read
// back from tenants.json. The customer's own backend tokens (one subscription
// per customer) are stored in plain text because the server must send them to
// the Redact backend; keep the file readable by the service user only (0600).

import crypto from "crypto";
import fs from "fs";
import path from "path";

export const KEY_BYTES = 32; // 256-bit keys, 43 characters in base64url

export function generateKey() {
  return crypto.randomBytes(KEY_BYTES).toString("base64url");
}

export function hashKey(key) {
  return crypto.createHash("sha256").update(String(key)).digest("hex");
}

// A key is 43 base64url characters; anything else is rejected before hashing.
export function looksLikeKey(key) {
  return typeof key === "string" && /^[A-Za-z0-9_-]{43}$/.test(key);
}

export function emptyRegistry() {
  return { version: 1, tenants: [] };
}

export function readRegistry(file) {
  if (!fs.existsSync(file)) return emptyRegistry();
  const raw = fs.readFileSync(file, "utf8");
  const data = raw.trim() ? JSON.parse(raw) : emptyRegistry();
  if (!Array.isArray(data.tenants)) throw new Error(`${file}: "tenants" must be an array`);
  return data;
}

// Atomic write (temp file + rename) with owner-only permissions.
export function writeRegistry(file, data) {
  const dir = path.dirname(path.resolve(file));
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch {}
}

// Server-side view: reloads the file when it changes, so customers added,
// rotated or disabled with tenants.js take effect without a restart.
export function createTenantStore(file, log = () => {}) {
  let byHash = new Map();
  let byId = new Map();
  let loadedMtime = -1;
  let lastCheck = 0;

  function load() {
    let mtime = -1;
    try { mtime = fs.statSync(file).mtimeMs; } catch { mtime = -1; }
    if (mtime === loadedMtime) return;
    try {
      const data = readRegistry(file);
      const nextByHash = new Map();
      const nextById = new Map();
      for (const t of data.tenants) {
        if (!t || !t.id || !t.keyHash) continue;
        nextById.set(t.id, t);
        if (t.active !== false) nextByHash.set(t.keyHash, t);
      }
      byHash = nextByHash;
      byId = nextById;
      loadedMtime = mtime;
      log(`[Tenants] Loaded ${nextById.size} customer(s), ${nextByHash.size} active, from ${file}`);
    } catch (err) {
      // Keep the previous registry if the file is half-written or invalid.
      log(`[Tenants] Could not load ${file}: ${err.message} (keeping previous registry)`);
    }
  }

  function refresh() {
    const now = Date.now();
    if (now - lastCheck < 2000) return;
    lastCheck = now;
    load();
  }

  load();

  return {
    findByKey(key) {
      if (!looksLikeKey(key)) return null;
      refresh();
      return byHash.get(hashKey(key)) || null;
    },
    getById(id) {
      refresh();
      return byId.get(id) || null;
    },
    count() {
      refresh();
      return { total: byId.size, active: byHash.size };
    }
  };
}
