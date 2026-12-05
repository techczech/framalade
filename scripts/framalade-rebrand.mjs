import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const repo = "https://github.com/techczech/framalade";
const raw = "https://raw.githubusercontent.com/techczech/framalade/main";
const cloud = "https://cloud.framalade.invalid";
const site = "https://www.framejam.ai";
const urls = [
  [site + "/api/feedback", "https://feedback.framalade.invalid"],
  [site + "/api/waitlist", "https://updates.framalade.invalid"],
  [site + "/catalog/v1", "https://catalog.framalade.invalid"],
  [site + "/presets", raw + "/presets"],
  [site + "/playbooks", raw + "/playbooks"],
  [site + "/docs", repo + "#readme"],
  [site + "/v", cloud + "/v"],
  [site, repo],
  ["https://app.framejam.ai", cloud],
  ["www.framejam.ai/v/", "cloud.framalade.invalid/v/"],
  ["app.framejam.ai", "cloud.framalade.invalid"],
  ["framejam.ai/catalog/v1", "catalog.framalade.invalid"],
  ["framejam.ai/presets/", raw + "/presets/"],
  ["framejam.ai", "the catalog"],
  ["github.com/moritzkremb/framejam-site", "github.com/techczech/framalade"],
  ["moritzkremb/framejam-site", "techczech/framalade"],
  ["moritzkremb/framejam", "techczech/framalade"],
];

// Preserve the published attribution and the explicitly named upstream service when reapplying the layer.
const attribution = /(upstream: \{ name: "FrameJam", author: "Moritz Kremb", url: "https:\/\/github\.com\/moritzkremb\/framejam" \}|FrameJam by Moritz Kremb|FrameJam Cloud is the original author's hosted service)/g;

function rebrand(source) {
  return source.split(attribution).map((part, index) => {
    if (index % 2) return part;
    // Commands that cd into the original author's own checkout: drop the cd, it isn't ours to rename.
    part = part.replace(/cd "[^"\n]*Coding Projects\/framejam" && /g, "");
    for (const [from, to] of urls) part = part.replaceAll(from, to);
    return part.replaceAll("FRAMEJAM_", "FRAMALADE_").replaceAll(/FrameJam|Framejam|framejam/g, (name) =>
      name === "framejam" ? "framalade" : "Framalade",
    );
  }).join("");
}

const gitFiles = (...args) =>
  execFileSync("git", ["ls-files", "-z", ...args], { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 })
    .split("\0").filter(Boolean);

function readText(file) {
  if (!existsSync(file) || !lstatSync(file).isFile()) return undefined;
  const data = readFileSync(file);
  if (data.includes(0)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
  } catch {
    return undefined;
  }
}

const scope = /^(?:(?:src|tests|scripts|skills|plugin|\.claude-plugin|\.cursor|\.agents|docs)\/|(?:index\.html|package\.json|AGENTS\.md|CLAUDE\.md|vite[^/]*\.config\.ts|tsup\.config\.ts)$)/;
const files = [...new Set(gitFiles("--cached"))].filter(
  (file) => scope.test(file) && file !== "scripts/framalade-rebrand.mjs",
);
let changed = 0;
let renamed = 0;

for (const file of files) {
  const destination = file.replaceAll("framejam", "framalade");
  const from = path.join(root, file);
  const to = path.join(root, destination);
  if (from !== to && existsSync(from)) {
    if (existsSync(to)) throw new Error(`Cannot rename ${file}: ${destination} already exists`);
    mkdirSync(path.dirname(to), { recursive: true });
    renameSync(from, to);
    renamed++;
  }
  const source = readText(to);
  if (source === undefined) continue;
  const updated = rebrand(source);
  if (updated === source) continue;
  writeFileSync(to, updated);
  changed++;
}

console.log(`Framalade rebrand: ${changed} files changed, ${renamed} paths renamed.`);
const remaining = gitFiles("--cached", "--others", "--exclude-standard", "--", "src/", "skills/", "plugin/")
  .filter((file) => /framejam\.ai/i.test(readText(path.join(root, file)) ?? ""));
if (remaining.length) {
  console.error(`Original hosted URLs remain in: ${remaining.join(", ")}`);
  process.exitCode = 1;
}
