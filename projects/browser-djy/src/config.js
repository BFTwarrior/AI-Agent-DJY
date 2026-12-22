import path from "node:path";
import { existsSync } from "node:fs";

export const browserNames = ["edge", "chrome"];

export function normalizeBrowserName(browser = "edge") {
  const value = String(browser).toLowerCase();
  if (!browserNames.includes(value)) throw Error("browser_not_supported");
  return value;
}

export function createSlotConfig({ browser, slot, runtimeDir = process.env.DJY_BROWSER_RUNTIME || process.env.MARKETX_BROWSER_RUNTIME }) {
  browser = normalizeBrowserName(browser);
  if (!Number.isInteger(slot) || slot < 0 || slot > 31) throw Error("invalid_agent_slot");
  const fallback = path.join(import.meta.dirname, "..", "runtime");
  const root = path.resolve(runtimeDir || fallback);
  const dir = path.join(root, browser, "slot-" + slot);
  return { browser, slot, profileDir: path.join(dir, "profile"), dir,
    stateFile: path.join(dir, "session.json"), port: 0 };
}

// Explicit DJY_* executable overrides take precedence over MARKETX_* compatibility variables.
export function resolveBrowserExecutable(browser, env = process.env, platform = process.platform) {
  const name = normalizeBrowserName(browser);
  const explicit = env["DJY_" + name.toUpperCase() + "_EXECUTABLE"] || env.DJY_BROWSER_EXECUTABLE ||
    env["MARKETX_" + name.toUpperCase() + "_EXECUTABLE"] || env.MARKETX_BROWSER_EXECUTABLE;
  if (explicit) return explicit;
  if (platform === "darwin") {
    const app = name === "edge" ? "Microsoft Edge" : "Google Chrome";
    return "/Applications/" + app + ".app/Contents/MacOS/" + app;
  }
  if (platform !== "win32") return name === "edge" ? "microsoft-edge" : "google-chrome";
  const suffix = name === "edge" ? "Microsoft\\Edge\\Application\\msedge.exe" : "Google\\Chrome\\Application\\chrome.exe";
  const candidates = [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA].filter(Boolean);
  const executable = candidates.map(dir => path.win32.join(dir, suffix)).find(file => existsSync(file));
  if (!executable) throw Error("browser_executable_missing");
  return executable;
}
