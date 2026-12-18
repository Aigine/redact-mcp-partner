// End-to-end test of the Redact MCP partner server against a mock Redact backend.
// Runs everything locally (no real backend, no real customers):
//   node test/run-tests.mjs
// Prints PASS/FAIL per check and a summary; exit code 1 if anything failed.

import http from "http";
import fs from "fs";
import os from "os";
import path from "path";
import { spawn, execFileSync } from "child_process";
import vm from "vm";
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

// ---------------------------------------------------------------- user interface languages
const { TEXTS } = await import(path.join(ROOT, "i18n.js"));
const svKeys = Object.keys(TEXTS.sv).sort().join(",");
for (const lang of Object.keys(TEXTS)) {
  check(`User interface language "${lang}" has every text`, Object.keys(TEXTS[lang]).sort().join(",") === svKeys);
}

// ---------------------------------------------------------------- version consistency
const pkgVersion = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
const readmeVersion = (fs.readFileSync(path.join(ROOT, "README.md"), "utf8").match(/Version (\d+\.\d+\.\d+)\./) || [])[1];
const changelogVersion = (fs.readFileSync(path.join(ROOT, "CHANGELOG.md"), "utf8").match(/^## \[(\d+\.\d+\.\d+)\]/m) || [])[1];
check("README.md states the package.json version", readmeVersion === pkgVersion, `${readmeVersion} vs ${pkgVersion}`);
check("Latest CHANGELOG.md release is the package.json version", changelogVersion === pkgVersion, `${changelogVersion} vs ${pkgVersion}`);
for (const f of ["installation-guide.md", "customer-it-guide.md"]) {
  const stated = (fs.readFileSync(path.join(ROOT, "docs", f), "utf8").match(/\*\*version (\d+\.\d+\.\d+)\*\*/) || [])[1];
  check(`docs/${f} states the package.json version`, stated === pkgVersion, `${stated} vs ${pkgVersion}`);
}


// ---------------------------------------------------------------- widget simulation
// Runs the widget's script against a minimal fake DOM and host, to check what the
// user sees and which calls the widget makes. Returns a small control object.
function simulateWidget(html) {
  const script = html.slice(html.indexOf("<script>") + 8, html.indexOf("</script>"));
  const elements = new Map();
  for (const m of html.matchAll(/<(\w+)([^>]*?)\sid="([^"]+)"([^>]*)>/g)) {
    const attrs = m[2] + m[4];
    const cls = (attrs.match(/class="([^"]*)"/) || [])[1] || "";
    elements.set(m[3], makeEl(m[3], cls.split(/\s+/).filter(Boolean)));
  }
  function makeEl(id, classes = []) {
    const listeners = {};
    const set = new Set(classes);
    return {
      id, innerHTML: "", textContent: "", value: "", disabled: false, files: [],
      classList: {
        add: (c) => set.add(c), remove: (c) => set.delete(c), contains: (c) => set.has(c),
        toggle: (c, on) => { const v = on === undefined ? !set.has(c) : on; if (v) set.add(c); else set.delete(c); return v; }
      },
      set className(v) { set.clear(); String(v).split(/\s+/).filter(Boolean).forEach((c) => set.add(c)); },
      get className() { return [...set].join(" "); },
      addEventListener: (t, f) => { (listeners[t] ||= []).push(f); },
      setAttribute(k, v) { this[k] = v; },
      fire: (t, ev = {}) => (listeners[t] || []).forEach((f) => f({ preventDefault() {}, ...ev })),
      click() { this.fire("click"); }
    };
  }
  const sel = elements.get("policySel");
  if (sel) sel.value = (html.match(/<option value="([^"]+)" selected>/) || [])[1] || "Privacy";
  const modeSel = elements.get("modeSel");
  if (modeSel) modeSel.value = "direct";
  const messageListeners = [];
  const posted = [];
  const fetches = [];
  let toolResult = { structuredContent: { status: "processed", download_url: "https://x/dl", filename: "a-masked.pdf", pages: 1 } };
  const deliver = (data) => setTimeout(() => messageListeners.forEach((f) => f({ data })), 0);
  const window = {
    parent: {
      postMessage(msg) {
        posted.push(msg);
        if (msg.id !== undefined) {
          const result = msg.method === "tools/call" ? toolResult : {};
          deliver({ jsonrpc: "2.0", id: msg.id, result });
        }
      }
    },
    addEventListener: (t, f) => { if (t === "message") messageListeners.push(f); },
    open() {}
  };
  const context = {
    window, document: { getElementById: (id) => elements.get(id) || null, documentElement: { scrollHeight: 300 }, body: makeEl("body") },
    fetch: async (url, opts) => { fetches.push({ url, opts }); return { ok: true, status: 200, json: async () => ({ upload_id: "slot-2" }) }; },
    ResizeObserver: class { observe() {} },
    setTimeout, clearTimeout, console, encodeURIComponent, Promise, JSON, String, Map, Number, Math
  };
  vm.runInNewContext(script, context);
  return {
    el: (id) => elements.get(id),
    hidden: (id) => elements.get(id)?.classList.contains("hidden"),
    toolCalls: () => posted.filter((m) => m.method === "tools/call"),
    openedLinks: () => posted.filter((m) => m.method === "ui/open-link").map((m) => m.params?.url),
    fetches,
    toolResult: (r) => { toolResult = r; },
    async send(params) { deliver({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params }); await sleep(30); },
    async pick(file) { const input = elements.get("fileInput"); input.files = [file]; input.fire("change"); await sleep(60); }
  };
}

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
let serverUp = false;
for (let i = 0; i < 150 && !serverUp; i++) {
  await sleep(200);
  try { serverUp = (await fetch(`${BASE}/mcp/health`)).ok; } catch {}
}
check("Server starts within 30 seconds", serverUp, "no answer on /mcp/health; see the server log below");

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
  check("Agent instructions explain the language choice (user's language, not the document's; en for others)",
    instr.includes("## Language of the upload box and upload page") && instr.includes("not the language of the document") && instr.includes("For any other language, use en"));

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
  // Since 1.4.0: an earlier widget address (kept by ChatGPT after an upgrade or branding change) still answers.
  const earlierUri = widgetUri.replace(/widget-[^/]+\.html$/, "widget-000000000000.html");
  const earlier = (await rpc(addrA, "resources/read", { uri: earlierUri })).json?.result?.contents?.[0] || {};
  check("An earlier widget address answers with the current widget",
    earlierUri !== widgetUri && earlier.mimeType === "text/html;profile=mcp-app" && earlier.text === widget, earlierUri);
  const foreign = (await rpc(addrA, "resources/read", { uri: "ui://someone-else/widget-000000000000.html" })).json;
  check("A widget address of another server is not answered", Boolean(foreign?.error) && !foreign?.result, JSON.stringify(foreign).slice(0, 200));
  // The (i) button falls back to Aigine's page when no BRAND_WEBSITE_URL is set (by design); nothing else may name Aigine.
  const widgetWithoutInfoFallback = widget.split(JSON.stringify("https://aigine.se/en/home/")).join("");
  check("Widget shows brand, never Aigine (except the (i) fallback address)",
    widget.includes("Test Redact") && !/aigine/i.test(widgetWithoutInfoFallback),
    (widgetWithoutInfoFallback.match(/.{0,60}aigine.{0,60}/i) || [""])[0]);


  // ---------------------------------------------------------------- language chosen by the agent (since 1.3.0)
  {
    const w = simulateWidget(widget);
    check("Widget starts in UI_LANGUAGE (Swedish)", w.el("runBtn").textContent === "" || widget.includes(">Ladda upp och maskera<"));
    await w.send({ structuredContent: { status: "ready_for_upload", upload_id: "slot-1", language: "fi", policy: "Secrecy", require_human_review: false } });
    check("Widget switches to the language the agent gives (Finnish)", w.el("runBtn").textContent === "Lähetä ja peitä" && /Salassa pidettävät tiedot/.test(w.el("choiceText").textContent), `${w.el("runBtn").textContent} | ${w.el("choiceText").textContent}`);
    check("Finnish also reaches the review texts and the drop zone", /Valmis tarkistettavaksi/.test(w.el("reviewText").innerHTML) && /Pudota tiedosto tähän/.test(w.el("fileLabel").innerHTML));
  }
  {
    const w = simulateWidget(widget);
    await w.send({ structuredContent: { status: "ready_for_upload", upload_id: "slot-1", language: "en" } });
    check("Widget switches to English", w.el("runBtn").textContent === "Upload and mask" && w.el("lblPolicy").textContent === "Mask");
  }

  // ---------------------------------------------------------------- (i) button (since 1.2.0)
  {
    const w = simulateWidget(widget);
    w.el("infoBtn").click();
    await sleep(30);
    check("(i) opens Aigine's page when no BRAND_WEBSITE_URL is set", w.openedLinks().includes("https://aigine.se/en/home/"), JSON.stringify(w.openedLinks()));
  }

  // ---------------------------------------------------------------- choices given by the agent (since 1.1.0)
  const file = { name: "a.pdf", size: 1000 };
  {
    const w = simulateWidget(widget);
    await w.send({ structuredContent: { status: "ready_for_upload", upload_id: "slot-1", policy: "Secrecy", require_human_review: false } });
    check("Widget hides the choices when the agent gave all of them", w.hidden("choicesRow") && w.hidden("runRow") && !w.hidden("choiceSummary"));
    check("Widget shows the given choices as a short summary", /Sekretess/.test(w.el("choiceText").textContent) && /Maskera direkt/.test(w.el("choiceText").textContent), w.el("choiceText").textContent);
    await w.pick(file);
    const call = w.toolCalls()[0]?.params?.arguments;
    check("Widget masks as soon as the file is chosen, with the given choices", w.fetches[0]?.url.endsWith("/api/upload/slot-1") && call?.policy === "Secrecy" && call?.require_human_review === false, JSON.stringify({ url: w.fetches[0]?.url, call }));
    check("Widget then shows the result", !w.hidden("doneView") && w.hidden("uploadView"));
  }
  {
    const w = simulateWidget(widget);
    await w.send({ structuredContent: { status: "ready_for_upload", upload_id: "slot-1", policy: "Secrecy" } });
    check("Widget asks when the agent gave only some choices", !w.hidden("choicesRow") && w.hidden("choiceSummary") && w.el("policySel").value === "Secrecy");
    await w.pick(file);
    check("Widget waits for the user when a choice is missing", w.fetches.length === 0 && w.toolCalls().length === 0);
  }
  {
    const w = simulateWidget(widget);
    await w.send({ structuredContent: { status: "ready_for_upload", upload_id: "slot-1", policy: "Privacy", require_human_review: true } });
    w.el("editChoicesBtn").click();
    check("User can open the choices again", !w.hidden("choicesRow") && w.hidden("choiceSummary"));
    await w.pick(file);
    check("After opening the choices, the widget waits for the user", w.toolCalls().length === 0);
  }
  {
    const resourcesB = (await rpc(addrB, "resources/list")).json?.result?.resources || [];
    const widgetB = (await rpc(addrB, "resources/read", { uri: resourcesB[0]?.uri })).json?.result?.contents?.[0]?.text || "";
    const w = simulateWidget(widgetB);
    await w.send({ structuredContent: { status: "ready_for_upload", upload_id: "slot-1", policy: "Privacy" } });
    check("Without web review, the policy alone is enough to start directly", w.hidden("choicesRow") && !w.hidden("choiceSummary"));
  }
  {
    const w = simulateWidget(widget);
    w.toolResult({ isError: true, structuredContent: { status: "error", error: "Backend down" } });
    await w.send({ structuredContent: { status: "ready_for_upload", upload_id: "slot-1", policy: "Privacy", require_human_review: false } });
    await w.pick(file);
    check("After an error the choices and the button come back", !w.hidden("choicesRow") && !w.hidden("runRow") && /Backend down/.test(w.el("statusBox").textContent), w.el("statusBox").textContent);
  }

  const upFi = await callTool(addrA, "create_upload_link", { language: "fi" });
  check("create_upload_link passes the chosen language on", upFi.payload.language === "fi", JSON.stringify(upFi.payload));
  const pageFi = await (await fetch(upFi.payload.upload_url)).text();
  check("Upload page follows the agent's language (Finnish)", pageFi.includes('lang="fi"') && pageFi.includes("Turvallinen lähetys"));
  const pageEn = await (await fetch(`${upFi.payload.upload_url.replace(/\/upload\/.*/, "/upload/")}${"0".repeat(32)}?lang=en`)).text();
  check("Expired upload page follows ?lang= (English)", pageEn.includes("Upload link expired"));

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
