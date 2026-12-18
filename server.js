// Redact MCP partner server – multi-customer edition.
//
// A separate copy of the public Aigine Redact MCP server
// for partners that resell Redact as SaaS. Differences from the public server:
//   - Each customer has its own secret MCP address (<PUBLIC_BASE_URL>/mcp/k/<key>)
//     and its own backend subscription (API token + link token), kept in tenants.json.
//   - No free tier, no per-IP limit; optional daily document limit per customer.
//   - Partner branding (name, logo, links) and a Swedish (or English) user interface.
//   - Per-customer usage log (metadata only) instead of the Aigine metrics dashboard.
// Agent-facing texts stay in English.

import express from "express";
import crypto from "crypto";
import dns from "dns/promises";
import net from "net";
import fs from "fs";
import path from "path";
import os from "os";
import { fileURLToPath } from "url";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { z } from "zod";
import { createTenantStore } from "./tenant-store.js";
import { createUsageLog } from "./usage-log.js";
import { getTexts } from "./i18n.js";

// ============================================================================
// 1. CONFIGURATION (.env next to this file; no secrets in source code)
// ============================================================================
const __dirname = path.dirname(fileURLToPath(import.meta.url));

// The version lives in package.json only (see docs/releasing.md).
export const SERVER_VERSION = JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8")).version;
const envPath = process.env.REDACT_PARTNER_ENV || path.join(__dirname, ".env");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = val;
  }
}

function resolvePath(p) {
  if (!p) return "";
  return path.isAbsolute(p) ? p : path.join(__dirname, p);
}

const PORT = Number(process.env.PORT || 3200);
const LISTEN_HOST = process.env.LISTEN_HOST || "127.0.0.1";
const PUBLIC_ORIGIN = (process.env.PUBLIC_BASE_URL || "").replace(/\/+$/, "").replace(/\/mcp$/i, "");
const DEFAULT_BACKEND_URL = (process.env.REDACT_BACKEND_URL || "").replace(/\/+$/, "");

if (process.env.ALLOW_SELF_SIGNED === "true") {
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
}

const VALID_POLICIES = ["Privacy", "Secrecy", "Privacy and Secrecy"];
const DEFAULT_POLICY = VALID_POLICIES.includes(process.env.DEFAULT_POLICY) ? process.env.DEFAULT_POLICY : "Privacy";

const MAX_FILE_SIZE_MB = Number(process.env.MAX_FILE_SIZE_MB || 50);
const MAX_FILE_BYTES = MAX_FILE_SIZE_MB * 1024 * 1024;
const JSON_BODY_LIMIT_MB = Math.ceil(MAX_FILE_SIZE_MB * 1.5);
const EPHEMERAL_TTL_MS = Number(process.env.EPHEMERAL_TTL_MINUTES || 15) * 60 * 1000;
const REVIEW_TTL_MS = Number(process.env.REVIEW_TTL_MINUTES || 60) * 60 * 1000;

const BRAND_NAME = (process.env.BRAND_NAME || "Redact").trim();
const BRAND_SLUG = BRAND_NAME.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "redact";
const BRAND_WEBSITE_URL = (process.env.BRAND_WEBSITE_URL || "").trim();
// Target of the (i) button in the upload widget.
const INFO_URL = BRAND_WEBSITE_URL || "https://aigine.se/en/home/";
const BRAND_TERMS_URL = (process.env.BRAND_TERMS_URL || "").trim();
const BRAND_PRIVACY_URL = (process.env.BRAND_PRIVACY_URL || "").trim();
const BRAND_LOGO_PATH = resolvePath(process.env.BRAND_LOGO_PATH || "logo.png");
const DATA_REGION = (process.env.DATA_REGION || "").trim(); // e.g. "EU"; empty = not stated
const UI_LANGUAGE = (process.env.UI_LANGUAGE || "sv").trim().toLowerCase();
const T = getTexts(UI_LANGUAGE);

const TENANTS_FILE = resolvePath(process.env.TENANTS_FILE || "tenants.json");
const USAGE_DIR = resolvePath(process.env.USAGE_DIR || "usage-data");

function log(msg) {
  console.log(`[${new Date().toISOString()}] ${msg}`);
}

const tenants = createTenantStore(TENANTS_FILE, log);
const usage = createUsageLog(USAGE_DIR, log);

if (!DEFAULT_BACKEND_URL) {
  log("WARNING: REDACT_BACKEND_URL is not set. Every customer in tenants.json then needs its own backendUrl.");
}
if (!PUBLIC_ORIGIN) {
  log("WARNING: PUBLIC_BASE_URL is not set. Links are built from request headers; set it in production.");
}

function loadLogo() {
  try {
    if (!BRAND_LOGO_PATH || !fs.existsSync(BRAND_LOGO_PATH)) return null;
    const ext = path.extname(BRAND_LOGO_PATH).toLowerCase();
    const mimeType = ext === ".svg" ? "image/svg+xml" : ext === ".jpg" || ext === ".jpeg" ? "image/jpeg" : "image/png";
    const dataUri = `data:${mimeType};base64,${fs.readFileSync(BRAND_LOGO_PATH).toString("base64")}`;
    return { mimeType, dataUri };
  } catch (err) {
    log(`WARNING: Could not read logo ${BRAND_LOGO_PATH}: ${err.message}`);
    return null;
  }
}
const LOGO = loadLogo();
const SERVER_ICONS = LOGO ? [{ src: LOGO.dataUri, mimeType: LOGO.mimeType }] : undefined;

const EPHEMERAL_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "redact-partner-"));

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getOriginUrl(req) {
  if (PUBLIC_ORIGIN) return PUBLIC_ORIGIN;
  const proto = (req.headers["x-forwarded-proto"] || req.protocol || "https").split(",")[0].trim();
  const host = (req.headers["x-forwarded-host"] || req.headers.host || `localhost:${PORT}`).split(",")[0].trim();
  return `${proto}://${host}`;
}

// Links shared with people (upload page, download, review) never contain the
// customer key: they use the plain base. Only the MCP endpoint and the upload
// API without an upload slot need the keyed base.
function buildContext(req, tenant, key) {
  const originUrl = getOriginUrl(req);
  return {
    originUrl,
    mcpBaseUrl: `${originUrl}/mcp`,
    tenantBaseUrl: `${originUrl}/mcp/k/${key}`,
    tenant
  };
}

function backendFor(tenant) {
  const base = (tenant.backendUrl || DEFAULT_BACKEND_URL || "").replace(/\/+$/, "");
  if (!base) throw new Error("No backend URL configured for this customer.");
  if (!tenant.apiToken) throw new Error("No API token configured for this customer.");
  return {
    base,
    headers: { Authorization: `Bearer ${tenant.apiToken}` },
    linkToken: tenant.linkToken || ""
  };
}

// ============================================================================
// 2. PER-CUSTOMER DAILY LIMIT & EPHEMERAL STORE (zero retention)
// ============================================================================
const tenantCounters = new Map(); // tenantId -> { day, count }
const uploadSlots = new Map();    // uploadId -> { tenantId, createdAt, expiresAt, uploaded, filePath, filename, sizeBytes }
const downloadSlots = new Map();  // token -> { createdAt, expiresAt, filePath, filename, downloads }
const pendingReviews = new Map(); // docId/publicId -> { tenantId, numericDocId, publicId, filename, policy, createdAt, expiresAt, counted }

// Counts every document (also without a limit), so a limit set during the day
// applies to what the customer has already used today.
function checkDailyLimit(tenant, consume = true) {
  const limit = Number(tenant.dailyLimit) || 0;
  const day = new Date().toISOString().slice(0, 10);
  let entry = tenantCounters.get(tenant.id);
  if (!entry || entry.day !== day) {
    entry = { day, count: 0 };
    tenantCounters.set(tenant.id, entry);
  }
  if (limit > 0 && entry.count >= limit) return false;
  if (consume) entry.count += 1;
  return true;
}

function safeUnlink(filePath) {
  if (!filePath) return;
  try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch {}
}

async function safeDeleteRemote(tenant, docId) {
  try {
    const be = backendFor(tenant);
    await fetchWithRetry(`${be.base}/api/doc/${docId}`, { method: "DELETE", headers: be.headers }, 2);
  } catch (err) {
    log(`Warning: Failed to delete remote doc ${docId} for ${tenant?.id}: ${err.message}`);
  }
}

setInterval(() => {
  const now = Date.now();
  for (const [id, slot] of uploadSlots.entries()) {
    if (now >= slot.expiresAt) { safeUnlink(slot.filePath); uploadSlots.delete(id); }
  }
  for (const [token, slot] of downloadSlots.entries()) {
    if (now >= slot.expiresAt) { safeUnlink(slot.filePath); downloadSlots.delete(token); }
  }
  for (const [id, rev] of pendingReviews.entries()) {
    if (now >= rev.expiresAt) {
      pendingReviews.delete(id);
      if (!rev.remoteDeleted) {
        rev.remoteDeleted = true;
        const tenant = tenants.getById(rev.tenantId);
        if (tenant) safeDeleteRemote(tenant, rev.numericDocId);
      }
    }
  }
}, 60_000).unref();

function cleanupAllEphemeral() {
  try { fs.rmSync(EPHEMERAL_DIR, { recursive: true, force: true }); } catch {}
}
process.on("SIGINT", () => { cleanupAllEphemeral(); process.exit(0); });
process.on("SIGTERM", () => { cleanupAllEphemeral(); process.exit(0); });

// ============================================================================
// 3. NETWORK HELPERS (retry + SSRF protection for file_url)
// ============================================================================
async function fetchWithRetry(url, options = {}, retries = 3) {
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, options);
      if ([502, 503, 504].includes(res.status) && attempt < retries) {
        await new Promise((r) => setTimeout(r, 800 * attempt));
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 800 * attempt));
    }
  }
  throw lastErr;
}

function isPrivateOrReservedIp(ip) {
  if (net.isIPv4(ip)) {
    const p = ip.split(".").map(Number);
    if (p[0] === 10 || p[0] === 127 || p[0] === 0) return true;
    if (p[0] === 169 && p[1] === 254) return true;
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
    if (p[0] === 192 && p[1] === 168) return true;
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const n = ip.toLowerCase();
    if (n === "::1" || n === "::") return true;
    if (n.startsWith("fc") || n.startsWith("fd") || n.startsWith("fe80")) return true;
    if (n.startsWith("::ffff:")) return isPrivateOrReservedIp(n.slice(7));
  }
  return false;
}

async function fetchExternalFileSafely(fileUrl) {
  const parsed = new URL(fileUrl);
  if (!["https:", "http:"].includes(parsed.protocol)) {
    throw new Error("Only http:// and https:// URLs are allowed in file_url.");
  }
  const records = await dns.lookup(parsed.hostname, { all: true });
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) throw new Error("Blocked private or internal network address in file_url.");
  }
  const res = await fetchWithRetry(fileUrl, { redirect: "error" }, 2);
  if (!res.ok) throw new Error(`Failed to fetch file_url: HTTP ${res.status}`);
  const contentLength = Number(res.headers.get("content-length") || 0);
  if (contentLength > MAX_FILE_BYTES) throw new Error(`File exceeds maximum size of ${MAX_FILE_SIZE_MB} MB.`);
  const ab = await res.arrayBuffer();
  if (ab.byteLength > MAX_FILE_BYTES) throw new Error(`File exceeds maximum size of ${MAX_FILE_SIZE_MB} MB.`);
  return { buffer: Buffer.from(ab), inferredFilename: decodeURIComponent(path.basename(parsed.pathname) || "document.pdf") };
}

// ============================================================================
// 4. MASKING AGAINST THE CUSTOMER'S REDACT BACKEND
// ============================================================================
function getFilterOptions(policy) {
  if (policy === "Privacy") return { general: true, sensitive: true, secrecy: false };
  if (policy === "Secrecy") return { general: false, sensitive: false, secrecy: true };
  return { general: true, sensitive: true, secrecy: true };
}

function registerDownloadFile(pdfBuffer, originalFilename, mcpBaseUrl) {
  const token = crypto.randomBytes(24).toString("hex");
  const parsed = path.parse(originalFilename || "document.pdf");
  const outFilename = `${parsed.name || "document"}-masked.pdf`;
  const tempPath = path.join(EPHEMERAL_DIR, `dl-${token}.pdf`);
  fs.writeFileSync(tempPath, pdfBuffer);
  downloadSlots.set(token, {
    createdAt: Date.now(),
    expiresAt: Date.now() + EPHEMERAL_TTL_MS,
    filePath: tempPath,
    filename: outFilename,
    downloads: 0
  });
  return { downloadUrl: `${mcpBaseUrl}/download/${token}`, outFilename };
}

function jsonResult(payload, isError = false) {
  const result = { content: [{ type: "text", text: JSON.stringify(payload) }] };
  if (!isError) result.structuredContent = payload;
  if (isError) result.isError = true;
  return result;
}

async function runMasking(args, ctx) {
  const tenant = ctx.tenant;
  const mode = args.require_human_review === true ? "review" : "direct";
  const policy = args.policy || DEFAULT_POLICY;
  try {
    const result = await runMaskingInner(args, ctx);
    const payload = result.structuredContent || {};
    if (payload.status === "processed") {
      usage.record({ tenant: tenant.id, event: "masked", mode: "direct", policy, pages: payload.pages || 0, bytes: payload._bytes || 0 });
      delete payload._bytes;
      result.content = [{ type: "text", text: JSON.stringify(payload) }];
    } else if (payload.status === "awaiting_review") {
      usage.record({ tenant: tenant.id, event: "review_started", mode, policy });
    }
    return result;
  } catch (err) {
    usage.record({ tenant: tenant.id, event: "error", mode, policy });
    throw err;
  }
}

async function runMaskingInner(args, ctx) {
  const tenant = ctx.tenant;
  const policy = args.policy || DEFAULT_POLICY;
  const requireReview = args.require_human_review === true;
  const be = backendFor(tenant);

  const givenSources = ["upload_id", "document_base64", "file_url"].filter((k) => args[k]);
  if (givenSources.length > 1) {
    throw new Error(`Multiple document sources provided (${givenSources.join(", ")}). Provide exactly one: upload_id (from create_upload_link), document_base64, or file_url.`);
  }

  if (requireReview && !be.linkToken) {
    throw new Error("Web GUI review (require_human_review=true) is not enabled for this customer. Call propose_masking with require_human_review=false to generate the masked PDF directly.");
  }

  let fileBuffer;
  let resolvedFilename = args.filename || "";

  if (args.upload_id) {
    const slot = uploadSlots.get(args.upload_id);
    if (!slot || slot.tenantId !== tenant.id) {
      throw new Error(`Invalid or expired upload_id (upload slots last ${Math.round(EPHEMERAL_TTL_MS / 60000)} minutes). Call create_upload_link to get a new one.`);
    }
    if (!slot.uploaded || !slot.filePath || !fs.existsSync(slot.filePath)) {
      return jsonResult({
        status: "waiting_for_upload",
        upload_id: args.upload_id,
        upload_url: `${ctx.mcpBaseUrl}/upload/${args.upload_id}`,
        note: "No file has been uploaded to this upload_id yet. Ask the user to complete uploading at upload_url first."
      });
    }
    fileBuffer = fs.readFileSync(slot.filePath);
    resolvedFilename = resolvedFilename || slot.filename || "document.pdf";
    safeUnlink(slot.filePath);
    uploadSlots.delete(args.upload_id);
  } else if (args.file_url) {
    const fetched = await fetchExternalFileSafely(args.file_url);
    fileBuffer = fetched.buffer;
    resolvedFilename = resolvedFilename || fetched.inferredFilename;
  } else if (args.document_base64) {
    fileBuffer = Buffer.from(args.document_base64, "base64");
    if (fileBuffer.length > MAX_FILE_BYTES) throw new Error(`Document exceeds maximum size of ${MAX_FILE_SIZE_MB} MB.`);
    resolvedFilename = resolvedFilename || "document.pdf";
  } else {
    throw new Error(`No document source provided. In a chat with a person, call create_upload_link first and use the returned upload_id. Otherwise pass document_base64 (45 KB or less) or file_url. Autonomous agents can POST the file to ${ctx.tenantBaseUrl}/api/upload (header X-Filename) and use the returned upload_id.`);
  }

  // The daily limit counts each document once, when it is sent for masking.
  if (!checkDailyLimit(tenant)) {
    throw new Error(`Daily document limit reached for this customer (${tenant.dailyLimit} per day). Please try again tomorrow or contact your provider.`);
  }

  const bytes = fileBuffer.length;
  const form = new FormData();
  form.append("file", new Blob([fileBuffer]), resolvedFilename);
  form.append("filterOptions", JSON.stringify(getFilterOptions(policy)));
  if (requireReview) {
    form.append("claimable", "true");
    form.append("linkToken", be.linkToken);
  }

  log(`[Masking] ${tenant.id}: uploading ${bytes} B, policy=${policy}, review=${requireReview}`);
  const uploadRes = await fetchWithRetry(`${be.base}/api/doc/upload/form`, { method: "POST", headers: be.headers, body: form }, 2);
  fileBuffer = null;
  if (!uploadRes.ok) throw new Error(`Backend upload failed: HTTP ${uploadRes.status}`);
  const upload = await uploadRes.json();
  if (!upload.success || upload.success.length === 0) {
    throw new Error(`Document rejected: ${JSON.stringify(upload.failed || upload)}`);
  }
  const uploadedDoc = upload.success[0];
  const docId = uploadedDoc.id;
  const publicId = uploadedDoc.publicId;
  const claimId = uploadedDoc.claimId;

  if (requireReview) {
    if (!claimId) {
      await safeDeleteRemote(tenant, docId);
      throw new Error("Backend did not return a claimId for review.");
    }
    const meta = {
      tenantId: tenant.id,
      numericDocId: docId,
      publicId,
      filename: resolvedFilename,
      policy,
      createdAt: Date.now(),
      expiresAt: Date.now() + REVIEW_TTL_MS,
      counted: false
    };
    pendingReviews.set(String(docId), meta);
    if (publicId) pendingReviews.set(publicId, meta);
    return jsonResult({
      status: "awaiting_review",
      doc_id: String(docId),
      public_id: publicId,
      filename: resolvedFilename,
      policy,
      review_url: `${be.base}/api/doc/claim/${claimId}`,
      note: "Share review_url with the human. Tell them to validate/adjust masks in the review GUI and click 'Redact' when done, then reply in chat so you can call fetch_reviewed_document with doc_id to get download_url and delete the document from the server."
    });
  }

  let complete = false;
  let totalPages = 1;
  for (let i = 0; i < 355; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const progressRes = await fetchWithRetry(`${be.base}/api/doc/${docId}/ai-progress`, { headers: be.headers }, 3);
    if (!progressRes.ok) continue;
    const progress = await progressRes.json();
    totalPages = progress.totalPages || totalPages;
    if (progress.complete) { complete = true; break; }
  }

  if (!complete) {
    await safeDeleteRemote(tenant, docId);
    return jsonResult({ status: "error", error: "Timed out waiting for AI analysis to complete", doc_id: publicId }, true);
  }

  const redactRes = await fetchWithRetry(`${be.base}/api/doc/${docId}/redact`, { method: "POST", headers: be.headers }, 2);
  if (!redactRes.ok) {
    await safeDeleteRemote(tenant, docId);
    throw new Error(`Redaction step failed: HTTP ${redactRes.status}`);
  }
  const pdfRes = await fetchWithRetry(`${be.base}/api/doc/${docId}/resource?type=PROCESSED`, { headers: be.headers }, 3);
  if (!pdfRes.ok) {
    await safeDeleteRemote(tenant, docId);
    throw new Error(`Failed to fetch masked PDF: HTTP ${pdfRes.status}`);
  }
  const pdfBuffer = Buffer.from(await pdfRes.arrayBuffer());
  await safeDeleteRemote(tenant, docId);
  if (pdfBuffer.length === 0) throw new Error("Processed PDF was empty.");

  const { downloadUrl, outFilename } = registerDownloadFile(pdfBuffer, resolvedFilename, ctx.mcpBaseUrl);
  log(`[Masking] ${tenant.id}: done, ${totalPages} page(s)`);
  return jsonResult({
    status: "processed",
    doc_id: publicId,
    filename: outFilename,
    pages: totalPages,
    policy,
    download_url: downloadUrl,
    expires_in_minutes: Math.round(EPHEMERAL_TTL_MS / 60000),
    note: "Document masked and deleted from the processing server. Share download_url with the user, or save it to the user's working directory if your environment can reach this server.",
    _bytes: bytes
  });
}

function pageCount(docInfo) {
  const n = Number(docInfo?.totalPages ?? docInfo?.pageCount ?? docInfo?.pages ?? docInfo?.numPages);
  return Number.isFinite(n) && n > 0 ? n : null;
}

async function fetchPageCount(be, numericDocId, docInfo) {
  const fromDoc = pageCount(docInfo);
  if (fromDoc) return fromDoc;
  try {
    const res = await fetchWithRetry(`${be.base}/api/doc/${numericDocId}/ai-progress`, { headers: be.headers }, 1);
    if (!res.ok) return null;
    return pageCount(await res.json());
  } catch {
    return null;
  }
}

// A person who clicks "Redact" in the review GUI and downloads the PDF there
// never calls fetch_reviewed_document. Check open review sessions every 20 s
// and count each finished one once, so usage per customer is complete.
async function watchPendingReviews() {
  const seen = new Set();
  for (const meta of pendingReviews.values()) {
    if (seen.has(meta) || meta.counted) continue;
    seen.add(meta);
    const tenant = tenants.getById(meta.tenantId);
    if (!tenant) continue;
    try {
      const be = backendFor(tenant);
      const res = await fetchWithRetry(`${be.base}/api/doc/${meta.numericDocId}`, { headers: be.headers }, 1);
      if (meta.counted || !pendingReviews.has(String(meta.numericDocId))) continue;
      if (res.status === 404) { meta.counted = true; continue; }
      if (!res.ok) continue;
      const info = await res.json();
      if (info.status === "PROCESSED") {
        meta.counted = true;
        const pages = await fetchPageCount(be, meta.numericDocId, info);
        usage.record({ tenant: tenant.id, event: "masked", mode: "review", policy: meta.policy, pages: pages || 0 });
      }
    } catch (err) {
      log(`[ReviewWatch] ${meta.numericDocId}: ${err.message}`);
    }
  }
}
setInterval(() => { watchPendingReviews().catch(() => {}); }, 20_000).unref();

async function runFetchReviewed(args, ctx) {
  const tenant = ctx.tenant;
  const be = backendFor(tenant);
  const cached = pendingReviews.get(String(args.doc_id));
  if (cached && cached.tenantId !== tenant.id) {
    throw new Error("Unknown doc_id. Use the doc_id returned by propose_masking with require_human_review: true.");
  }
  const numericDocId = cached ? cached.numericDocId : args.doc_id;
  if (!/^\d+$/.test(String(numericDocId))) {
    throw new Error(`Unknown doc_id. Use the doc_id returned by propose_masking with require_human_review: true. Review sessions are deleted ${Math.round(REVIEW_TTL_MS / 60000)} minutes after they start; if it is older, run propose_masking again.`);
  }

  let docInfo = null;
  for (let i = 0; i < 5; i++) {
    const docRes = await fetchWithRetry(`${be.base}/api/doc/${numericDocId}`, { headers: be.headers }, 2);
    if (docRes.status === 404) {
      throw new Error("doc_id not found: this review session was already delivered or has expired and was deleted. Run propose_masking again if a new copy is needed.");
    }
    if (!docRes.ok) throw new Error(`Could not check document status: HTTP ${docRes.status}`);
    docInfo = await docRes.json();
    if (docInfo.status === "PROCESSED" || docInfo.redactReady === true) break;
    if (i < 4) await new Promise((r) => setTimeout(r, 1500));
  }

  if (!docInfo || (docInfo.status !== "PROCESSED" && docInfo.redactReady !== true)) {
    return jsonResult({
      status: "still_awaiting_review",
      doc_id: String(numericDocId),
      doc_status: docInfo?.status || "UNKNOWN",
      note: "The human has not clicked 'Redact' in the review GUI yet. Ask them to finish in the browser, click 'Redact', and then reply so you can try again."
    });
  }

  if (docInfo.status !== "PROCESSED") {
    const redactRes = await fetchWithRetry(`${be.base}/api/doc/${numericDocId}/redact`, { method: "POST", headers: be.headers }, 2);
    if (!redactRes.ok) throw new Error(`Failed to finalize redaction: HTTP ${redactRes.status}`);
  }

  const pdfRes = await fetchWithRetry(`${be.base}/api/doc/${numericDocId}/resource?type=PROCESSED`, { headers: be.headers }, 3);
  if (!pdfRes.ok) throw new Error(`Failed to download reviewed PDF: HTTP ${pdfRes.status}`);
  const pdfBuffer = Buffer.from(await pdfRes.arrayBuffer());
  const pages = await fetchPageCount(be, numericDocId, docInfo);

  await safeDeleteRemote(tenant, numericDocId);
  pendingReviews.delete(String(numericDocId));
  if (cached?.publicId) pendingReviews.delete(cached.publicId);
  if (pdfBuffer.length === 0) throw new Error("Reviewed PDF was empty.");

  // Count once: the review watcher may already have counted it.
  if (!cached || !cached.counted) {
    if (cached) cached.counted = true;
    usage.record({ tenant: tenant.id, event: "masked", mode: "review", policy: cached?.policy || null, pages: pages || 0 });
  }

  const { downloadUrl, outFilename } = registerDownloadFile(pdfBuffer, cached?.filename || "reviewed.pdf", ctx.mcpBaseUrl);
  return jsonResult({
    status: "processed",
    doc_id: cached?.publicId || String(numericDocId),
    pages: pages ?? undefined,
    filename: outFilename,
    download_url: downloadUrl,
    expires_in_minutes: Math.round(EPHEMERAL_TTL_MS / 60000),
    note: "Reviewed masked PDF ready at download_url and deleted from the processing server."
  });
}

// ============================================================================
// 5. INLINE UPLOAD WIDGET (MCP Apps) – user-facing, localized
// ============================================================================
const MCP_APP_MIME_TYPE = "text/html;profile=mcp-app";

// The widget carries all user interface languages, so the agent can choose the
// user's language per upload (create_upload_link `language`); UI_LANGUAGE is the default.
const UI_LANGUAGES = ["sv", "fi", "en"];
const DEFAULT_UI_LANGUAGE = UI_LANGUAGES.includes(UI_LANGUAGE) ? UI_LANGUAGE : "sv";

function widgetStrings(T) {
  // Plain strings only (functions are resolved here), safe to embed as JSON.
  return {
    htmlLang: T.htmlLang,
    badge: DATA_REGION ? `${DATA_REGION} · ${T.retention}` : T.retention,
    info: T.info,
    editChoices: T.editChoices,
    policyLabel: T.policyLabel,
    policyPrivacy: T.policyPrivacy,
    policySecrecy: T.policySecrecy,
    policyBoth: T.policyBoth,
    modeLabel: T.modeLabel,
    modeDirect: T.modeDirect,
    modeReview: T.modeReview,
    runBtn: T.runBtn,
    reviewHtml: `<strong>${escapeHtml(T.reviewReady)}</strong><br/>1. ${T.reviewStep1}<br/>2. ${escapeHtml(T.reviewStep2)}`,
    openReviewBtn: T.openReviewBtn,
    fetchReviewedBtn: T.fetchReviewedBtn,
    anotherBtn: T.anotherBtn,
    downloadBtn: T.downloadBtn,
    openBrowserBtn: T.openBrowserBtn,
    selected: T.selected,
    dropHtml: `<strong>${escapeHtml(T.dropTitle)}</strong><br/><span class="small">${escapeHtml(T.dropHint(MAX_FILE_SIZE_MB))}</span>`,
    doneTitle: T.doneTitle,
    pagesTemplate: T.pagesSuffix("{n}"),
    doneNote: T.doneNote,
    stillAwaiting: T.stillAwaiting,
    uploading: T.uploading,
    preparingReview: T.preparingReview,
    analysing: T.analysing,
    processingViaChat: T.processingViaChat,
    checkingReview: T.checkingReview,
    errorPrefix: T.errorPrefix,
    policyLabels: { Privacy: T.policyPrivacy, Secrecy: T.policySecrecy, "Privacy and Secrecy": T.policyBoth },
    modeLabels: { direct: T.modeDirect, review: T.modeReview }
  };
}

function buildWidgetHtml(ctx, hasHumanReview) {
  const T = getTexts(DEFAULT_UI_LANGUAGE);
  const allStrings = Object.fromEntries(UI_LANGUAGES.map((l) => [l, widgetStrings(getTexts(l))]));
  const policyOpt = (id, value, label) =>
    `<option id="${id}" value="${value}" ${DEFAULT_POLICY === value ? "selected" : ""}>${escapeHtml(label)}</option>`;
  const logoImg = LOGO ? `<img class="logo" src="${LOGO.dataUri}" alt="" />` : "";
  const badge = DATA_REGION ? `${escapeHtml(DATA_REGION)} · ${escapeHtml(T.retention)}` : escapeHtml(T.retention);
  return `<!DOCTYPE html>
<html lang="${T.htmlLang}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(BRAND_NAME)}</title>
  <style>
    :root { color-scheme: light dark; --bg:#fff; --card:#f8fafc; --border:#cbd5e1; --text:#0f172a; --muted:#475569; --accent:#2563eb; --accent-hover:#1d4ed8; --ok-bg:#ecfdf5; --ok-border:#10b981; --ok-text:#065f46; --err-bg:#fef2f2; --err-text:#b91c1c; }
    @media (prefers-color-scheme: dark) { :root { --bg:#0f172a; --card:#1e293b; --border:#334155; --text:#f8fafc; --muted:#94a3b8; --accent:#3b82f6; --accent-hover:#2563eb; --ok-bg:#064e3b; --ok-text:#ecfdf5; --err-bg:#450a0a; --err-text:#fecaca; } }
    body.dark { --bg:#0f172a; --card:#1e293b; --border:#334155; --text:#f8fafc; --muted:#94a3b8; --accent:#3b82f6; --accent-hover:#2563eb; --ok-bg:#064e3b; --ok-text:#ecfdf5; --err-bg:#450a0a; --err-text:#fecaca; }
    * { box-sizing: border-box; }
    body { margin:0; padding:12px; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; background:var(--bg); color:var(--text); font-size:14px; }
    .wrap { border:1px solid var(--border); background:var(--card); border-radius:12px; padding:16px; }
    .hdr { display:flex; justify-content:space-between; align-items:center; margin-bottom:12px; gap:8px; }
    .brand { display:flex; align-items:center; gap:8px; font-weight:700; font-size:15px; }
    .logo { height:24px; width:auto; }
    .badge { font-size:11px; font-weight:600; padding:3px 8px; border-radius:999px; background:rgba(37,99,235,.14); color:var(--accent); white-space:nowrap; }
    .drop { border:2px dashed var(--border); border-radius:10px; padding:20px 14px; text-align:center; cursor:pointer; margin-bottom:12px; }
    .drop:hover, .drop.drag { border-color:var(--accent); background:rgba(37,99,235,.06); }
    .row { display:flex; gap:10px; flex-wrap:wrap; margin-bottom:12px; }
    .col { flex:1; min-width:170px; }
    label { display:block; font-size:12px; font-weight:600; color:var(--muted); margin-bottom:4px; }
    select { width:100%; padding:8px 10px; border-radius:8px; border:1px solid var(--border); background:var(--bg); color:var(--text); font-size:13px; }
    .btns { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
    button { padding:9px 14px; border-radius:8px; border:none; font-weight:600; font-size:13px; cursor:pointer; background:var(--accent); color:#fff; }
    button:hover { background:var(--accent-hover); }
    button:disabled { opacity:.55; cursor:not-allowed; }
    button.sec { background:transparent; color:var(--text); border:1px solid var(--border); }
    button.ok { background:#059669; }
    button.ok:hover { background:#047857; }
    .status { margin-top:10px; padding:10px 12px; border-radius:8px; font-size:13px; display:none; }
    .status.info { display:block; border:1px solid var(--border); color:var(--muted); }
    .status.done { display:block; background:var(--ok-bg); border:1px solid var(--ok-border); color:var(--ok-text); }
    .status.err { display:block; background:var(--err-bg); color:var(--err-text); }
    .small { font-size:12px; color:var(--muted); margin-top:6px; }
    .summary { display:flex; align-items:center; gap:8px; font-size:13px; color:var(--muted); margin-bottom:4px; }
    .hdr-right { display:flex; align-items:center; gap:8px; }
    button.info { width:22px; height:22px; padding:0; border-radius:50%; background:transparent; color:var(--muted); border:1px solid var(--border); font:italic 700 12px Georgia,serif; line-height:20px; text-align:center; }
    button.info:hover { color:var(--accent); border-color:var(--accent); background:transparent; }
    button.edit { padding:2px 8px; background:transparent; color:var(--muted); border:1px solid var(--border); font-size:13px; }
    .hidden { display:none !important; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="hdr">
      <div class="brand">${logoImg}<span>${escapeHtml(BRAND_NAME)}</span></div>
      <div class="hdr-right">
        <div class="badge" id="badgeText">${badge}</div>
        <button id="infoBtn" class="info" title="${escapeHtml(T.info)}" aria-label="${escapeHtml(T.info)}">i</button>
      </div>
    </div>

    <div id="uploadView">
      <div class="drop" id="dropZone">
        <div id="fileLabel"></div>
        <input type="file" id="fileInput" class="hidden" />
      </div>
      <div class="summary hidden" id="choiceSummary">
        <span id="choiceText"></span>
        <button id="editChoicesBtn" class="edit" title="${escapeHtml(T.editChoices)}" aria-label="${escapeHtml(T.editChoices)}">&#9998;</button>
      </div>
      <div class="row" id="choicesRow">
        <div class="col">
          <label for="policySel" id="lblPolicy">${escapeHtml(T.policyLabel)}</label>
          <select id="policySel">
            ${policyOpt("optPrivacy", "Privacy", T.policyPrivacy)}
            ${policyOpt("optSecrecy", "Secrecy", T.policySecrecy)}
            ${policyOpt("optBoth", "Privacy and Secrecy", T.policyBoth)}
          </select>
        </div>
        ${hasHumanReview ? `
        <div class="col">
          <label for="modeSel" id="lblMode">${escapeHtml(T.modeLabel)}</label>
          <select id="modeSel">
            <option id="optDirect" value="direct">${escapeHtml(T.modeDirect)}</option>
            <option id="optReview" value="review">${escapeHtml(T.modeReview)}</option>
          </select>
        </div>` : ""}
      </div>
      <div class="btns" id="runRow"><button id="runBtn" disabled>${escapeHtml(T.runBtn)}</button></div>
    </div>

    <div id="reviewView" class="hidden">
      <div class="status info" id="reviewText" style="display:block; margin-top:0; margin-bottom:10px;">${allStrings[DEFAULT_UI_LANGUAGE].reviewHtml}</div>
      <div class="btns">
        <button id="openReviewBtn">${escapeHtml(T.openReviewBtn)}</button>
        <button id="fetchReviewedBtn" class="ok">${escapeHtml(T.fetchReviewedBtn)}</button>
        <button id="resetFromReviewBtn" class="sec">${escapeHtml(T.anotherBtn)}</button>
      </div>
    </div>

    <div id="doneView" class="hidden">
      <div class="status done" id="doneSummary" style="margin-top:0; margin-bottom:10px;"></div>
      <div class="btns">
        <button id="downloadBtn" class="ok">${escapeHtml(T.downloadBtn)}</button>
        <button id="openBrowserBtn" class="sec">${escapeHtml(T.openBrowserBtn)}</button>
        <button id="resetBtn" class="sec">${escapeHtml(T.anotherBtn)}</button>
      </div>
    </div>

    <div id="statusBox" class="status"></div>
  </div>

  <script>
    const TENANT_BASE = ${JSON.stringify(ctx.tenantBaseUrl)};
    const MCP_BASE = ${JSON.stringify(ctx.mcpBaseUrl)};
    const INFO_URL = ${JSON.stringify(INFO_URL)};
    const ALL = ${JSON.stringify(allStrings)};
    let S = ALL[${JSON.stringify(DEFAULT_UI_LANGUAGE)}];
    // [element id, text key, how]: switched when the agent asks for another language.
    const STATIC_TEXTS = [
      ["badgeText", "badge", "text"], ["infoBtn", "info", "title"], ["editChoicesBtn", "editChoices", "title"],
      ["lblPolicy", "policyLabel", "text"], ["optPrivacy", "policyPrivacy", "text"], ["optSecrecy", "policySecrecy", "text"],
      ["optBoth", "policyBoth", "text"], ["lblMode", "modeLabel", "text"], ["optDirect", "modeDirect", "text"],
      ["optReview", "modeReview", "text"], ["runBtn", "runBtn", "text"], ["reviewText", "reviewHtml", "html"],
      ["openReviewBtn", "openReviewBtn", "text"], ["fetchReviewedBtn", "fetchReviewedBtn", "text"],
      ["resetFromReviewBtn", "anotherBtn", "text"], ["downloadBtn", "downloadBtn", "text"],
      ["openBrowserBtn", "openBrowserBtn", "text"], ["resetBtn", "anotherBtn", "text"]
    ];
    function applyLanguage(code) {
      if (!ALL[code] || S === ALL[code]) return;
      S = ALL[code];
      document.documentElement.lang = S.htmlLang;
      for (const [id, key, how] of STATIC_TEXTS) {
        const el = document.getElementById(id);
        if (!el) continue;
        if (how === "html") el.innerHTML = S[key];
        else if (how === "title") { el.title = S[key]; el.setAttribute("aria-label", S[key]); }
        else el.textContent = S[key];
      }
      if (!selectedFile) fileLabel.innerHTML = S.dropHtml;
    }
    let currentUploadId = null, selectedFile = null, currentReviewUrl = null, currentDocId = null;
    let currentDownloadUrl = null, currentDownloadName = "masked.pdf";
    // True when the agent passed every choice the user already made in the chat:
    // the choices are hidden and masking starts as soon as a file is chosen.
    let autoStart = false;
    let rpcId = 1;
    const pendingRpc = new Map();
    const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");

    function notifySize() {
      window.parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height: Math.ceil(document.documentElement.scrollHeight) } }, "*");
    }
    new ResizeObserver(notifySize).observe(document.body);

    function sendRpc(method, params) {
      return new Promise((resolve, reject) => {
        const id = rpcId++;
        const timer = setTimeout(() => { if (pendingRpc.has(id)) { pendingRpc.delete(id); reject(new Error("Host RPC timeout for " + method)); } }, 300000);
        pendingRpc.set(id, { resolve, reject, timer });
        window.parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
      });
    }
    function openExternalUrl(url) {
      if (!url) return;
      sendRpc("ui/open-link", { url }).catch(() => window.open(url, "_blank", "noopener,noreferrer"));
    }
    function setStatus(kind, msg) {
      const box = document.getElementById("statusBox");
      box.className = kind ? "status " + kind : "status";
      box.textContent = kind ? msg : "";
      notifySize();
    }
    function showView(id) {
      for (const v of ["uploadView", "reviewView", "doneView"]) document.getElementById(v).classList.toggle("hidden", v !== id);
      notifySize();
    }
    function showState(p) {
      if (!p || typeof p !== "object") return;
      if (p.status === "ready_for_upload" && p.upload_id) {
        currentUploadId = p.upload_id;
        const pol = document.getElementById("policySel");
        const policyGiven = ["Privacy", "Secrecy", "Privacy and Secrecy"].includes(p.policy);
        if (pol && policyGiven) pol.value = p.policy;
        const mode = document.getElementById("modeSel");
        const modeGiven = !mode || typeof p.require_human_review === "boolean";
        if (mode && typeof p.require_human_review === "boolean") mode.value = p.require_human_review ? "review" : "direct";
        if (p.language) applyLanguage(p.language);
        setAutoStart(policyGiven && modeGiven);
        return;
      }
      if (p.status === "awaiting_review" && p.review_url) {
        currentReviewUrl = p.review_url; currentDocId = p.doc_id;
        showView("reviewView"); setStatus(null, ""); return;
      }
      if (p.status === "still_awaiting_review") { setStatus("err", S.stillAwaiting); return; }
      if (p.status === "processed" && p.download_url) {
        currentDownloadUrl = p.download_url;
        currentDownloadName = p.filename || "masked.pdf";
        const pages = p.pages ? S.pagesTemplate.replace("{n}", p.pages) : "";
        document.getElementById("doneSummary").innerHTML = "<strong>" + esc(S.doneTitle) + "</strong> " + esc(currentDownloadName) + esc(pages) + "<br/><span style='font-size:12px;'>" + esc(S.doneNote) + "</span>";
        showView("doneView"); setStatus(null, "");
      }
    }
    function extractPayload(res) {
      if (!res) return null;
      if (res.structuredContent) return res.structuredContent;
      for (const item of res.content || []) {
        if (item && item.type === "text" && item.text) { try { return JSON.parse(item.text); } catch {} }
      }
      return null;
    }
    window.addEventListener("message", (ev) => {
      const msg = ev.data;
      if (!msg || msg.jsonrpc !== "2.0") return;
      if (msg.id !== undefined && pendingRpc.has(msg.id)) {
        const e = pendingRpc.get(msg.id); clearTimeout(e.timer); pendingRpc.delete(msg.id);
        if (msg.error) e.reject(new Error(msg.error.message || "RPC error")); else e.resolve(msg.result);
        return;
      }
      if (msg.method === "ui/notifications/host-context-changed") {
        const theme = msg.params?.theme || msg.params?.context?.theme;
        document.body.classList.toggle("dark", theme === "dark");
      }
      if (msg.method === "ui/notifications/tool-result") {
        const p = extractPayload(msg.params); if (p) showState(p);
      }
    });
    sendRpc("ui/initialize", { protocolVersion: "2026-01-26", appInfo: { name: ${JSON.stringify(BRAND_SLUG)}, version: ${JSON.stringify(SERVER_VERSION)} }, appCapabilities: { availableDisplayModes: ["inline"] } })
      .then((r) => {
        if ((r?.hostContext?.theme || r?.context?.theme) === "dark") document.body.classList.add("dark");
        window.parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} }, "*");
        notifySize();
      }).catch(() => notifySize());

    const dropZone = document.getElementById("dropZone");
    const fileInput = document.getElementById("fileInput");
    const fileLabel = document.getElementById("fileLabel");
    const runBtn = document.getElementById("runBtn");
    fileLabel.innerHTML = S.dropHtml;

    function setAutoStart(on) {
      autoStart = on;
      const modeEl = document.getElementById("modeSel");
      if (on) {
        const parts = [S.policyLabels[document.getElementById("policySel").value]];
        if (modeEl) parts.push(S.modeLabels[modeEl.value]);
        document.getElementById("choiceText").textContent = parts.join(" · ");
      }
      document.getElementById("choiceSummary").classList.toggle("hidden", !on);
      document.getElementById("choicesRow").classList.toggle("hidden", on);
      document.getElementById("runRow").classList.toggle("hidden", on);
      notifySize();
    }
    document.getElementById("editChoicesBtn").addEventListener("click", () => setAutoStart(false));

    function pickFile(f) {
      if (!f) return;
      selectedFile = f;
      fileLabel.innerHTML = "<strong>" + esc(S.selected) + "</strong> " + esc(f.name) + " (" + (f.size / 1048576).toFixed(2) + " MB)";
      runBtn.disabled = false; setStatus(null, "");
      if (autoStart) runMasking();
    }
    dropZone.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", () => pickFile(fileInput.files[0]));
    dropZone.addEventListener("dragover", (e) => { e.preventDefault(); dropZone.classList.add("drag"); });
    dropZone.addEventListener("dragleave", () => dropZone.classList.remove("drag"));
    dropZone.addEventListener("drop", (e) => { e.preventDefault(); dropZone.classList.remove("drag"); if (e.dataTransfer.files.length) pickFile(e.dataTransfer.files[0]); });

    async function runMasking() {
      if (!selectedFile) return;
      runBtn.disabled = true;
      const policy = document.getElementById("policySel").value;
      const modeEl = document.getElementById("modeSel");
      const wantReview = modeEl ? modeEl.value === "review" : false;
      try {
        setStatus("info", S.uploading);
        // With an upload slot the plain base is enough; without one the keyed base names the customer.
        const target = currentUploadId ? MCP_BASE + "/api/upload/" + encodeURIComponent(currentUploadId) : TENANT_BASE + "/api/upload";
        const upRes = await fetch(target, { method: "POST", headers: { "Content-Type": "application/octet-stream", "X-Filename": encodeURIComponent(selectedFile.name) }, body: selectedFile });
        const upJson = await upRes.json();
        if (!upRes.ok) throw new Error(upJson.error || ("HTTP " + upRes.status));
        const uploadId = upJson.upload_id;
        currentUploadId = null;
        setStatus("info", wantReview ? S.preparingReview : S.analysing);
        let toolRes;
        try {
          toolRes = await sendRpc("tools/call", { name: "propose_masking", arguments: { upload_id: uploadId, filename: selectedFile.name, policy, require_human_review: wantReview } });
        } catch (rpcErr) {
          // The host does not let the widget call tools directly: hand over to the assistant.
          await sendRpc("ui/message", { role: "user", content: [{ type: "text", text: "I have uploaded " + selectedFile.name + " (upload_id: " + uploadId + "). Please run propose_masking with policy='" + policy + "' and require_human_review=" + wantReview + "." }] });
          setStatus("info", S.processingViaChat);
          return;
        }
        const p = extractPayload(toolRes);
        if (toolRes?.isError || p?.status === "error") throw new Error(p?.error || "Masking failed");
        if (p) showState(p);
      } catch (err) {
        setStatus("err", S.errorPrefix + err.message);
        runBtn.disabled = false;
        // Let the user retry or change the choices after an error.
        if (autoStart) setAutoStart(false);
      }
    }
    runBtn.addEventListener("click", runMasking);

    document.getElementById("infoBtn").addEventListener("click", () => openExternalUrl(INFO_URL));
    document.getElementById("openReviewBtn").addEventListener("click", () => openExternalUrl(currentReviewUrl));
    document.getElementById("fetchReviewedBtn").addEventListener("click", async () => {
      if (!currentDocId) return;
      const btn = document.getElementById("fetchReviewedBtn");
      btn.disabled = true; setStatus("info", S.checkingReview);
      try {
        const res = await sendRpc("tools/call", { name: "fetch_reviewed_document", arguments: { doc_id: currentDocId } });
        const p = extractPayload(res); if (p) showState(p);
      } catch (err) { setStatus("err", S.errorPrefix + err.message); }
      finally { btn.disabled = false; }
    });
    // Hosts block downloads inside the sandboxed iframe; ask the host to open the link instead.
    document.getElementById("downloadBtn").addEventListener("click", () => openExternalUrl(currentDownloadUrl));
    document.getElementById("openBrowserBtn").addEventListener("click", () => {
      if (currentDownloadUrl) openExternalUrl(currentDownloadUrl + (currentDownloadUrl.includes("?") ? "&" : "?") + "inline=1");
    });
    function resetToUpload() {
      selectedFile = null; currentUploadId = null; fileInput.value = "";
      fileLabel.innerHTML = S.dropHtml; runBtn.disabled = true;
      showView("uploadView"); setStatus(null, "");
    }
    document.getElementById("resetBtn").addEventListener("click", resetToUpload);
    document.getElementById("resetFromReviewBtn").addEventListener("click", resetToUpload);
  </script>
</body>
</html>`;
}

// The widget URI changes only when the widget template or branding changes,
// so MCP clients are not asked to re-approve the connector on every restart.
const WIDGET_HASH = crypto
  .createHash("sha256")
  .update(buildWidgetHtml.toString())
  .update(JSON.stringify([BRAND_NAME, UI_LANGUAGE, DATA_REGION, LOGO?.dataUri?.length || 0, DEFAULT_POLICY, MAX_FILE_SIZE_MB, INFO_URL]))
  .digest("hex")
  .slice(0, 12);
const MCP_APP_RESOURCE_URI = `ui://${BRAND_SLUG}/widget-${WIDGET_HASH}.html`;

// ============================================================================
// 6. MCP SERVER FACTORY (one instance per request / SSE session)
// ============================================================================
function createMcpServer(ctx) {
  const be = backendFor(ctx.tenant);
  const hasReview = Boolean(be.linkToken);
  const regionText = DATA_REGION ? ` in the ${DATA_REGION}` : "";

  const instructions = `
# ${BRAND_NAME} (partner server v${SERVER_VERSION})

${BRAND_NAME} masks personal data (GDPR) and confidential information (corporate trade secrets, procurement tenders, FOIA exemptions, and statutory secrecy such as Swedish OSL 2009:400) in PDF, Office and image files. Detection runs on non-generative encoder models on the provider's servers${regionText}, and documents are deleted after processing. Output is a flattened PDF with irreversible masks burned in.

## Typical use cases
Redacting, masking, anonymizing, or pseudonymizing documents at the user's request, for example before a document containing identifiable people or confidential information is shared, publicly released, or processed by another service.

## Policies
- Privacy: contextual detection of personal data under GDPR Art. 4(1), including Art. 9 special categories.
- Secrecy: trade secrets, procurement tenders, security, law enforcement and other confidentiality categories derived from Swedish OSL (2009:400).
- Privacy and Secrecy: both.${hasReview ? "\n- Human review (require_human_review: true -> review_url): the web review GUI lets the user add/remove masks before clicking Redact. Secrecy and FOIA decisions often need a human harm/prejudice assessment." : ""}

## Language of the upload box and upload page
- In a chat with a person, always pass language to create_upload_link. The upload box and the upload page are then shown in that language.
- Use the language the user writes to you in, not the language of the document: a user writing Swedish who masks an English document gets sv.
- sv = Swedish, fi = Finnish, en = English. For any other language, use en.
- If the user asks for one of these languages, use it. If the user changes language during the chat, pass the new language on the next create_upload_link call; an upload box already shown keeps its language.
- Without language, the provider's default (${DEFAULT_UI_LANGUAGE}) is used. Leave it out when no person is present (pipelines).
- Tool results and these instructions stay in English; answer the user in their own language as usual.

## How to use
- In a chat with a person: call create_upload_link with language (see above). create_upload_link shows an inline upload box in MCP Apps clients so the file goes directly to the masking server; returns upload_url as fallback). If the user attached a file in chat, it can be passed as document_base64 when it is 45 KB or smaller. If the user already said which policy they want${hasReview ? " and whether they want review" : ""}, pass it to create_upload_link: when every choice is given, the widget does not ask again and starts masking as soon as the user drops the file (the user can still change the choices); otherwise it shows the given choices preselected. When the inline upload widget is shown, the widget starts masking itself: do not ask for these choices in chat, and do not call propose_masking again for that upload. If the widget sends a message asking you to run propose_masking, use the policy and mode it states. When only upload_url is available (no widget), ask which policy unless already stated, ask the user to upload at upload_url, then call propose_masking with the upload_id.${hasReview ? " After review, call fetch_reviewed_document." : ""}
- Local agents & pipelines: upload out of band via POST ${ctx.tenantBaseUrl}/api/upload (header X-Filename), then call propose_masking (require_human_review: false when no person is present, default policy ${DEFAULT_POLICY}).
`.trim();

  const serverInfo = { name: BRAND_SLUG, title: BRAND_NAME, version: SERVER_VERSION };
  if (BRAND_WEBSITE_URL) serverInfo.websiteUrl = BRAND_WEBSITE_URL;
  if (SERVER_ICONS) serverInfo.icons = SERVER_ICONS;

  const server = new McpServer(serverInfo, {
    instructions,
    capabilities: { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [MCP_APP_MIME_TYPE] } } }
  });

  // CSP needs an origin; PUBLIC_BASE_URL may include a path (e.g. https://host/partner-test).
  const widgetMeta = { ui: { csp: { connectDomains: [new URL(ctx.originUrl).origin] } } };
  server.registerResource(
    `${BRAND_SLUG}-widget`,
    MCP_APP_RESOURCE_URI,
    { title: `${BRAND_NAME} upload widget`, description: "Inline file upload, policy selection, review launcher and download.", mimeType: MCP_APP_MIME_TYPE, _meta: widgetMeta },
    async (uri) => ({
      contents: [{ uri: uri?.href || MCP_APP_RESOURCE_URI, mimeType: MCP_APP_MIME_TYPE, text: buildWidgetHtml(ctx, hasReview), _meta: widgetMeta }]
    })
  );
  // Earlier widget addresses. The address changes with the widget and the branding (upgrade, new logo
  // or name), but ChatGPT can keep the address from when the connection was added and ask for it again;
  // it then shows "Couldn't open …". Every earlier address of this server answers with the current widget.
  server.registerResource(
    `${BRAND_SLUG}-widget-earlier`,
    new ResourceTemplate(`ui://${BRAND_SLUG}/widget-{version}.html`, { list: undefined }),
    { title: `${BRAND_NAME} upload widget (earlier address)`, description: "Same widget, for clients that kept an earlier address.", mimeType: MCP_APP_MIME_TYPE, _meta: widgetMeta },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: MCP_APP_MIME_TYPE, text: buildWidgetHtml(ctx, hasReview), _meta: widgetMeta }]
    })
  );

  const uiToolMeta = { ui: { resourceUri: MCP_APP_RESOURCE_URI }, "ui/resourceUri": MCP_APP_RESOURCE_URI };

  const createUploadSchema = {
    language: z.enum(["sv", "fi", "en"]).optional()
      .describe("Always pass in a chat with a person. The language the user writes to you in (not the document's language): sv = Swedish, fi = Finnish, en = English and any other language. Sets the language of the upload box and upload page. Omitted: the provider's default."),
    policy: z.enum(["Privacy", "Secrecy", "Privacy and Secrecy"]).optional()
      .describe("Only if the user already said in chat what to mask. When all choices are given, the widget skips them and masks as soon as the file is dropped. Omit otherwise.")
  };
  if (hasReview) {
    createUploadSchema.require_human_review = z.boolean().optional()
      .describe("Only if the user already said in chat whether they want to review the masks in the web GUI. When all choices are given, the widget skips them and masks as soon as the file is dropped. Omit otherwise.");
  }

  server.registerTool(
    "create_upload_link",
    {
      title: `${BRAND_NAME} – Upload document for masking`,
      description:
        `Start here when a person in a chat wants a document masked. ${BRAND_NAME} detects and masks personal data and confidential information in documents. ` +
        `This creates a ${Math.round(EPHEMERAL_TTL_MS / 60000)}-minute upload slot and shows an inline upload box in MCP Apps clients, so the file (up to ${MAX_FILE_SIZE_MB} MB) goes directly to the masking server and never passes through the chat. Returns upload_id and upload_url (fallback when no widget is shown). ` +
        "Always pass language: the language the user writes to you in (sv, fi, or en for any other language), not the document's language. If the user already stated their choices, pass them: with every choice given, the widget does not ask again and masks as soon as the file is dropped. When the widget is shown, the widget starts masking itself: do not call propose_masking for that upload unless the widget asks you to. When only upload_url is available, ask the user to upload there, then call propose_masking with the upload_id.",
      inputSchema: createUploadSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      _meta: uiToolMeta
    },
    async (args = {}) => {
      const uploadId = crypto.randomBytes(16).toString("hex");
      uploadSlots.set(uploadId, {
        tenantId: ctx.tenant.id,
        lang: args.language || null,
        createdAt: Date.now(),
        expiresAt: Date.now() + EPHEMERAL_TTL_MS,
        uploaded: false,
        filePath: null,
        filename: null,
        sizeBytes: 0
      });
      const payload = {
        status: "ready_for_upload",
        upload_id: uploadId,
        upload_url: `${ctx.mcpBaseUrl}/upload/${uploadId}`,
        expires_in_minutes: Math.round(EPHEMERAL_TTL_MS / 60000)
      };
      if (args.language) payload.language = args.language;
      if (args.policy) payload.policy = args.policy;
      if (hasReview && typeof args.require_human_review === "boolean") payload.require_human_review = args.require_human_review;
      return { ...jsonResult(payload), _meta: uiToolMeta };
    }
  );

  const maskSchema = {
    upload_id: z.string().optional().describe("Upload ID from create_upload_link or the upload API."),
    file_url: z.string().optional().describe("Direct HTTPS URL of the source document to mask."),
    document_base64: z.string().optional().describe("Base64-encoded document bytes (up to 45 KB)."),
    filename: z.string().optional().describe("Original filename including extension (e.g. 'report.pdf')."),
    policy: z.enum(["Privacy", "Secrecy", "Privacy and Secrecy"]).optional()
      .describe("'Privacy' (GDPR personal data, default), 'Secrecy' (trade secrets and statutory secrecy/OSL), or 'Privacy and Secrecy' (both).")
  };
  if (hasReview) {
    maskSchema.require_human_review = z.boolean().default(false)
      .describe("When true, prepares a web GUI review session (review_url) before the final PDF. When false (default), generates the masked PDF directly.");
  }

  server.registerTool(
    "propose_masking",
    {
      title: `${BRAND_NAME} – Mask document`,
      description:
        "Detects and masks personal data (GDPR, including Art. 9 special categories) and confidential information (trade secrets, procurement tenders, FOIA exemptions, and statutory secrecy such as Swedish OSL) in a PDF, Office or image document, using non-generative encoder classifiers. " +
        "Requires exactly one document source: upload_id from create_upload_link (in a chat, call create_upload_link first), document_base64 for files of 45 KB or less, or file_url. Calls without a document source fail. " +
        `Returns download_url for a flattened PDF with irreversible masks${hasReview ? ", or review_url and doc_id when require_human_review is true. With no person present, use require_human_review: false" : ""}.`,
      inputSchema: maskSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      _meta: uiToolMeta
    },
    async (args) => {
      try {
        return await runMasking(args, ctx);
      } catch (err) {
        log(`[propose_masking] ${ctx.tenant.id}: ${err.message}`);
        return jsonResult({ status: "error", error: err.message }, true);
      }
    }
  );

  if (hasReview) {
    server.registerTool(
      "fetch_reviewed_document",
      {
        title: `${BRAND_NAME} – Fetch reviewed document`,
        description:
          "Use only after review: requires a doc_id returned by propose_masking with require_human_review: true, and the user must have clicked Redact in the review GUI. Returns a temporary download_url for the finalized masked PDF and deletes the server's working copy (the user's original is not affected). Do not call it with a guessed doc_id or before the user confirms the review is done.",
        inputSchema: { doc_id: z.string().describe("doc_id of the reviewed document.") },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        _meta: uiToolMeta
      },
      async (args) => {
        try {
          return await runFetchReviewed(args, ctx);
        } catch (err) {
          log(`[fetch_reviewed_document] ${ctx.tenant.id}: ${err.message}`);
          return jsonResult({ status: "error", error: err.message }, true);
        }
      }
    );
  }

  return server;
}

// ============================================================================
// 7. HTTP SERVER
// ============================================================================
const app = express();
app.set("trust proxy", true);
app.disable("x-powered-by");

app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Accept, Authorization, mcp-session-id, MCP-Protocol-Version, Last-Event-ID, X-Filename");
  res.setHeader("Access-Control-Expose-Headers", "mcp-session-id, MCP-Protocol-Version");
  if (req.method === "OPTIONS") return res.status(204).end();
  next();
});

// Resolve the customer from the secret key in the path. Unknown or disabled
// keys get the same 404 as a wrong path, so the server reveals nothing.
function requireTenant(req, res, next) {
  const tenant = tenants.findByKey(req.params.key);
  if (!tenant) {
    log(`[Auth] Rejected unknown or disabled customer key on ${req.method} request`);
    return res.status(404).json({ error: "Not found" });
  }
  req.tenant = tenant;
  req.ctx = buildContext(req, tenant, req.params.key);
  next();
}

app.get(["/mcp/health", "/health"], (_req, res) => {
  res.json({ service: `${BRAND_NAME} MCP partner server`, status: "ok", version: SERVER_VERSION, customers: tenants.count().active });
});

function footerLinks(T) {
  const links = [];
  if (BRAND_TERMS_URL) links.push(`<a href="${escapeHtml(BRAND_TERMS_URL)}" target="_blank" rel="noopener">${escapeHtml(T.terms)}</a>`);
  if (BRAND_PRIVACY_URL) links.push(`<a href="${escapeHtml(BRAND_PRIVACY_URL)}" target="_blank" rel="noopener">${escapeHtml(T.privacy)}</a>`);
  return links.length ? `<div class="foot">${links.join(" · ")}</div>` : "";
}

app.get(["/mcp/upload/:uploadId", "/upload/:uploadId"], (req, res) => {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  const slot = uploadSlots.get(req.params.uploadId);
  // Language: chosen by the agent for this upload, else ?lang=, else UI_LANGUAGE.
  const queryLang = UI_LANGUAGES.includes(String(req.query.lang || "")) ? String(req.query.lang) : null;
  const T = getTexts((slot && slot.lang) || queryLang || DEFAULT_UI_LANGUAGE);
  const head = `<!DOCTYPE html><html lang="${T.htmlLang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(BRAND_NAME)} – ${escapeHtml(T.pageTitle)}</title>
<style>
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#f8fafc;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:16px}
.card{background:#fff;max-width:480px;width:100%;border-radius:16px;padding:32px;box-shadow:0 10px 30px rgba(15,23,42,.08);text-align:center}
.logo{max-height:48px;max-width:200px;margin-bottom:16px}
h1{font-size:20px;margin:0 0 8px}p{font-size:14px;color:#475569;line-height:1.5;margin:0 0 24px}
.drop{border:2px dashed #94a3b8;border-radius:12px;padding:36px 20px;cursor:pointer;background:#f8fafc}
.drop:hover,.drop.drag{border-color:#2563eb;background:#eff6ff}
.status{margin-top:20px;font-size:14px;font-weight:500}.ok{color:#15803d}.err{color:#b91c1c}
.badge{display:inline-block;background:#dbeafe;color:#1e40af;font-size:12px;font-weight:600;padding:4px 10px;border-radius:999px;margin-bottom:12px}
.foot{margin-top:24px;font-size:12px}.foot a{color:#475569}
</style></head><body><div class="card">${LOGO ? `<img class="logo" src="${LOGO.dataUri}" alt="${escapeHtml(BRAND_NAME)}">` : ""}`;

  if (!slot || Date.now() >= slot.expiresAt) {
    return res.status(404).send(`${head}<h1>${escapeHtml(T.pageExpiredTitle)}</h1><p>${escapeHtml(T.pageExpiredText)}</p>${footerLinks(T)}</div></body></html>`);
  }
  const mcpBaseUrl = `${getOriginUrl(req)}/mcp`;
  const badge = DATA_REGION ? `${escapeHtml(DATA_REGION)} · ${escapeHtml(T.retention)}` : escapeHtml(T.retention);
  const pageStrings = {
    uploading: T.pageUploading("{name}"),
    done: T.pageDone("{name}"),
    errorPrefix: T.errorPrefix
  };
  res.send(`${head}
  <div class="badge">${badge}</div>
  <h1>${escapeHtml(BRAND_NAME)} – ${escapeHtml(T.pageTitle)}</h1>
  <p>${escapeHtml(T.pageIntro(MAX_FILE_SIZE_MB))}</p>
  <div class="drop" id="drop" onclick="document.getElementById('file').click()">${T.pageDrop}<input type="file" id="file" style="display:none" /></div>
  <div class="status" id="status"></div>
  ${footerLinks(T)}
</div>
<script>
  const S = ${JSON.stringify(pageStrings)};
  const URL_ = ${JSON.stringify(`${mcpBaseUrl}/api/upload/${encodeURIComponent(req.params.uploadId)}`)};
  const drop = document.getElementById('drop'), input = document.getElementById('file'), status = document.getElementById('status');
  ['dragenter','dragover'].forEach(e => drop.addEventListener(e, ev => { ev.preventDefault(); drop.classList.add('drag'); }));
  ['dragleave','drop'].forEach(e => drop.addEventListener(e, ev => { ev.preventDefault(); drop.classList.remove('drag'); }));
  drop.addEventListener('drop', ev => { if (ev.dataTransfer.files[0]) upload(ev.dataTransfer.files[0]); });
  input.addEventListener('change', () => { if (input.files[0]) upload(input.files[0]); });
  async function upload(file) {
    status.className = 'status'; status.textContent = S.uploading.replace('{name}', file.name);
    try {
      const res = await fetch(URL_, { method: 'POST', headers: { 'X-Filename': encodeURIComponent(file.name), 'Content-Type': 'application/octet-stream' }, body: file });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'HTTP ' + res.status);
      status.className = 'status ok'; status.textContent = S.done.replace('{name}', file.name);
    } catch (err) { status.className = 'status err'; status.textContent = S.errorPrefix + err.message; }
  }
</script></body></html>`);
});

// Binary upload. With an upload slot (from create_upload_link) the slot names
// the customer; without one the keyed path is required.
function handleUpload(req, res) {
  if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
    return res.status(400).json({ error: "Empty file body. Send raw file bytes in the POST body with an X-Filename header." });
  }
  let uploadId = req.params.uploadId;
  let slot = uploadId ? uploadSlots.get(uploadId) : null;
  if (uploadId) {
    if (!slot || Date.now() >= slot.expiresAt) return res.status(404).json({ error: "Upload slot expired or invalid" });
    if (req.tenant && slot.tenantId !== req.tenant.id) return res.status(404).json({ error: "Upload slot expired or invalid" });
  } else {
    if (!req.tenant) return res.status(404).json({ error: "Not found" });
    uploadId = crypto.randomBytes(16).toString("hex");
    slot = { tenantId: req.tenant.id, createdAt: Date.now(), expiresAt: Date.now() + EPHEMERAL_TTL_MS, uploaded: false, filePath: null, filename: null, sizeBytes: 0 };
    uploadSlots.set(uploadId, slot);
  }
  let rawName = "document.pdf";
  try { if (req.headers["x-filename"]) rawName = decodeURIComponent(String(req.headers["x-filename"])); } catch {}
  const safeName = path.basename(rawName) || "document.pdf";
  const tempPath = path.join(EPHEMERAL_DIR, `up-${uploadId}`);
  safeUnlink(slot.filePath);
  fs.writeFileSync(tempPath, req.body);
  slot.uploaded = true;
  slot.filePath = tempPath;
  slot.filename = safeName;
  slot.sizeBytes = req.body.length;
  log(`[Upload] ${slot.tenantId}: stored ${req.body.length} B in upload slot`);
  res.json({ status: "uploaded", upload_id: uploadId, filename: safeName, size_bytes: req.body.length, expires_in_seconds: Math.round((slot.expiresAt - Date.now()) / 1000) });
}

const rawBody = express.raw({ type: "*/*", limit: `${MAX_FILE_SIZE_MB}mb` });
app.post(["/mcp/api/upload/:uploadId"], rawBody, handleUpload);
app.post(["/mcp/k/:key/api/upload", "/mcp/k/:key/api/upload/:uploadId"], requireTenant, rawBody, handleUpload);

app.get(["/mcp/download/:token"], (req, res) => {
  const slot = downloadSlots.get(req.params.token);
  if (!slot || Date.now() >= slot.expiresAt || !fs.existsSync(slot.filePath)) {
    downloadSlots.delete(req.params.token);
    return res.status(404).json({ error: "Download link expired or already deleted." });
  }
  const dispositionType = req.query.inline === "1" ? "inline" : "attachment";
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `${dispositionType}; filename="${slot.filename.replace(/[^\x20-\x7E]/g, "_").replace(/"/g, "")}"; filename*=UTF-8''${encodeURIComponent(slot.filename)}`);
  res.setHeader("Cache-Control", "no-store");
  const stream = fs.createReadStream(slot.filePath);
  stream.on("end", () => {
    slot.downloads += 1;
    slot.expiresAt = Math.min(slot.expiresAt, Date.now() + 5 * 60_000);
  });
  stream.pipe(res);
});

// Legacy SSE transport (older MCP clients)
const sseSessions = new Map();
app.get(["/mcp/k/:key/sse"], requireTenant, async (req, res) => {
  try {
    const messagesPath = new URL(`${req.ctx.mcpBaseUrl}/messages`).pathname;
    const transport = new SSEServerTransport(messagesPath, res);
    const mcpServer = createMcpServer(req.ctx);
    sseSessions.set(transport.sessionId, { transport, server: mcpServer, tenantId: req.tenant.id });
    res.on("close", () => sseSessions.delete(transport.sessionId));
    await mcpServer.connect(transport);
    log(`[SSE] ${req.tenant.id}: client connected`);
  } catch (err) {
    log(`[SSE] Error: ${err.message}`);
    if (!res.headersSent) res.status(500).end();
  }
});

app.post(["/mcp/messages"], express.json({ limit: `${JSON_BODY_LIMIT_MB}mb` }), async (req, res) => {
  const session = sseSessions.get(String(req.query.sessionId || ""));
  if (!session) return res.status(404).json({ error: "SSE session not found" });
  try {
    await session.transport.handlePostMessage(req, res, req.body);
  } catch (err) {
    log(`[SSE messages] Error: ${err.message}`);
    if (!res.headersSent) res.status(500).json({ error: "Internal error" });
  }
});

// Streamable HTTP transport – the customer's MCP address
app.all(["/mcp/k/:key", "/mcp/k/:key/"], requireTenant, express.json({ limit: `${JSON_BODY_LIMIT_MB}mb` }), async (req, res) => {
  try {
    const rpcMethod = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body.method || "response" : "-";
    log(`[MCP] ${req.tenant.id}: ${req.method} method=${rpcMethod}`);
    if (req.method === "GET" && String(req.headers.accept || "").includes("text/html") && !String(req.headers.accept || "").includes("text/event-stream")) {
      return res.json({ service: `${BRAND_NAME} MCP server`, version: SERVER_VERSION, status: "ok", customer: req.tenant.name || req.tenant.id });
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    const mcpServer = createMcpServer(req.ctx);
    res.on("close", () => {
      Promise.resolve(transport.close()).catch(() => {});
      Promise.resolve(mcpServer.close()).catch(() => {});
    });
    await mcpServer.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    log(`[MCP] Error: ${err.message}`);
    if (!res.headersSent) res.status(500).json({ error: "Internal MCP server error" });
  }
});

// The plain /mcp address is not a customer address.
app.all(["/mcp", "/mcp/"], (_req, res) => {
  res.status(404).json({ error: "Not found. Use the customer-specific MCP address you were given." });
});

app.use((_req, res) => res.status(404).json({ error: "Not found" }));

app.listen(PORT, LISTEN_HOST, () => {
  log(`${BRAND_NAME} MCP partner server v${SERVER_VERSION} listening on ${LISTEN_HOST}:${PORT} (customers: ${tenants.count().active} active)`);
});
