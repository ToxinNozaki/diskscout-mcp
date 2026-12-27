import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { findNode, type DirNode, type Scan } from "./scanner.js";
import { store } from "./store.js";

export const IS_WIN = process.platform === "win32";
export const DAY_MS = 86400000;

export interface ToolResult {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: z.ZodRawShape;
  readOnly: boolean;
  destructive: boolean;
  handler: (args: any) => Promise<ToolResult>;
}

export const ok = (text: string, data: Record<string, unknown>): ToolResult => ({ content: [{ type: "text", text }], structuredContent: data });
export const fail = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

export function resolveInput(p: string): string {
  let expanded = p.trim();
  if (/^~(?=$|[\\/])/.test(expanded)) expanded = path.join(os.homedir(), expanded.slice(1));
  // "C:" alone means the current folder on that drive in Windows. Treat it as the drive root.
  if (/^[a-zA-Z]:$/.test(expanded)) expanded += path.sep;
  return path.resolve(expanded);
}

export function age(scan: Scan): string {
  const minutes = Math.round((Date.now() - (scan.finishedAt ?? Date.now())) / 60000);
  return minutes < 60 ? `${minutes} minute(s)` : minutes < 2880 ? `${Math.round(minutes / 60)} hour(s)` : `${Math.round(minutes / 1440)} days`;
}

export interface Picked {
  scan: Scan;
  abs: string;
  node: DirNode;
  /** Says how old the numbers are once they are more than an hour old, otherwise empty. */
  note: string;
}

/** Find the finished scan and folder a question is about. Throws a helpful message if there is none. */
export async function pick(p?: string): Promise<Picked> {
  const wanted = p ? resolveInput(p) : undefined;
  const scan = await store.find(wanted);
  if (!scan) {
    const running = wanted ? store.running(wanted) : store.jobs[0];
    if (running) throw new Error(`A scan of ${running.root} is still running (${running.filesSeen.toLocaleString()} files so far). Call scan_folder with that path to wait for it, then try again.`);
    throw new Error(wanted ? `No finished scan covers ${wanted}. Call scan_folder with this path (or a parent folder) first.` : "No finished scan yet. Call scan_folder first.");
  }
  const abs = wanted ?? scan.root;
  const node = findNode(scan, abs);
  if (!node) throw new Error(`${abs} was not found in the scan of ${scan.root}. It may be a file, or it was created after the scan.`);
  const old = Date.now() - (scan.finishedAt ?? 0) > 3600000;
  return { scan, abs, node, note: old ? `\nThese numbers are from a scan ${age(scan)} ago. Use scan_folder with rescan true to refresh them.` : "" };
}
