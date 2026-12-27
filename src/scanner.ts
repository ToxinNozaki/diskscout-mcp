import fs from "node:fs";
import path from "node:path";
import { runNative } from "./native.js";

const IS_WIN = process.platform === "win32";
const CONCURRENCY = IS_WIN ? 64 : 16;
/** Starting PowerShell costs more than this, so small folders are done before it is worth it. */
const QUICK_MS = 300;

/** How many of the largest files each scan remembers. */
export const TOP_FILES_LIMIT = 5000;

export interface DirNode {
  name: string;
  /** Total bytes in this folder including everything below it. */
  size: number;
  /** Bytes of files directly inside this folder. */
  ownSize: number;
  /** Part of `size` that only exists in the cloud (OneDrive, iCloud) and takes no disk space. */
  online: number;
  /** Total file count below this folder. */
  files: number;
  /** Total sub folder count below this folder. */
  dirs: number;
  children: DirNode[];
}

export interface FileInfo {
  path: string;
  size: number;
  mtimeMs: number;
  online: boolean;
}

/** A finished scan, either fresh or loaded from disk. */
export interface Scan {
  root: string;
  tree: DirNode;
  topFiles: FileInfo[];
  /** Bytes per file extension. */
  types: Map<string, number>;
  engine: "node" | "native";
  engineNote?: string;
  finishedAt?: number;
  durationMs: number;
  errorCount: number;
  errorSamples: string[];
  skippedLinks: number;
}

export const newNode = (name: string): DirNode => ({ name, size: 0, ownSize: 0, online: 0, files: 0, dirs: 0, children: [] });

export type Engine = "auto" | "node" | "native";

export interface ScanOptions {
  /** How many of the largest files to remember. 0 disables tracking. */
  keepTopFiles?: number;
  engine?: Engine;
}

export class ScanJob implements Scan {
  readonly startedAt = Date.now();
  finishedAt?: number;
  status: "running" | "done" | "error" | "cancelled" = "running";
  engine: "node" | "native" = "node";
  engineNote?: string;
  filesSeen = 0;
  dirsSeen = 0;
  bytesSeen = 0;
  skippedLinks = 0;
  errorCount = 0;
  errorSamples: string[] = [];
  error?: string;
  trees: DirNode[] = [];
  topFiles: FileInfo[] = [];
  types = new Map<string, number>();
  cancelled = false;
  onCancel?: () => void;
  readonly root: string;
  readonly promise: Promise<void>;
  private readonly keep: number;

  /** Several roots can share one run, which is much cheaper than one run each. */
  constructor(private readonly roots: string[], opts: ScanOptions = {}) {
    this.root = roots[0];
    this.keep = opts.keepTopFiles ?? TOP_FILES_LIMIT;
    this.reset();
    this.promise = this.run(opts.engine ?? "auto");
  }

  get tree(): DirNode {
    return this.trees[0];
  }

  get durationMs(): number {
    return (this.finishedAt ?? Date.now()) - this.startedAt;
  }

  cancel(): void {
    this.cancelled = true;
    this.onCancel?.();
  }

  noteError(p: string, code = "ERR"): void {
    this.errorCount++;
    if (this.errorSamples.length < 8) this.errorSamples.push(`${code}: ${p}`);
  }

  private reset(): void {
    this.filesSeen = this.dirsSeen = this.bytesSeen = this.skippedLinks = this.errorCount = 0;
    this.errorSamples = [];
    this.topFiles = [];
    this.types = new Map();
    this.trees = this.roots.map(newNode);
  }

  private async run(engine: Engine): Promise<void> {
    try {
      for (const root of this.roots) if (!(await fs.promises.lstat(root)).isDirectory()) throw new Error(`Not a directory: ${root}`);
      const useNative = IS_WIN && engine !== "node";
      let done = useNative && engine === "auto" && (await this.runNode(QUICK_MS));
      if (useNative && !done) {
        this.reset();
        this.engine = "native";
        const problem = await runNative(this, this.keep);
        done = !problem || this.cancelled;
        if (!done) {
          this.reset();
          this.engine = "node";
          this.engineNote = `Fast engine unavailable (${problem}). Used the standard engine.`;
        }
      }
      if (!done) await this.runNode();
      for (const tree of this.trees) aggregate(tree);
      this.compact();
      this.status = this.cancelled ? "cancelled" : "done";
    } catch (err) {
      this.status = "error";
      this.error = (err as Error).message;
    } finally {
      this.finishedAt = Date.now();
    }
  }

  /**
   * Standard engine: parallel readdir plus lstat, driven by a small callback work queue.
   * Returns false when `budgetMs` ran out before everything was seen.
   */
  private runNode(budgetMs = Infinity): Promise<boolean> {
    const deadline = Date.now() + budgetMs;
    return new Promise((resolve) => {
      const dirs = this.roots.map((p, i) => ({ p, node: this.trees[i] }));
      const files: Array<{ p: string; node: DirNode }> = [];
      let active = 0;

      const pump = (): void => {
        while (active < CONCURRENCY && !this.cancelled && Date.now() < deadline) {
          const f = files.pop();
          if (f) {
            active++;
            fs.lstat(f.p, (err, st) => {
              if (err) this.noteError(f.p, err.code);
              else this.addFile(f.node, f.p, st);
              active--;
              pump();
            });
            continue;
          }
          const d = dirs.pop();
          if (!d) break;
          active++;
          fs.readdir(d.p, { withFileTypes: true }, (err, entries) => {
            if (err) this.noteError(d.p, err.code);
            else {
              const prefix = d.p.endsWith(path.sep) ? d.p : d.p + path.sep;
              for (const entry of entries) {
                if (entry.isSymbolicLink()) this.skippedLinks++;
                else if (entry.isDirectory()) {
                  const child = newNode(entry.name);
                  d.node.children.push(child);
                  dirs.push({ p: prefix + entry.name, node: child });
                  this.dirsSeen++;
                } else if (entry.isFile()) files.push({ p: prefix + entry.name, node: d.node });
              }
            }
            active--;
            pump();
          });
        }
        if (active === 0) resolve(this.cancelled || (files.length === 0 && dirs.length === 0));
      };
      pump();
    });
  }

  private addFile(node: DirNode, p: string, st: fs.Stats): void {
    const online = isOnlineOnly(st);
    node.ownSize += st.size;
    node.size += st.size;
    node.files++;
    if (online) node.online += st.size;
    this.filesSeen++;
    this.bytesSeen += st.size;
    const ext = path.extname(p).toLowerCase() || "(none)";
    this.types.set(ext, (this.types.get(ext) ?? 0) + st.size);
    if (this.keep > 0 && st.size > 0) {
      this.topFiles.push({ path: p, size: st.size, mtimeMs: st.mtimeMs, online });
      if (this.topFiles.length > this.keep * 4) this.compact();
    }
  }

  private compact(): void {
    this.topFiles.sort((a, b) => b.size - a.size);
    if (this.topFiles.length > this.keep) this.topFiles.length = this.keep;
  }
}

/** Cloud files that are not downloaded have a size but no space allocated on disk. */
export const isOnlineOnly = (st: { size: number; blocks: number }): boolean => process.platform !== "linux" && st.blocks === 0 && st.size > 4096;

/** Turn per folder numbers into totals for the whole subtree. */
function aggregate(node: DirNode): void {
  node.dirs = node.children.length;
  for (const c of node.children) {
    aggregate(c);
    node.size += c.size;
    node.online += c.online;
    node.files += c.files;
    node.dirs += c.dirs;
  }
}

export interface Measured {
  size: number;
  /** True when time ran out and `size` is only what was seen so far. */
  partial: boolean;
}

/** Measure several files or folders in one go. Missing paths count as 0. */
export async function measure(paths: string[], timeoutMs?: number): Promise<Map<string, Measured>> {
  const out = new Map<string, Measured>();
  const dirs: string[] = [];
  for (const p of new Set(paths)) {
    const st = await fs.promises.lstat(p).catch(() => null);
    if (st?.isDirectory()) dirs.push(p);
    else out.set(p, { size: st?.size ?? 0, partial: false });
  }
  if (!dirs.length) return out;
  const job = new ScanJob(dirs, { keepTopFiles: 0 });
  const timer = timeoutMs ? setTimeout(() => job.cancel(), timeoutMs) : undefined;
  await job.promise;
  clearTimeout(timer);
  if (job.status === "error") throw new Error(job.error);
  dirs.forEach((p, i) => out.set(p, { size: job.trees[i].size, partial: job.status === "cancelled" }));
  return out;
}

const sameName = (a: string, b: string): boolean => (IS_WIN ? a.toLowerCase() === b.toLowerCase() : a === b);

/** True when `child` equals `parent` or lives somewhere below it. */
export function isWithin(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));
}

/** The nodes from the scan root down to `abs`, or null when it was not in the scan. */
function trail(scan: Scan, abs: string): DirNode[] | null {
  if (!isWithin(scan.root, abs)) return null;
  const nodes = [scan.tree];
  for (const part of path.relative(scan.root, abs).split(path.sep).filter(Boolean)) {
    const next = nodes[nodes.length - 1].children.find((c) => sameName(c.name, part));
    if (!next) return null;
    nodes.push(next);
  }
  return nodes;
}

export const findNode = (scan: Scan, abs: string): DirNode | null => trail(scan, abs)?.at(-1) ?? null;

/**
 * Update a scan after something was cleaned, so later answers stay right without a rescan.
 * `left` is how many bytes remain in a folder that was emptied. Leave it out for a removed path.
 */
export function updateScan(scan: Scan, abs: string, left?: number): void {
  const parents = trail(scan, path.dirname(abs));
  if (!parents) return;
  const direct = parents[parents.length - 1];
  const file = scan.topFiles.find((f) => sameName(f.path, abs));
  const folder = direct.children.find((c) => sameName(c.name, path.basename(abs)));
  if (!file && !folder) return;

  const gone = folder ?? { size: file!.size, online: file!.online ? file!.size : 0, files: 1, dirs: -1 };
  if (folder) direct.children.splice(direct.children.indexOf(folder), 1);
  else direct.ownSize -= gone.size;
  if (folder && left !== undefined) direct.children.push({ ...newNode(folder.name), size: left, ownSize: left });
  for (const node of parents) {
    node.size += (left ?? 0) - gone.size;
    node.online -= gone.online;
    node.files -= gone.files;
    node.dirs -= gone.dirs + (left === undefined ? 1 : 0);
  }
  scan.topFiles = scan.topFiles.filter((f) => !isWithin(abs, f.path));
}
