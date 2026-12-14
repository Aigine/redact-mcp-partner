#!/usr/bin/env node
// Sets a new version everywhere it is stated (see docs/releasing.md):
//   node scripts/bump-version.mjs 1.1.0
// - package.json "version"
// - README.md "Version x.y.z." line
// - CHANGELOG.md: "## [Unreleased]" becomes "## [x.y.z] - <today>", with a new empty Unreleased section
// - docs/*.md: the "**version x.y.z**" statement in the guides

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const next = process.argv[2];

if (!/^\d+\.\d+\.\d+$/.test(next || "")) {
  console.error("Usage: node scripts/bump-version.mjs <major.minor.patch>");
  process.exit(1);
}

const pkgPath = path.join(ROOT, "package.json");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
const current = pkg.version;
const cmp = (a, b) => {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
};
if (cmp(next, current) <= 0) {
  console.error(`New version ${next} must be higher than the current ${current}.`);
  process.exit(1);
}

const changelogPath = path.join(ROOT, "CHANGELOG.md");
let changelog = fs.readFileSync(changelogPath, "utf8");
const unreleased = changelog.match(/## \[Unreleased\]\n([\s\S]*?)(?=\n## \[)/);
if (!unreleased || !unreleased[1].trim()) {
  console.error("CHANGELOG.md has no entries under ## [Unreleased]. Describe the changes there first.");
  process.exit(1);
}

const today = new Date().toISOString().slice(0, 10);
changelog = changelog.replace("## [Unreleased]\n", `## [Unreleased]\n\n## [${next}] - ${today}\n`);
changelog = changelog.replace(/\n\[Unreleased\]: [^\n]*\n/, `\n[Unreleased]: #unreleased\n[${next}]: #${next.replace(/\./g, "")}---${today}\n`);
fs.writeFileSync(changelogPath, changelog);

pkg.version = next;
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");

const readmePath = path.join(ROOT, "README.md");
const readme = fs.readFileSync(readmePath, "utf8");
const updatedReadme = readme.replace(/Version \d+\.\d+\.\d+\./, `Version ${next}.`);
if (updatedReadme === readme) {
  console.error("README.md has no 'Version x.y.z.' line; package.json and CHANGELOG.md were updated.");
  process.exit(1);
}
fs.writeFileSync(readmePath, updatedReadme);

const docsDir = path.join(ROOT, "docs");
let guides = 0;
for (const f of fs.readdirSync(docsDir).filter((n) => n.endsWith(".md"))) {
  const p = path.join(docsDir, f);
  const text = fs.readFileSync(p, "utf8");
  const updated = text.replace(/\*\*version \d+\.\d+\.\d+\*\*/g, `**version ${next}**`);
  if (updated !== text) { fs.writeFileSync(p, updated); guides++; }
}

console.log(`Version ${current} -> ${next}: package.json, README.md, CHANGELOG.md and ${guides} guide(s) in docs/ updated.`);
console.log("Next: bash test-local.sh, then commit and tag (docs/releasing.md).");
