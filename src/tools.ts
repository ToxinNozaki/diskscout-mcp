import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { formatBytes, mb, pct } from "./format.js";
import { TOP_FILES_LIMIT, findNode, isWithin, measure, type DirNode, type Scan } from "./scanner.js";
import { KEEP_DAYS } from "./keep.js";
import { buildTargets } from "./targets.js";
import { checkRealPath, clearTarget, sendToRecycleBin } from "./ops.js";
import { extraTools } from "./extra-tools.js";
import { DAY_MS, IS_WIN, age, fail, ok, pick, resolveInput, type ToolDef } from "./shared.js";
import { audit, store } from "./store.js";

function summarize(scan: Scan) {
  const { tree } = scan;
  const seconds = Math.round(scan.durationMs / 100) / 10;
  const top = <T extends { size: number }>(items: T[], n: number): T[] => [...items].sort((a, b) => b.size - a.size).slice(0, n);
  return {
    root: scan.root,
    status: "done",
    total_bytes: tree.size,
    total: formatBytes(tree.size),
    online_only_bytes: tree.online,
    files: tree.files,
    folders: tree.dirs,
    duration_seconds: seconds,
    engine: scan.engine,
    engine_note: scan.engineNote,
    unreadable_items: scan.errorCount,
    unreadable_samples: scan.errorSamples,
    skipped_links: scan.skippedLinks,
    top_extensions: top([...scan.types].map(([ext, size]) => ({ ext, size })), 8).map((e) => ({ ext: e.ext, bytes: e.size, size: formatBytes(e.size) })),
    biggest_folders: top(tree.children, 8).map((c) => ({ path: path.join(scan.root, c.name), size_bytes: c.size, size: formatBytes(c.size) })),
    biggest_files: scan.topFiles.slice(0, 5).map((f) => ({ path: f.path, size_bytes: f.size, size: formatBytes(f.size) })),
  };
}

function scanResult(scan: Scan, note = "") {
  const s = summarize(scan);
  const list = (rows: Array<{ size: string; path: string }>): string => rows.map((r) => `${r.size.padStart(9)}  ${r.path}`).join("\n");
  const lines = [
    `${note}Scan of ${s.root} finished in ${s.duration_seconds}s (${s.engine} engine).`,
    `Total: ${s.total} in ${s.files.toLocaleString()} files and ${s.folders.toLocaleString()} folders.`,
  ];
  if (s.online_only_bytes) lines.push(`${formatBytes(s.online_only_bytes)} of that is online only (OneDrive and similar) and takes no space on this disk.`);
  if (s.top_extensions.length) lines.push(`Biggest file types: ${s.top_extensions.slice(0, 6).map((e) => `${e.ext} ${e.size}`).join(", ")}.`);
  if (s.biggest_folders.length) lines.push("Biggest folders:", list(s.biggest_folders));
  if (s.biggest_files.length) lines.push("Biggest files:", list(s.biggest_files));
  if (s.unreadable_items) lines.push(`${s.unreadable_items.toLocaleString()} items could not be read (usually permissions), so their size is missing. Examples: ${s.unreadable_samples.slice(0, 3).join("; ")}`);
  if (s.engine_note) lines.push(s.engine_note);
  if (s.skipped_links) lines.push(`${s.skipped_links.toLocaleString()} links were skipped to avoid double counting.`);
  return ok(lines.join("\n"), s);
}

async function drives() {
  const out = [];
  const seen = new Set<string>();
  for (const p of IS_WIN ? [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((l) => `${l}:\\`) : ["/", os.homedir()]) {
    try {
      const s = await fs.statfs(p);
      const total = s.blocks * s.bsize;
      const free = s.bavail * s.bsize;
      const key = IS_WIN ? p : `${total}:${free}`;
      if (total === 0 || seen.has(key)) continue;
      seen.add(key);
      const used = total - free;
      out.push({ drive: IS_WIN ? p.slice(0, 2) : p, path: p, total_bytes: total, used_bytes: used, free_bytes: free, total: formatBytes(total), used: formatBytes(used), free: formatBytes(free), percent_used: pct(used, total) });
    } catch {
      // Drive letter not in use or not ready.
    }
  }
  return out;
}

const baseTools: ToolDef[] = [
  {
    name: "list_drives",
    title: "List drives",
    description: "Show every drive with total, used and free space. Start here to see which drive is filling up.",
    inputSchema: {},
    readOnly: true,
    destructive: false,
    handler: async () => {
      const rows = await drives();
      if (!rows.length) return fail("Could not read any drives.");
      return ok(rows.map((r) => `${r.drive}  ${r.used} used of ${r.total} (${r.percent_used}%), ${r.free} free`).join("\n"), { drives: rows });
    },
  },
  {
    name: "scan_folder",
    title: "Scan a folder or drive",
    description:
      "Scan a folder or whole drive and show what is biggest in it. The result is remembered, so the other tools answer instantly. A whole drive usually takes under a minute on an SSD. The call waits up to wait_seconds, then reports progress. Call it again with the same path to keep waiting. A scan from the last hour is reused. Read only.",
    inputSchema: {
      path: z.string().describe("Folder or drive to scan, for example C:\\ or C:\\Users\\me\\AppData. Use ~ for the home folder."),
      wait_seconds: z.number().int().min(0).max(50).default(30).describe("How long to wait for the scan before returning progress. 0 starts the scan and returns immediately."),
      rescan: z.boolean().default(false).describe("Scan again even if there is a recent result."),
      engine: z.enum(["auto", "node"]).default("auto").describe("auto picks the fastest engine that works. Use node to double check if results look wrong."),
    },
    readOnly: true,
    destructive: false,
    handler: async ({ path: p, wait_seconds, rescan, engine }) => {
      const abs = resolveInput(p);
      try {
        const st = await fs.stat(abs);
        if (!st.isDirectory()) return fail(`${abs} is a file. Pass a folder or drive.`);
      } catch {
        return fail(`Cannot find ${abs}. Check the path.`);
      }

      const recent = rescan ? undefined : await store.find(abs, 3600000);
      if (recent) {
        const what = isWithin(abs, recent.root) ? "Using the scan" : `Already covered by the scan of ${recent.root}`;
        return scanResult(recent, `${what} from ${age(recent)} ago. Pass rescan true to refresh it.\n`);
      }

      const job = store.running(abs) ?? store.start(abs, engine);
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([job.promise, new Promise((r) => (timer = setTimeout(r, wait_seconds * 1000)))]);
      clearTimeout(timer);
      if (job.status === "error") return fail(`Scan failed: ${job.error}`);
      if (job.status === "cancelled") return fail(`The scan of ${job.root} was cancelled.`);
      if (job.status === "done") return scanResult(job);
      const seconds = Math.round(job.durationMs / 1000);
      return ok(`Still scanning ${job.root}: ${job.filesSeen.toLocaleString()} files, ${formatBytes(job.bytesSeen)} so far after ${seconds}s. Call scan_folder again with the same path to keep waiting.`, {
        root: job.root, status: job.status, engine: job.engine, files_seen: job.filesSeen, folders_seen: job.dirsSeen, bytes_seen: job.bytesSeen, elapsed_seconds: seconds,
      });
    },
  },
  {
    name: "top_folders",
    title: "Biggest folders",
    description: "List the biggest folders inside a scanned path, largest first, with each folder's share of the total. Needs a finished scan that covers the path. Read only.",
    inputSchema: {
      path: z.string().describe("Folder to look inside. Must be inside a scanned location."),
      depth: z.number().int().min(1).max(4).default(1).describe("How many levels down to include. 1 lists direct sub folders only."),
      limit: z.number().int().min(1).max(200).default(25).describe("Maximum rows to return."),
      min_size_mb: z.number().min(0).default(0).describe("Hide folders smaller than this many MB."),
    },
    readOnly: true,
    destructive: false,
    handler: async ({ path: p, depth, limit, min_size_mb }) => {
      const { abs, node: base, note } = await pick(p);
      const rows: Array<{ path: string; depth: number; node: DirNode }> = [];
      const walk = (node: DirNode, nodePath: string, level: number) => {
        for (const c of node.children) {
          const cp = path.join(nodePath, c.name);
          rows.push({ path: cp, depth: level, node: c });
          if (level < depth) walk(c, cp, level + 1);
        }
      };
      walk(base, abs, 1);
      const minBytes = mb(min_size_mb);
      const shown = rows.filter((r) => r.node.size >= minBytes).sort((a, b) => b.node.size - a.node.size).slice(0, limit);
      const data = shown.map((r) => ({ path: r.path, depth: r.depth, size_bytes: r.node.size, size: formatBytes(r.node.size), online_only_bytes: r.node.online, percent_of_folder: pct(r.node.size, base.size), files: r.node.files, folders: r.node.dirs }));
      const header = `${abs}: ${formatBytes(base.size)} total (${formatBytes(base.ownSize)} in files directly inside it).`;
      const body = data.map((d) => `${d.size.padStart(9)}  ${String(d.percent_of_folder).padStart(5)}%  ${d.path}`).join("\n");
      return ok(`${header}\n${body || "No sub folders match."}${note}`, { path: abs, total_bytes: base.size, own_files_bytes: base.ownSize, folders: data });
    },
  },
  {
    name: "top_files",
    title: "Biggest files",
    description:
      `List the largest files in a scanned path, optionally filtered by extension, age or minimum size. Only the ${TOP_FILES_LIMIT} largest files of each scan are kept, so small file filters may return fewer rows than asked. Needs a finished scan. Read only.`,
    inputSchema: {
      path: z.string().optional().describe("Limit to files below this folder. Defaults to the most recent scan."),
      limit: z.number().int().min(1).max(200).default(25).describe("Maximum rows to return."),
      extensions: z.array(z.string()).optional().describe("Only these file types, for example [\".iso\", \".zip\"]."),
      older_than_days: z.number().min(0).optional().describe("Only files not modified for at least this many days."),
      min_size_mb: z.number().min(0).default(0).describe("Hide files smaller than this many MB."),
    },
    readOnly: true,
    destructive: false,
    handler: async ({ path: p, limit, extensions, older_than_days, min_size_mb }) => {
      const { scan, abs, note } = await pick(p);
      const exts = extensions?.map((e: string) => (e.startsWith(".") ? e : `.${e}`).toLowerCase());
      const cutoff = older_than_days != null ? Date.now() - older_than_days * DAY_MS : Infinity;
      const minBytes = mb(min_size_mb);
      const matches = scan.topFiles
        .filter((f) => isWithin(abs, f.path) && f.size >= minBytes && (!exts || exts.includes(path.extname(f.path).toLowerCase())) && f.mtimeMs <= cutoff)
        .slice(0, limit);
      const data = matches.map((f) => ({ path: f.path, size_bytes: f.size, size: formatBytes(f.size), modified: new Date(f.mtimeMs).toISOString().slice(0, 10), days_since_modified: Math.floor((Date.now() - f.mtimeMs) / DAY_MS), online_only: f.online }));
      const text = data.length ? data.map((d) => `${d.size.padStart(9)}  ${d.modified}  ${d.path}${d.online_only ? "  (online only)" : ""}`).join("\n") : `No files match. Only the ${TOP_FILES_LIMIT} largest files of the scan are searched.`;
      return ok(text + note, { path: abs, files: data });
    },
  },
  {
    name: "cleanup_candidates",
    title: "Known cleanup targets",
    description:
      "Measure well known places that are normally safe to clear: temp folders, browser and package manager caches, crash dumps and similar. Each result has a risk level (safe, caution, review, system) and an id. Items marked clearable can be emptied with clear_cleanup_target. Does not need a scan. Read only.",
    inputSchema: {
      min_size_mb: z.number().min(0).default(50).describe("Hide targets smaller than this many MB."),
    },
    readOnly: true,
    destructive: false,
    handler: async ({ min_size_mb }) => {
      const targets = await buildTargets({ platform: process.platform, env: process.env, home: os.homedir() });
      const sizes = await measure(targets.flatMap((t) => t.paths), 40000);
      const sized = targets.map((t) => {
        const parts = t.paths.map((p) => sizes.get(p)!);
        const size = parts.reduce((s, m) => s + m.size, 0);
        return { id: t.id, label: t.label, risk: t.risk, clearable: t.clearable, size_bytes: size, size: (parts.some((m) => m.partial) ? "at least " : "") + formatBytes(size), paths: t.paths, notes: t.notes };
      });
      const minBytes = mb(min_size_mb);
      const rows = sized.filter((r) => r.size_bytes >= minBytes).sort((a, b) => b.size_bytes - a.size_bytes);
      const clearableTotal = rows.filter((r) => r.clearable).reduce((s, r) => s + r.size_bytes, 0);
      const text = rows.length
        ? rows.map((r) => `${r.size.padStart(9)}  [${r.risk}${r.clearable ? ", clearable" : ""}]  ${r.id}: ${r.label}\n           ${r.notes}`).join("\n") + `\nClearable total: up to ${formatBytes(clearableTotal)}`
        : "Nothing above the size threshold.";
      return ok(text, { targets: rows, clearable_total_bytes: clearableTotal });
    },
  },
  {
    name: "clear_cleanup_target",
    title: "Clear a cleanup target",
    description:
      `Permanently delete the contents of one clearable target from cleanup_candidates, for example npm-cache. The folders are kept, only what is inside is removed. Files in use are skipped, and a cache that a running program was started from is refused. In temp folders, anything changed in the last ${KEEP_DAYS} days and anything with project or office files is kept. Defaults to a dry run that only reports what would happen. Only ids from cleanup_candidates are accepted.`,
    inputSchema: {
      id: z.string().describe("Target id from cleanup_candidates, for example user-temp."),
      dry_run: z.boolean().default(true).describe("When true nothing is deleted. Set to false only after the user agreed."),
    },
    readOnly: false,
    destructive: true,
    handler: async ({ id, dry_run }) => {
      const targets = await buildTargets({ platform: process.platform, env: process.env, home: os.homedir() });
      const target = targets.find((t) => t.id === id);
      if (!target) return fail(`Unknown target "${id}". Run cleanup_candidates to see valid ids.`);
      if (!target.clearable) return fail(`${id} cannot be cleared automatically. ${target.notes}`);
      const report = await clearTarget(target, dry_run);
      const text = !report.itemsRemoved && !report.itemsFailed
        ? `Nothing to clear in ${id}. Nothing was changed.`
        : dry_run
        ? `Dry run for ${id}: ${formatBytes(report.removable)} across ${report.itemsRemoved} top level items would be deleted. Nothing was changed. Run again with dry_run false to delete.`
        : `Cleared ${id}: freed ${formatBytes(report.freed)} (${formatBytes(report.before)} to ${formatBytes(report.after)}). ${report.itemsFailed} item(s) were in use or protected and were left alone.`;
      const why = Map.groupBy(report.kept, (k) => k.reason.replace(/^in use by .*/, "in use by a running program"));
      const keptText = [...why].map(([reason, items]) => `\n  ${items.length} ${reason}, for example ${items.slice(0, 3).map((k) => path.basename(k.path)).join(", ")}`).join("");
      return ok(text + (keptText && `\nKept ${report.kept.length} items:${keptText}`) + (report.skipped.length ? `\nSkipped: ${report.skipped.join("; ")}` : ""), { ...report, kept: report.kept.slice(0, 200), kept_count: report.kept.length });
    },
  },
  {
    name: "move_to_recycle_bin",
    title: "Move to Recycle Bin",
    description:
      "Send specific files or folders to the Windows Recycle Bin. Windows only. System folders, drive roots and standard user folders are refused. Defaults to a dry run. Space is only freed after the Recycle Bin is emptied, and Windows may delete items larger than the Recycle Bin limit permanently, so check sizes first.",
    inputSchema: {
      paths: z.array(z.string()).min(1).max(50).describe("Exact absolute paths of files or folders. No wildcards."),
      dry_run: z.boolean().default(true).describe("When true nothing is moved. Set to false only after the user agreed to this exact list."),
    },
    readOnly: false,
    destructive: true,
    handler: async ({ paths, dry_run }) => {
      const checks = await Promise.all((paths as string[]).map(async (p) => ({ p, check: await checkRealPath(p) })));
      const known = new Map<string, number>();
      for (const { p, check } of checks) {
        const scan = check.ok ? await store.find(path.resolve(p)) : undefined;
        const node = scan && findNode(scan, path.resolve(p));
        if (node) known.set(p, node.size);
      }
      const sizes = await measure(checks.filter(({ p, check }) => check.ok && !known.has(p)).map(({ p }) => p), 30000);
      const plan = checks.map(({ p, check }) => {
        const size = known.get(p) ?? sizes.get(p)?.size ?? 0;
        return { path: p, size_bytes: size, size: (sizes.get(p)?.partial ? "at least " : "") + formatBytes(size), allowed: check.ok, reason: check.reason };
      });
      const refused = plan.filter((p) => !p.allowed);
      const allowedItems = plan.filter((p) => p.allowed);
      const total = allowedItems.reduce((s, p) => s + p.size_bytes, 0);
      const lines = plan.map((p) => `${p.allowed ? "OK     " : "REFUSED"} ${p.size.padStart(9)}  ${p.path}${p.reason ? `  (${p.reason})` : ""}`);

      if (dry_run) {
        return ok(`Dry run. Nothing was moved.\n${lines.join("\n")}\n${allowedItems.length} item(s), ${formatBytes(total)} would go to the Recycle Bin.`, { dry_run: true, plan });
      }
      if (!IS_WIN) return fail("Recycle Bin support is Windows only. Use the dry run to review, then delete in your file manager.");
      if (!allowedItems.length) return fail(`Nothing to do.\n${lines.join("\n")}`);

      const results = await sendToRecycleBin(allowedItems.map((p) => p.path));
      await audit({ action: "recycle", results });
      await store.update(allowedItems.filter((_, i) => results[i]?.ok).map((p) => ({ path: path.resolve(p.path) })));
      const moved = results.filter((r) => r.ok).length;
      const failed = results.filter((r) => !r.ok);
      const text = `Moved ${moved} of ${allowedItems.length} item(s) to the Recycle Bin (${formatBytes(total)} before failures). Empty the Recycle Bin to actually free the space.` + (failed.length ? `\nFailed: ${failed.map((f) => `${f.path} (${f.error})`).join("; ")}` : "") + (refused.length ? `\nRefused: ${refused.length}` : "");
      return ok(text, { dry_run: false, results, refused });
    },
  },
];

export const tools: ToolDef[] = [...baseTools, ...extraTools];
