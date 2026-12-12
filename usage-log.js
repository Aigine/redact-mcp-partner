// Per-customer usage log for the Redact MCP partner server.
//
// One JSON line per event in <USAGE_DIR>/usage-YYYY-MM.jsonl. Metadata only:
// customer id, event, mode, policy, pages and size. No file names, document
// content, IP addresses or keys are written.

import fs from "fs";
import path from "path";

export function createUsageLog(dir, log = () => {}) {
  fs.mkdirSync(dir, { recursive: true });

  function record(event) {
    const ts = new Date().toISOString();
    const line = JSON.stringify({ ts, ...event }) + "\n";
    const file = path.join(dir, `usage-${ts.slice(0, 7)}.jsonl`);
    try {
      fs.appendFileSync(file, line, { mode: 0o600 });
    } catch (err) {
      log(`[Usage] Could not write ${file}: ${err.message}`);
    }
  }

  return { record };
}

// Summarise one month per customer (used by `tenants.js usage`).
export function summariseMonth(dir, month) {
  const file = path.join(dir, `usage-${month}.jsonl`);
  const perTenant = new Map();
  if (!fs.existsSync(file)) return perTenant;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    const t = e.tenant || "unknown";
    if (!perTenant.has(t)) {
      perTenant.set(t, { documents: 0, pages: 0, direct: 0, reviewed: 0, errors: 0 });
    }
    const s = perTenant.get(t);
    if (e.event === "masked") {
      s.documents += 1;
      s.pages += Number(e.pages) || 0;
      if (e.mode === "review") s.reviewed += 1;
      else s.direct += 1;
    } else if (e.event === "error") {
      s.errors += 1;
    }
  }
  return perTenant;
}
