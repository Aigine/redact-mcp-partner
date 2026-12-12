// End-to-end test of the Redact MCP partner server against a mock Redact backend.
// Runs everything locally (no real backend, no real customers):
//   node test/run-tests.mjs
// Prints PASS/FAIL per check and a summary; exit code 1 if anything failed.

import http from "http";
import fs from "fs";
import os from "os";
import path from "path";
import { spawn, execFileSync } from "child_process";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SERVER_PORT = 3299;
const BACKEND_PORT = 3298;
const BASE = `http://127.0.0.1:${SERVER_PORT}`;

let passed = 0;
let failed = 0;
function check(name, ok, detail = "") {
  if (ok) { passed++; console.log(`PASS  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}${detail ? `  -> ${detail}` : ""}`); }
}

// ---------------------------------------------------------------- mock backend
const backendCalls = []; // { method, url, auth }
let nextDocId = 100;
const docs = new Map();
const backend = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    backendCalls.push({ method: req.method, url: req.url, auth: req.headers.authorization || "" });
    const send = (code, body, type = "application/json") => {
      res.writeHead(code, { "Content-Type": type });
      res.end(type === "application/json" ? JSON.stringify(body) : body);
    };
    const body = Buffer.concat(chunks).toString("latin1");
    let m;
    if (req.method === "POST" && req.url === "/api/doc/upload/form") {
      const id = nextDocId++;
      const claimable = body.includes('name="claimable"');
      docs.set(id, { status: claimable ? "PROCESSED" : "ANALYSING" });
      return send(200, { success: [{ id, publicId: `pub-${id}`, claimId: claimable ? `claim-${id}` : undefined }] });
    }
    if ((m = req.url.match(/^\/api\/doc\/(\d+)\/ai-progress$/))) return send(200, { complete: true, readyPages: 2, totalPages: 2 });
    if ((m = req.url.match(/^\/api\/doc\/(\d+)\/redact$/)) && req.method === "POST") return send(200, { ok: true });
    if ((m = req.url.match(/^\/api\/doc\/(\d+)\/resource\?type=PROCESSED$/))) return send(200, "%PDF-1.4 masked test document", "application/pdf");
    if ((m = req.url.match(/^\/api\/doc\/(\d+)$/))) {
      const id = Number(m[1]);
      if (req.method === "DELETE") { docs.delete(id); return send(200, { deleted: true }); }
      const d = docs.get(id);
      return d ? send(200, { id, status: d.status }) : send(404, { error: "not found" });
    }
    send(404, { error: "mock: unknown route " + req.url });
  });
});

// ---------------------------------------------------------------- helpers
async function rpc(address, method, params = {}, id = 1) {
  const res = await fetch(address, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params })
  });
  const text = await res.text();
  if (res.status !== 200) return { status: res.status, raw: text };
  let json = null;
  if (text.trim().startsWith("{")) json = JSON.parse(text);
  else {
    for (const line of text.split("\n")) {
      if (line.startsWith("data:")) { try { json = JSON.parse(line.slice(5)); } catch {} }
    }
  }
  return { status: res.status, json, raw: text };
}

async function initialize(address) {
  return rpc(address, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "partner-test", version: "1" } });
}

async function callTool(address, name, args) {
  const r = await rpc(address, "tools/call", { name, arguments: args });
  const result = r.json?.result;
  let payload = result?.structuredContent;
  if (!payload) { try { payload = JSON.parse(result?.content?.[0]?.text || "{}"); } catch { payload = {}; } }
  return { r, result, payload };
}

function cli(env, ...args) {
  return execFileSync(process.execPath, [path.join(ROOT, "tenants.js"), ...args], { env: { ...process.env, ...env }, encoding: "utf8" });
}

function addressFromOutput(out) {
  const m = out.match(/MCP address: (\S+)/);
  return m ? m[1] : null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- version consistency
const pkgVersion = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
const readmeVersion = (fs.readFileSync(path.join(ROOT, "README.md"), "utf8").match(/Version (\d+\.\d+\.\d+)\./) || [])[1];
const changelogVersion = (fs.readFileSync(path.join(ROOT, "CHANGELOG.md"), "utf8").match(/^## \[(\d+\.\d+\.\d+)\]/m) || [])[1];
check("README.md states the package.json version", readmeVersion === pkgVersion, `${readmeVersion} vs ${pkgVersion}`);
check("Latest CHANGELOG.md release is the package.json version", changelogVersion === pkgVersion, `${changelogVersion} vs ${pkgVersion}`);

// ---------------------------------------------------------------- setup
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "redact-partner-test-"));
const envFile = path.join(tmp, "test.env");
fs.writeFileSync(envFile, [
  `PORT=${SERVER_PORT}`,
  `PUBLIC_BASE_URL=${BASE}`,
  `REDACT_BACKEND_URL=http://127.0.0.1:${BACKEND_PORT}`,
  "BRAND_NAME=Test Redact",
  `BRAND_LOGO_PATH=${path.join(tmp, "no-logo.png")}`,
  "BRAND_TERMS_URL=https://example.com/terms",
  "UI_LANGUAGE=sv",
  `TENANTS_FILE=${path.join(tmp, "tenants.json")}`,
  `USAGE_DIR=${path.join(tmp, "usage")}`
].join("\n"));
const env = { REDACT_PARTNER_ENV: envFile };

await new Promise((r) => backend.listen(BACKEND_PORT, "127.0.0.1", r));

const outA = cli(env, "add", "--name", "Kund Alfa AB", "--api-token", "TOKEN-ALFA", "--link-token", "LINK-ALFA");
const outB = cli(env, "add", "--name", "Kund Beta AB", "--api-token", "TOKEN-BETA");
let addrA = addressFromOutput(outA);
const addrB = addressFromOutput(outB);
check("CLI add prints a secret address per customer", Boolean(addrA && addrB && addrA !== addrB), outA);
const keyA = addrA?.split("/mcp/k/")[1];
check("Address key is 43 characters", keyA?.length === 43, keyA);
const registryRaw = fs.readFileSync(path.join(tmp, "tenants.json"), "utf8");
check("tenants.json stores only a hash of the key", !registryRaw.includes(keyA), "key found in tenants.json");
if (process.platform !== "win32") {
  const mode = fs.statSync(path.join(tmp, "tenants.json")).mode & 0o777;
  check("tenants.json is readable by owner only (0600)", mode === 0o600, mode.toString(8));
}

const logLines = [];
const server = spawn(process.execPath, [path.join(ROOT, "server.js")], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
server.stdout.on("data", (d) => logLines.push(d.toString()));
server.stderr.on("data", (d) => logLines.push(d.toString()));
for (let i = 0; i < 50; i++) {
  await sleep(200);
  try { if ((await fetch(`${BASE}/mcp/health`)).ok) break; } catch {}
}

try {
  // ---------------------------------------------------------------- access control
  const health = await (await fetch(`${BASE}/mcp/health`)).json();
  check("Health endpoint answers", health.status === "ok" && health.customers === 2, JSON.stringify(health));
  check("Health endpoint reports the package.json version", health.version === pkgVersion, JSON.stringify(health));

  check("Plain /mcp is refused", (await initialize(`${BASE}/mcp`)).status === 404);
  check("Unknown key is refused", (await initialize(`${BASE}/mcp/k/${"x".repeat(43)}`)).status === 404);

  const initA = await initialize(addrA);
  const info = initA.json?.result?.serverInfo;
  check("Customer address initializes", initA.status === 200 && info?.title === "Test Redact", initA.raw.slice(0, 300));
  const instr = initA.json?.result?.instructions || "";
  check("Agent instructions use the brand and never mention Aigine", instr.includes("Test Redact") && !/aigine/i.test(instr));
  check("Agent instructions point local agents to the customer's own upload API", instr.includes(`${addrA}/api/upload`));

  const toolsA = (await rpc(addrA, "tools/list")).json?.result?.tools?.map((t) => t.name) || [];
  const toolsB = (await rpc(addrB, "tools/list")).json?.result?.tools?.map((t) => t.name) || [];
  check("Customer with link token gets 3 tools", toolsA.length === 3 && toolsA.includes("fetch_reviewed_document"), toolsA.join(","));
  check("Customer without link token gets no review tool", toolsB.length === 2 && !toolsB.includes("fetch_reviewed_document"), toolsB.join(","));
  const allToolText = JSON.stringify((await rpc(addrA, "tools/list")).json);
  check("Tool descriptions never mention Aigine or the free tier", !/aigine|free tier|watermark/i.test(allToolText));

  // ---------------------------------------------------------------- widget & upload page
  const resources = (await rpc(addrA, "resources/list")).json?.result?.resources || [];
  const widgetUri = resources[0]?.uri;
  const widget = (await rpc(addrA, "resources/read", { uri: widgetUri })).json?.result?.contents?.[0]?.text || "";
  check("Widget is Swedish", widget.includes('lang="sv"') && widget.includes("Ladda upp och maskera"), widgetUri);
  check("Widget shows brand, never Aigine", widget.includes("Test Redact") && !/aigine/i.test(widget));

  const up = await callTool(addrA, "create_upload_link", {});
  check("create_upload_link returns an upload page", up.payload.status === "ready_for_upload" && Boolean(up.payload.upload_url), JSON.stringify(up.payload));
  check("Upload page link does not contain the customer key", !String(up.payload.upload_url).includes(keyA));
  const page = await (await fetch(up.payload.upload_url)).text();
  check("Upload page is Swedish with terms link", page.includes("Säker uppladdning") && page.includes("https://example.com/terms"));

  const upRes = await fetch(`${BASE}/mcp/api/upload/${up.payload.upload_id}`, { method: "POST", headers: { "X-Filename": encodeURIComponent("avtal.pdf"), "Content-Type": "application/octet-stream" }, body: Buffer.from("%PDF-1.4 original") });
  check("File uploads to the slot", upRes.ok, String(upRes.status));

  // ---------------------------------------------------------------- isolation between customers
  const stolen = await callTool(addrB, "propose_masking", { upload_id: up.payload.upload_id });
  check("Customer B cannot use customer A's upload", stolen.payload.status === "error", JSON.stringify(stolen.payload));

  // ---------------------------------------------------------------- direct masking (A)
  backendCalls.length = 0;
  const masked = await callTool(addrA, "propose_masking", { upload_id: up.payload.upload_id, policy: "Privacy" });
  check("Direct masking returns a download link", masked.payload.status === "processed" && masked.payload.pages === 2, JSON.stringify(masked.payload));
  check("Backend is called with customer A's own token", backendCalls.length > 0 && backendCalls.every((c) => c.auth === "Bearer TOKEN-ALFA"), JSON.stringify(backendCalls.map((c) => c.auth)));
  check("Document is deleted from the backend after delivery", backendCalls.some((c) => c.method === "DELETE"));
  check("Download link does not contain the customer key", !String(masked.payload.download_url).includes(keyA));
  const dl = await fetch(masked.payload.download_url);
  const dlBody = await dl.text();
  check("Masked PDF downloads", dl.ok && dlBody.startsWith("%PDF") && (dl.headers.get("content-disposition") || "").includes("avtal-masked.pdf"));

  // ---------------------------------------------------------------- agent upload API (B)
  const apiUp = await fetch(`${addrB}/api/upload`, { method: "POST", headers: { "X-Filename": "brev.pdf", "Content-Type": "application/octet-stream" }, body: Buffer.from("%PDF-1.4 b") });
  const apiUpJson = await apiUp.json();
  check("Agent upload API works on the customer address", apiUp.ok && Boolean(apiUpJson.upload_id));
  const noKeyUp = await fetch(`${BASE}/mcp/api/upload`, { method: "POST", body: Buffer.from("x") });
  check("Upload without customer address or slot is refused", noKeyUp.status === 404, String(noKeyUp.status));
  backendCalls.length = 0;
  const maskedB = await callTool(addrB, "propose_masking", { upload_id: apiUpJson.upload_id });
  check("Customer B masks with B's own token", maskedB.payload.status === "processed" && backendCalls.every((c) => c.auth === "Bearer TOKEN-BETA"), JSON.stringify(maskedB.payload));
  const reviewB = await callTool(addrB, "propose_masking", { document_base64: Buffer.from("%PDF x").toString("base64"), require_human_review: true });
  check("Customer B without link token cannot start a review", reviewB.payload.status === "processed" || reviewB.payload.status === "error");

  // ---------------------------------------------------------------- review flow (A)
  const rev = await callTool(addrA, "propose_masking", { document_base64: Buffer.from("%PDF-1.4 review").toString("base64"), filename: "beslut.pdf", require_human_review: true });
  check("Review returns a review link on the customer's backend", rev.payload.status === "awaiting_review" && String(rev.payload.review_url).includes(`127.0.0.1:${BACKEND_PORT}/api/doc/claim/`), JSON.stringify(rev.payload));
  const crossFetch = await callTool(addrB, "fetch_reviewed_document", { doc_id: rev.payload.doc_id });
  check("Customer B has no access to A's review", crossFetch.payload.status !== "processed");
  const fetched = await callTool(addrA, "fetch_reviewed_document", { doc_id: rev.payload.doc_id });
  check("Reviewed document is delivered", fetched.payload.status === "processed" && String(fetched.payload.filename) === "beslut-masked.pdf", JSON.stringify(fetched.payload));

  // ---------------------------------------------------------------- usage
  await sleep(300);
  const usageOut = cli(env, "usage");
  console.log(usageOut);
  const rowA = usageOut.split("\n").find((l) => l.includes("kund-alfa-ab"));
  const rowB = usageOut.split("\n").find((l) => l.includes("kund-beta-ab"));
  check("Usage report counts customer A (1 direct + 1 reviewed, 4 pages)", Boolean(rowA && /│\s*2\s*│\s*4\s*│\s*1\s*│\s*1\s*│/.test(rowA)), rowA);
  check("Usage report counts customer B separately", Boolean(rowB && /│\s*[12]\s*│/.test(rowB)), rowB);
  const usageRaw = fs.readdirSync(path.join(tmp, "usage")).map((f) => fs.readFileSync(path.join(tmp, "usage", f), "utf8")).join("");
  check("Usage log holds no file names", !usageRaw.includes("avtal") && !usageRaw.includes("beslut"));

  // ---------------------------------------------------------------- daily limit, disable, rotate
  cli(env, "set", "kund-alfa-ab", "--daily-limit", "2");
  await sleep(2600);
  const overLimit = await callTool(addrA, "propose_masking", { document_base64: Buffer.from("%PDF z").toString("base64") });
  check("Daily limit stops customer A at 2 documents", overLimit.payload.status === "error" && /limit/i.test(overLimit.payload.error || ""), JSON.stringify(overLimit.payload));
  cli(env, "set", "kund-alfa-ab", "--daily-limit", "0");

  cli(env, "disable", "kund-beta-ab");
  await sleep(2600);
  check("Disabled customer is refused without restart", (await initialize(addrB)).status === 404);
  cli(env, "enable", "kund-beta-ab");
  await sleep(2600);
  check("Re-enabled customer works again", (await initialize(addrB)).status === 200);

  const oldA = addrA;
  addrA = addressFromOutput(cli(env, "rotate", "kund-alfa-ab"));
  await sleep(2600);
  check("Old address stops working after rotate", (await initialize(oldA)).status === 404);
  check("New address works after rotate", (await initialize(addrA)).status === 200);

  // ---------------------------------------------------------------- logs
  const logText = logLines.join("");
  const keys = [oldA, addrA, addrB].map((a) => a.split("/mcp/k/")[1]);
  check("Server log never contains a customer key", keys.every((k) => !logText.includes(k)));
  check("Server log never contains backend tokens", !/TOKEN-ALFA|TOKEN-BETA|LINK-ALFA/.test(logText));
  check("Server log never contains file names", !logText.includes("avtal") && !logText.includes("beslut"));
} catch (err) {
  check("Test run finished without crashing", false, err.stack);
} finally {
  server.kill();
  backend.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log("");
console.log(`${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log("--- server log ---");
  console.log(logLines.join(""));
}
process.exit(failed > 0 ? 1 : 0);
