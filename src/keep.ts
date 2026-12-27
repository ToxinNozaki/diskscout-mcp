// Decides what a cleanup must leave alone: work in progress, project files and running programs.
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { runPowerShell } from "./ops.js";

export const KEEP_DAYS = 7;

/** Files people make themselves. Apps also save these in temp folders, so finding one protects the whole item. */
const OWN_WORK = new Set(
  ("prproj aep aepx drp veg psd psb ai indd afphoto afdesign kra xcf blend c4d ma mb max skp rbxl rbxlx rbxm uproject unity " +
    "flp als cpr doc docx xls xlsx ppt pptx odt ods odp one kdbx pst").split(" ").map((e) => "." + e)
);

/** Why this file or folder in a temp folder must stay, or undefined when it is an old leftover. */
export async function reasonToKeep(item: string, now = Date.now()): Promise<string | undefined> {
  const pending = [item];
  while (pending.length) {
    const p = pending.pop()!;
    try {
      const st = await fs.lstat(p);
      // Unpacked files keep their old date, so look at when they arrived here too.
      if (now - Math.max(st.mtimeMs, st.birthtimeMs) < KEEP_DAYS * 864e5) return `changed in the last ${KEEP_DAYS} days`;
      if (path.basename(p) === ".git") return "contains a git repository";
      if (st.isDirectory()) pending.push(...(await fs.readdir(p)).map((name) => path.join(p, name)));
      else if (OWN_WORK.has(path.extname(p).toLowerCase())) return "contains project or office files";
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") return "could not be checked";
    }
  }
  return undefined;
}

const LIST_WINDOWS = `Get-CimInstance Win32_Process | ForEach-Object { ("" + $_.Name + "|" + $_.ExecutablePath + " " + $_.CommandLine) -replace '\\s+', ' ' }`;

const comparable = (s: string): string => (process.platform === "win32" ? s.replace(/[\\/]+/g, "\\").toLowerCase() : s);

/** Returns a function that names a running program that was started from, or with, a path below `dir`. */
export async function runningPrograms(): Promise<(dir: string) => string | undefined> {
  const list = process.platform === "win32" ? await runPowerShell(LIST_WINDOWS) : (await promisify(execFile)("ps", ["-axo", "args="], { maxBuffer: 1e7 })).stdout;
  const programs = list.split(/\r?\n/).filter(Boolean).map((line) => ({ name: path.basename(line.split(process.platform === "win32" ? "|" : " ")[0]), text: comparable(line) + " " }));
  if (!programs.length) throw new Error("The list of running programs is empty.");
  return (dir) => {
    const d = comparable(dir);
    return programs.find(({ text }) => [path.sep, " ", '"'].some((end) => text.includes(d + end)))?.name;
  };
}
