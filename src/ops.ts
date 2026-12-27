import { promises as fs, realpath as realpathCb } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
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
  itemsRemoved: number;
  itemsFailed: number;
  skipped: string[];
}

/** Empty the contents of a cleanup target. The folders themselves are kept. */
export async function clearTarget(target: CleanupTarget, dryRun: boolean): Promise<ClearReport> {
  const skipped: string[] = [];
  const folders: string[] = [];
  const items: string[] = [];
  for (const dir of target.paths) {
    const allowed = await checkRealPath(dir);
    if (!allowed.ok) {
      skipped.push(`${dir} (${allowed.reason})`);
      continue;
    }
    try {
      if (!(await fs.lstat(dir)).isDirectory()) throw new Error();
      items.push(...(await fs.readdir(dir)).map((name) => path.join(dir, name)));
      folders.push(dir);
    } catch {
      skipped.push(`${dir} (not a readable folder)`);
    }
  }

  const total = (sizes: Map<string, { size: number }>): number => [...sizes.values()].reduce((s, m) => s + m.size, 0);
  const before = total(await measure(folders));
  const report: ClearReport = { targetId: target.id, dryRun, before, after: before, freed: 0, itemsRemoved: items.length, itemsFailed: 0, skipped };
  if (dryRun) return report;

  let next = 0;
  await Promise.all(
    Array.from({ length: 16 }, async () => {
      while (next < items.length) {
        try {
          await fs.rm(items[next++], { recursive: true, force: true, maxRetries: 1, retryDelay: 100 });
        } catch {
          report.itemsFailed++;
        }
      }
    })
  );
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
