import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BRAND } from "../core/brand.ts";

/** Repo/package root. Both `src/server/*.ts` and `dist/server/*.js` sit two levels below it. */
export const packageRoot = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));

export function env(name: string): string | undefined {
  return process.env[`FRAMALADE_${name}`];
}

export function dataDir(): string {
  const configured = env("HOME");
  return configured ? path.resolve(configured) : path.join(os.homedir(), `.${BRAND.cli}`);
}

/** The user's Downloads folder: XDG_DOWNLOAD_DIR from user-dirs.dirs on Linux, ~/Downloads everywhere else. */
export function downloadsDir(): string {
  const home = os.homedir();
  if (process.platform === "linux") {
    try {
      const config = process.env.XDG_CONFIG_HOME || path.join(home, ".config");
      const dirs = fs.readFileSync(path.join(config, "user-dirs.dirs"), "utf8");
      const dir = dirs.match(/^XDG_DOWNLOAD_DIR="(.+)"$/m)?.[1];
      if (dir) return dir.replace(/^\$HOME/, home);
    } catch {
      // No user-dirs.dirs: use the default below.
    }
  }
  return path.join(home, "Downloads");
}

/** How an agent should launch this copy of Framalade, for the setup prompt in the UI. */
export function setupInfo() {
  // Installed copies (npx cache, global or project install) get the portable npx command; only a source checkout,
  // which isn't on npm under that name, needs its own absolute path.
  const installed = /[\\/]node_modules[\\/]/.test(packageRoot);
  const cliPath = path.join(packageRoot, "dist", "server", "cli.js");
  return {
    cliPath,
    mcpCommand: installed ? ["npx", "-y", "framalade", "--stdio"] : ["node", cliPath, "--stdio"],
    installCommand: installed ? ["npx", "-y", "framalade", "install"] : ["node", cliPath, "install"],
    /** What `npx skills add` installs the skill from: the GitHub repo, or this checkout. */
    skillSource: installed ? SKILL_REPO : packageRoot,
    /** npm installs set up the plugin from the GitHub repo; a checkout keeps the MCP entry that runs its own build. */
    plugin: installed ? { source: SKILL_REPO, dir: path.join(packageRoot, "plugin") } : undefined,
    skillPath: path.join(packageRoot, "skills", "framalade", "SKILL.md"),
  };
}

/** True for a copy installed from npm (npx cache, global or project install); false for a source checkout. */
export const isInstalledCopy = () => /[\\/]node_modules[\\/]/.test(packageRoot);

export const SKILL_REPO = new URL(BRAND.repoUrl).pathname.slice(1);
const rawAssets = BRAND.repoUrl.replace("github.com", "raw.githubusercontent.com") + "/main";
/** Built-in preview videos aren't in the npm package; the Styles page streams them from here. */
export const PREVIEW_BASE_URL = (env("PREVIEW_URL") ?? `${rawAssets}/presets`).replace(/\/$/, "");
export const builtinPresetsDir = path.join(packageRoot, "presets");
export const PLAYBOOK_PREVIEW_BASE_URL = (env("PLAYBOOK_PREVIEW_URL") ?? `${rawAssets}/playbooks`).replace(/\/$/, "");
export const builtinPlaybooksDir = path.join(packageRoot, "playbooks");
/** The signed catalog is off unless FRAMALADE_CATALOG_URL points to one. */
export const DEFAULT_CATALOG_URL = "";
/** Downloaded catalog items and the last good index. */
export const catalogDir = (root: string = dataDir()) => path.join(root, "catalog");
export const webDistDir = path.join(packageRoot, "dist", "web");
export const DEFAULT_PORT = 2440;
