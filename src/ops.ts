import { promises as fs, realpath as realpathCb } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { reasonToKeep, runningPrograms } from "./keep.js";
import { measure } from "./scanner.js";
import { audit, store } from "./store.js";
import type { CleanupTarget } from "./targets.js";
import { checkPathAllowed, type GuardEnv, type GuardResult } from "./guard.js";

export const guardEnv = (): GuardEnv => ({ platform: process.platform, systemDrive: process.env.SystemDrive ?? "C:", home: os.homedir() });

const realpath = promisify(realpathCb.native);

/**
 * Check a path as written and again after Windows resolves it, so short names like PROGRA~1,
 * mapped drives and linked parent folders cannot hide a protected location.
 */
export async function checkRealPath(p: string): Promise<GuardResult> {
  const env = guardEnv();
  const written = checkPathAllowed(p, env);
  if (!written.ok) return written;
  try {
    const isLink = (await fs.lstat(p)).isSymbolicLink();
    const real = isLink ? path.join(await realpath(path.dirname(p)), path.basename(p)) : await realpath(p);
    return checkPathAllowed(real, env);
  } catch {
    return { ok: false, reason: "Path does not exist or cannot be read." };
  }
}

const RECYCLE_SCRIPT = `
Add-Type -AssemblyName Microsoft.VisualBasic
$paths = $env:DISKSCOUT_PATHS | ConvertFrom-Json
$results = foreach ($p in $paths) {
  try {
    if (Test-Path -LiteralPath $p -PathType Container) {
      [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, 'OnlyErrorDialogs', 'SendToRecycleBin')
    } else {
      [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, 'OnlyErrorDialogs', 'SendToRecycleBin')
    }
    [pscustomobject]@{ path = $p; ok = $true }
  } catch {
    [pscustomobject]@{ path = $p; ok = $false; error = $_.Exception.Message }
  }
}
ConvertTo-Json -InputObject @($results) -Compress
`;

export interface RecycleResult {
  path: string;
  ok: boolean;
  error?: string;
}

/** Send paths to the Windows Recycle Bin. Results come back in the same order. */
export async function sendToRecycleBin(paths: string[]): Promise<RecycleResult[]> {
  const out = await runPowerShell(RECYCLE_SCRIPT, { DISKSCOUT_PATHS: JSON.stringify(paths) }, 10 * 60 * 1000);
  return JSON.parse(out) as RecycleResult[];
}

export interface ClearReport {
  targetId: string;
  dryRun: boolean;
  before: number;
  after: number;
  freed: number;
  /** Bytes in the items that are, or would be, removed. */
  removable: number;
  kept: { path: string; reason: string }[];
  itemsRemoved: number;
  itemsFailed: number;
  skipped: string[];
}

/** Run `work` for every item, 16 at a time. */
async function each<T>(items: T[], work: (item: T) => Promise<void>): Promise<void> {
  const queue = items.values();
  await Promise.all(Array.from({ length: 16 }, async () => { for (const item of queue) await work(item); }));
}

/** Empty the contents of a cleanup target. The folders themselves are kept, and so is anything that may still be needed. */
export async function clearTarget(target: CleanupTarget, dryRun: boolean): Promise<ClearReport> {
  const skipped: string[] = [];
  const folders: string[] = [];
  const items: string[] = [];
  const kept: ClearReport["kept"] = [];
  const usedBy = await runningPrograms();
  for (const dir of target.paths) {
    const allowed = await checkRealPath(dir);
    if (!allowed.ok) {
      skipped.push(`${dir} (${allowed.reason})`);
      continue;
    }
    try {
      if (!(await fs.lstat(dir)).isDirectory()) throw new Error();
      const real = await realpath(dir);
      const program = !target.mixed && (usedBy(dir) ?? usedBy(real));
      if (program) {
        skipped.push(`${dir} (in use by ${program}, close it first)`);
        continue;
      }
      const names = await fs.readdir(dir);
      folders.push(dir);
      await each(names, async (name) => {
        const item = path.join(dir, name);
        const user = target.mixed && (usedBy(item) ?? usedBy(path.join(real, name)));
        const reason = user ? `in use by ${user}` : target.mixed ? await reasonToKeep(item) : undefined;
        if (reason) kept.push({ path: item, reason });
        else items.push(item);
      });
    } catch {
      skipped.push(`${dir} (not a readable folder)`);
    }
  }

  const total = (sizes: Map<string, { size: number }>): number => [...sizes.values()].reduce((s, m) => s + m.size, 0);
  const before = total(await measure(folders));
  const removable = kept.length ? total(await measure(items)) : before;
  const report: ClearReport = { targetId: target.id, dryRun, before, after: before, freed: 0, removable, kept, itemsRemoved: items.length, itemsFailed: 0, skipped };
  if (dryRun) return report;

  await each(items, async (item) => {
    try {
      await fs.rm(item, { recursive: true, force: true, maxRetries: 1, retryDelay: 100 });
    } catch {
      report.itemsFailed++;
    }
  });
  report.itemsRemoved -= report.itemsFailed;

  const left = await measure(folders);
  report.after = total(left);
  report.freed = Math.max(0, before - report.after);
  await store.update(folders.map((dir) => ({ path: dir, left: left.get(dir)?.size ?? 0 })));
  await audit({ action: "clear_target", target: target.id, paths: folders, freedBytes: report.freed, itemsRemoved: report.itemsRemoved, itemsFailed: report.itemsFailed });
  return report;
}

/** Run a PowerShell script. Values travel in environment variables, never in the script text. */
export function runPowerShell(script: string, env: Record<string, string> = {}, timeoutMs = 60000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", "[Console]::OutputEncoding = [Text.Encoding]::UTF8\n" + script],
      { cwd: os.tmpdir(), env: { ...process.env, ...env }, timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => (err ? reject(new Error(stderr?.trim() || err.message)) : resolve(stdout.trim()))
    );
  });
}
