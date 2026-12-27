import { test, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { KEEP_DAYS, reasonToKeep, runningPrograms } from "../src/keep.js";
import { clearTarget } from "../src/ops.js";
import { buildTargets } from "../src/targets.js";

const LATER = Date.now() + (KEEP_DAYS + 1) * 864e5;
let dir: string;
let program: ChildProcess;
const at = (...parts: string[]) => path.join(dir, ...parts);
const put = async (...parts: string[]) => {
  await fs.mkdir(path.dirname(at(...parts)), { recursive: true });
  await fs.writeFile(at(...parts), Buffer.alloc(1000));
};
const target = (mixed: boolean) => ({ id: "test", label: "test", paths: [dir], risk: "safe" as const, clearable: true, notes: "", mixed });

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "diskscout-keep-"));
  await put("leftover", "deep", "setup.dll");
  await put("old.tmp");
  await put("edit", "deep", "Holiday.PRPROJ");
  await put("repo", ".git", "HEAD");
  await fs.mkdir(at("tool"));
  await fs.writeFile(at("tool", "run.mjs"), "console.log('up'); setInterval(() => {}, 1000);");
  program = spawn(process.execPath, [at("tool", "run.mjs")], { stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((r) => program.stdout!.once("data", r));
});

after(async () => {
  mock.timers.reset();
  program.kill();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test("recent files, project files and repositories are recognized", async () => {
  assert.match((await reasonToKeep(at("old.tmp")))!, /last 7 days/);
  assert.match((await reasonToKeep(at("leftover")))!, /last 7 days/);
  assert.equal(await reasonToKeep(at("old.tmp"), LATER), undefined);
  assert.equal(await reasonToKeep(at("leftover"), LATER), undefined);
  assert.match((await reasonToKeep(at("edit"), LATER))!, /project/);
  assert.match((await reasonToKeep(at("repo"), LATER))!, /git/);
});

test("a running program is found by its path, and similar names are not mixed up", async () => {
  const usedBy = await runningPrograms();
  assert.match(usedBy(at("tool"))!, /node/i);
  assert.equal(usedBy(at("too")), undefined);
  assert.equal(usedBy(at("leftover")), undefined);
});

test("a cache with a running program is not touched at all", async () => {
  const report = await clearTarget(target(false), false);
  assert.match(report.skipped[0], /in use by node/i);
  assert.equal(report.itemsRemoved, 0);
  assert.equal((await fs.readdir(dir)).length, 5);
});

test("clearing a temp folder removes old leftovers only", async () => {
  const fresh = await clearTarget(target(true), false);
  assert.equal(fresh.itemsRemoved, 0, "everything is new, so nothing may go");
  assert.equal(fresh.kept.length, 5);

  mock.timers.enable({ apis: ["Date"], now: LATER });
  const dry = await clearTarget(target(true), true);
  assert.equal(dry.removable, 2000);
  assert.equal((await fs.readdir(dir)).length, 5);
  const real = await clearTarget(target(true), false);
  assert.equal(real.itemsRemoved, 2);
  assert.equal(real.freed, 2000);
  assert.deepEqual((await fs.readdir(dir)).sort(), ["edit", "repo", "tool"]);
});

test("temp folders are checked item by item, and tools installed by npx are never a target", async () => {
  const home = at("home");
  const local = path.join(home, "AppData", "Local");
  for (const d of ["Temp", path.join("npm-cache", "_cacache"), path.join("npm-cache", "_npx")]) await fs.mkdir(path.join(local, d), { recursive: true });
  if (process.platform !== "win32") return;
  const targets = await buildTargets({ platform: "win32", home, env: { LOCALAPPDATA: local, APPDATA: path.join(home, "none"), SystemRoot: path.join(home, "none") } });
  assert.equal(targets.find((t) => t.id === "user-temp")?.mixed, true);
  assert.deepEqual(targets.find((t) => t.id === "npm-cache")?.paths, [path.join(local, "npm-cache", "_cacache")]);
});
