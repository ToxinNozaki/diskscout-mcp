// Remembers finished scans, in memory and in ~/.diskscout/scans, so questions keep working
// after the server restarts. Set DISKSCOUT_CACHE=off to keep everything in memory only.
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import { ScanJob, isWithin, newNode, updateScan, type DirNode, type Engine, type Scan } from "./scanner.js";

const MAX_SCANS = 6;
const MAX_AGE_MS = 7 * 86400000;
const FORMAT = 1;

export const dataDir = (...parts: string[]): string => path.join(os.homedir(), ".diskscout", ...parts);
/** Every change this server makes is appended to ~/.diskscout/actions.log. */
export async function audit(entry: Record<string, unknown>): Promise<void> {
  try {
    await fs.mkdir(dataDir(), { recursive: true });
    await fs.appendFile(dataDir("actions.log"), JSON.stringify({ time: new Date().toISOString(), ...entry }) + "\n");
  } catch {
    // Logging must never break the actual operation.
  }
}

const scanDir = (): string => dataDir("scans");
const saving = (): boolean => process.env.DISKSCOUT_CACHE !== "off";
const fileFor = (root: string): string =>
  path.join(scanDir(), createHash("sha256").update(process.platform === "win32" ? root.toLowerCase() : root).digest("hex").slice(0, 16) + ".gz");

type Packed = [name: string, ownSize: number, online: number, files: number, children: Packed[]];

const pack = (n: DirNode): Packed => [n.name, n.ownSize, n.online, n.files, n.children.map(pack)];
function unpack([name, ownSize, online, files, children]: Packed): DirNode {
  const node: DirNode = { ...newNode(name), size: ownSize, ownSize, online, files, dirs: children.length, children: children.map(unpack) };
  for (const c of node.children) {
    node.size += c.size;
    node.dirs += c.dirs;
  }
  return node;
}

async function save(scan: Scan): Promise<void> {
  if (!saving()) return;
  try {
    const { tree, types, root, topFiles, engine, finishedAt, durationMs, errorCount, errorSamples, skippedLinks } = scan;
    const json = JSON.stringify({ format: FORMAT, root, topFiles, engine, finishedAt, durationMs, errorCount, errorSamples, skippedLinks, types: [...types], tree: pack(tree) });
    await fs.mkdir(scanDir(), { recursive: true });
    const file = fileFor(root);
    const temp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(temp, await promisify(gzip)(json, { level: 4 }));
    await fs.rename(temp, file);
    for (const old of (await savedFiles()).slice(MAX_SCANS)) await fs.rm(old.file, { force: true });
  } catch {
    // Saving is a convenience. The scan itself is still in memory.
  }
}

/** Saved scans, newest first. */
async function savedFiles(): Promise<Array<{ file: string; mtimeMs: number }>> {
  const names = await fs.readdir(scanDir()).catch(() => [] as string[]);
  const files = await Promise.all(names.filter((n) => n.endsWith(".gz")).map(async (n) => ({ file: path.join(scanDir(), n), mtimeMs: (await fs.stat(path.join(scanDir(), n)).catch(() => null))?.mtimeMs ?? 0 })));
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

async function load(file: string): Promise<Scan | undefined> {
  try {
    const data = JSON.parse((await promisify(gunzip)(await fs.readFile(file))).toString("utf8"));
    if (data.format !== FORMAT || Date.now() - data.finishedAt > MAX_AGE_MS) return undefined;
    return { ...data, types: new Map(data.types), tree: unpack(data.tree) };
  } catch {
    return undefined;
  }
}

class ScanStore {
  readonly jobs: ScanJob[] = [];
  private done: Scan[] = [];

  start(root: string, engine: Engine): ScanJob {
    const job = new ScanJob([root], { engine });
    this.jobs.push(job);
    void job.promise.then(async () => {
      this.jobs.splice(this.jobs.indexOf(job), 1);
      if (job.status !== "done") return;
      this.remember(job);
      await save(job);
    });
    return job;
  }

  private remember(scan: Scan): void {
    this.done = [scan, ...this.done.filter((s) => s.root !== scan.root)].slice(0, MAX_SCANS);
  }

  finished(): readonly Scan[] {
    return this.done;
  }

  running(abs: string): ScanJob | undefined {
    return this.jobs.find((j) => isWithin(j.root, abs));
  }

  /** Newest finished scan that covers `abs`, or the newest scan of all when no path is given. */
  async find(abs?: string, maxAgeMs = MAX_AGE_MS): Promise<Scan | undefined> {
    const fits = (s: Scan | undefined): s is Scan => !!s && Date.now() - (s.finishedAt ?? 0) <= maxAgeMs && (!abs || isWithin(s.root, abs));
    const hit = this.done.filter(fits).sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0))[0];
    if (hit || !saving()) return hit;
    const files: string[] = [];
    if (abs) {
      for (let dir = abs, last = ""; dir !== last; last = dir, dir = path.dirname(dir)) files.push(fileFor(dir));
    } else files.push(...(await savedFiles()).slice(0, 1).map((f) => f.file));
    const loaded = (await Promise.all(files.map(load))).filter(fits).sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0))[0];
    if (loaded) this.remember(loaded);
    return loaded;
  }

  /** Apply cleaned paths to the remembered scans. See updateScan for `left`. */
  async update(changes: Array<{ path: string; left?: number }>): Promise<void> {
    for (const scan of this.done) {
      const inside = changes.filter((c) => isWithin(scan.root, c.path) && c.path !== scan.root);
      if (!inside.length) continue;
      for (const c of inside) updateScan(scan, c.path, c.left);
      await save(scan);
    }
  }
}

export const store = new ScanStore();
