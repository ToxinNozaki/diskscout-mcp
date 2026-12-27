// Keeps diskscout up to date with the releases of its GitHub repository.
//
// A new release is downloaded in the background to ~/.diskscout/app/<version> and used from
// the next start on. The original install is never changed, so it stays as a fallback.
// Set DISKSCOUT_UPDATE=off to never contact GitHub and never use a downloaded version.
import { execFile } from "node:child_process";
import { existsSync, promises as fs, readdirSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { audit, dataDir } from "./store.js";

const RELEASES = "https://github.com/ToxinNozaki/diskscout-mcp/releases";
const CHECK_EVERY_MS = 6 * 3600000;
const VERSION_NAME = /^\d+\.\d+\.\d+$/;

export const updatesOn = (): boolean => process.env.DISKSCOUT_UPDATE !== "off";

export function isNewer(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i] > y[i];
}

/** Downloaded versions, newest first. */
function downloaded(): string[] {
  const dir = dataDir("app");
  return existsSync(dir) ? readdirSync(dir).filter((n) => VERSION_NAME.test(n)).sort((a, b) => (isNewer(a, b) ? -1 : 1)) : [];
}

/** The newest downloaded version, if it is newer than the one that is running. */
export function newerVersion(current: string): string | undefined {
  const newest = downloaded()[0];
  return newest && isNewer(newest, current) ? pathToFileURL(dataDir("app", newest, "index.js")).href : undefined;
}

/** Connections drop now and then, so a request gets three attempts. */
async function request<T>(url: string, init: RequestInit, timeoutMs: number, read: (reply: Response) => T | Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await read(await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) }));
    } catch (err) {
      if (attempt === 3) {
        await fs.rm(dataDir("app", "last-check"), { force: true }); // offline: look again at the next start
        throw err;
      }
      await sleep(attempt * 700);
    }
  }
}

/** Download the latest release if it is newer. Returns its version when one was installed. */
export async function update(current: string, releases = RELEASES): Promise<string | undefined> {
  const stamp = dataDir("app", "last-check");
  const last = await fs.stat(stamp).catch(() => null);
  if (last && Date.now() - last.mtimeMs < CHECK_EVERY_MS) return undefined;
  await fs.mkdir(dataDir("app"), { recursive: true });
  await fs.writeFile(stamp, "");

  // GitHub answers /latest with a redirect to the newest release, for example .../tag/v1.2.3.
  const version = await request(`${releases}/latest`, { method: "HEAD", redirect: "manual" }, 15000, (r) => r.headers.get("location")?.split("/tag/v")[1] ?? "");
  if (!VERSION_NAME.test(version) || !isNewer(version, current) || downloaded().includes(version)) return undefined;

  const { status, body } = await request(`${releases}/download/v${version}/update.json`, {}, 120000, async (r) => ({ status: r.status, body: await r.text() }));
  if (status !== 200) throw new Error(`Download failed with status ${status}`);
  const files = JSON.parse(body) as Record<"index.js" | "scan.cs", string>;

  const temp = await fs.mkdtemp(dataDir("app", "download-"));
  try {
    for (const name of ["index.js", "scan.cs"] as const) await fs.writeFile(path.join(temp, name), files[name]);
    await fs.writeFile(path.join(temp, "package.json"), '{"type":"module"}');
    // Only accept a download that really starts and is the version it claims to be.
    const { stdout } = await promisify(execFile)(process.execPath, [path.join(temp, "index.js"), "--version"], { timeout: 30000, windowsHide: true, env: { ...process.env, DISKSCOUT_UPDATE: "off" } });
    if (stdout.trim() !== version) throw new Error(`Expected version ${version}, got ${stdout.trim().slice(0, 50)}`);
    await fs.rename(temp, dataDir("app", version));
  } catch (err) {
    await fs.rm(temp, { recursive: true, force: true });
    throw err;
  }
  await audit({ action: "update", from: current, to: version });
  // The version before this one may still be running, so keep it.
  for (const old of downloaded().slice(2)) await fs.rm(dataDir("app", old), { recursive: true, force: true });
  return version;
}
