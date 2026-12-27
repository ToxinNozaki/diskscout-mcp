// Runs scan.cs through the PowerShell that ships with Windows and turns its output into
// folder nodes. If PowerShell is blocked or the output is cut short, this returns a reason
// and the scanner falls back to the standard engine.
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { newNode, type DirNode, type ScanJob } from "./scanner.js";

const SOURCE = fileURLToPath(new URL("./scan.cs", import.meta.url));
const THREADS = 8;
const COMMAND = "$ErrorActionPreference='Stop'; Add-Type -Path $env:DISKSCOUT_SOURCE; [DiskScout]::Run($env:DISKSCOUT_ROOTS.Split('|'), [int]$env:DISKSCOUT_KEEP, [int]$env:DISKSCOUT_THREADS)";

/** Returns undefined on success, otherwise why the engine could not be used. */
export function runNative(job: ScanJob, keep: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    const nodes: DirNode[] = [...job.trees];
    const parents: number[] = nodes.map(() => -1);
    const pathOf = (id: number): string => (parents[id] < 0 ? nodes[id].name : path.join(pathOf(parents[id]), nodes[id].name));
    let complete = false;

    const onLine = (line: string): void => {
      const f = line.split("\t");
      switch (f[0]) {
        case "D": {
          const id = Number(f[1]);
          const parent = Number(f[2]);
          const node = newNode(f[3]);
          nodes[id] = node;
          parents[id] = parent;
          nodes[parent].children.push(node);
          job.dirsSeen++;
          break;
        }
        case "S": {
          const node = nodes[Number(f[1])];
          node.size = node.ownSize = Number(f[2]);
          node.files = Number(f[3]);
          node.online = Number(f[4]);
          job.filesSeen += node.files;
          job.bytesSeen += node.size;
          break;
        }
        case "F":
          job.topFiles.push({ path: path.join(pathOf(Number(f[1])), f[5]), size: Number(f[2]), mtimeMs: Number(f[3]), online: f[4] === "1" });
          break;
        case "X":
          job.types.set(f[2], Number(f[1]));
          break;
        case "E":
          job.noteError(f[2].replace(/^\\\\\?\\(UNC\\)?/, (_, unc) => (unc ? "\\\\" : "")), f[1] === "5" ? "EACCES" : `WIN${f[1]}`);
          break;
        case "L":
          job.skippedLinks = Number(f[1]);
          break;
        case "Z":
          complete = true;
      }
    };

    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", COMMAND], {
      windowsHide: true,
      cwd: os.tmpdir(),
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, DISKSCOUT_SOURCE: SOURCE, DISKSCOUT_ROOTS: job.trees.map((t) => t.name).join("|"), DISKSCOUT_KEEP: String(keep), DISKSCOUT_THREADS: String(THREADS) },
    });
    job.onCancel = () => child.kill();
    if (job.cancelled) child.kill();

    let rest = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop()!;
      for (const line of lines) onLine(line);
    });
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      if (stderr.length < 2000) stderr += chunk;
    });
    child.on("error", (err) => resolve(err.message));
    child.on("close", (code) => resolve(complete ? undefined : stderr.trim().split("\n")[0].slice(0, 200) || `exit code ${code}`));
  });
}
