import { test } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { formatBytes, pct } from "../src/format.js";
import { checkPathAllowed, type GuardEnv } from "../src/guard.js";
import { ScanJob, findNode, measure, updateScan } from "../src/scanner.js";
import { checkRealPath } from "../src/ops.js";

const win: GuardEnv = { platform: "win32", systemDrive: "C:", home: "C:\\Users\\me" };

test("formatBytes uses 1024 steps", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(1024), "1.00 KB");
  assert.equal(formatBytes(475.73 * 1024 ** 3), "476 GB");
  assert.equal(pct(1, 4), 25);
});

test("guard refuses system and root locations on Windows", () => {
  const refused = [
    "C:\\",
    "C:\\Windows",
    "C:\\Windows\\System32\\drivers",
    "C:\\Program Files\\Git",
    "C:\\Users",
    "C:\\Users\\me",
    "C:\\Users\\me\\Documents",
    "C:\\Users\\me\\AppData\\Local",
    "C:\\Users\\Me\\DOCUMENTS\\",
    "C:\\$Recycle.Bin",
    "D:\\$RECYCLE.BIN\\S-1-5",
    "E:\\System Volume Information",
    "\\\\?\\C:\\Windows",
    "\\\\.\\C:\\Windows",
    "C:/Windows/System32",
    "C:\\Users\\me\\OneDrive\\Documents",
    "C:\\pagefile.sys",
    "relative\\path",
    "C:\\Users\\me\\Downloads\\*.zip",
  ];
  for (const p of refused) assert.equal(checkPathAllowed(p, win).ok, false, `should refuse ${p}`);
});

test("guard refuses folders that contain protected ones", () => {
  assert.equal(checkPathAllowed("D:\\", win).ok, false);
  assert.equal(checkPathAllowed("C:\\Users\\me\\AppData", win).ok, false);
});

test("guard allows normal user content and the temp exceptions", () => {
  const allowed = [
    "C:\\Users\\me\\Downloads\\old-installer.exe",
    "C:\\Users\\me\\Videos\\render-01.mp4",
    "C:\\Users\\me\\AppData\\Local\\Temp\\junk.tmp",
    "C:\\Windows\\Temp",
    "C:\\Windows\\SoftwareDistribution\\Download\\abc",
    "D:\\Backups\\old",
  ];
  for (const p of allowed) assert.equal(checkPathAllowed(p, win).ok, true, `should allow ${p}`);
});

test("guard on posix", () => {
  const posix: GuardEnv = { platform: "linux", systemDrive: "", home: "/home/me" };
  assert.equal(checkPathAllowed("/", posix).ok, false);
  assert.equal(checkPathAllowed("/etc/passwd", posix).ok, false);
  assert.equal(checkPathAllowed("/home/me", posix).ok, false);
  assert.equal(checkPathAllowed("/home/me/Documents", posix).ok, false);
  assert.equal(checkPathAllowed("/home/me/old/stuff.iso", posix).ok, true);
});

test("scanner totals sizes, tracks big files, skips symlinks", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "diskscout-"));
  await fs.mkdir(path.join(root, "a", "b"), { recursive: true });
  await fs.mkdir(path.join(root, "c"));
  await fs.writeFile(path.join(root, "top.txt"), Buffer.alloc(100));
  await fs.writeFile(path.join(root, "a", "one.iso"), Buffer.alloc(5000));
  await fs.writeFile(path.join(root, "a", "b", "two.bin"), Buffer.alloc(3000));
  await fs.writeFile(path.join(root, "c", "three.log"), Buffer.alloc(10));
  await fs.symlink(path.join(root, "a"), path.join(root, "c", "loop"), "junction");

  const job = new ScanJob([root]);
  await job.promise;
  assert.equal(job.status, "done");
  assert.equal(job.tree.size, 8110);
  assert.equal(job.tree.files, 4);
  assert.equal(job.tree.dirs, 3);
  assert.equal(job.skippedLinks, 1);
  assert.equal(job.topFiles[0].size, 5000);
  assert.equal(findNode(job, path.join(root, "a"))?.size, 8000);
  assert.equal(findNode(job, path.join(root, "a", "b"))?.size, 3000);
  assert.equal(findNode(job, path.join(root, "nope")), null);
  assert.equal(job.types.get(".iso"), 5000);
  await fs.rm(root, { recursive: true, force: true });
});

test("scanner reports a missing root as an error", async () => {
  const job = new ScanJob([path.join(os.tmpdir(), "diskscout-does-not-exist")]);
  await job.promise;
  assert.equal(job.status, "error");
});

test("guard sees through short names and linked parents", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "diskscout-guard-"));
  await fs.symlink(path.dirname(os.homedir()), path.join(dir, "link"), "junction");
  assert.equal((await checkRealPath(path.join(dir, "link", path.basename(os.homedir())))).ok, false);
  assert.equal((await checkRealPath(path.join(dir, "missing"))).ok, false);
  assert.equal((await checkRealPath(dir)).ok, true);
  if (process.platform === "win32") for (const p of ["C:\\PROGRA~1", "C:\\Windows.", "C:\\Windows "]) assert.equal((await checkRealPath(p)).ok, false, p);
  await fs.rm(path.join(dir, "link"));
  await fs.rm(dir, { recursive: true });
});

test("both engines agree on odd names, empty folders and dates", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "diskscout-odd-"));
  const deep = path.join(root, "a".repeat(120), "b".repeat(120), "c".repeat(60));
  await fs.mkdir(deep, { recursive: true });
  await fs.mkdir(path.join(root, "empty"));
  await fs.writeFile(path.join(deep, "tést 日本 (1).BIN"), Buffer.alloc(700));
  await fs.writeFile(path.join(root, ".hidden"), Buffer.alloc(30));
  await fs.writeFile(path.join(root, "zero.txt"), "");
  const plain = (n: any): any => [n.name, n.size, n.files, n.dirs, n.children.map(plain).sort((a: any, b: any) => (a[0] < b[0] ? -1 : 1))];
  const [fast, slow] = [new ScanJob([root], { engine: "native" }), new ScanJob([root], { engine: "node" })];
  await Promise.all([fast.promise, slow.promise]);
  if (process.platform === "win32") assert.equal(fast.engine, "native", fast.engineNote ?? "");
  assert.deepEqual(plain(fast.tree), plain(slow.tree));
  assert.deepEqual([...fast.types].sort(), [...slow.types].sort());
  assert.deepEqual(fast.topFiles.map((f) => f.path), slow.topFiles.map((f) => f.path));
  assert.ok(Math.abs(fast.topFiles[0].mtimeMs - slow.topFiles[0].mtimeMs) < 2);
  await fs.rm(root, { recursive: true, force: true });
});

test("measure sizes files and folders together, missing paths count as 0", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "diskscout-measure-"));
  await fs.mkdir(path.join(root, "a"));
  await fs.mkdir(path.join(root, "b"));
  await fs.writeFile(path.join(root, "a", "x"), Buffer.alloc(10));
  await fs.writeFile(path.join(root, "f"), Buffer.alloc(7));
  const m = await measure([path.join(root, "a"), path.join(root, "b"), path.join(root, "f"), path.join(root, "gone")]);
  assert.deepEqual([...["a", "b", "f", "gone"].map((n) => m.get(path.join(root, n))?.size)], [10, 0, 7, 0]);
  await fs.rm(root, { recursive: true, force: true });
});

test("updateScan keeps totals right after removing and emptying", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "diskscout-update-"));
  await fs.mkdir(path.join(root, "a", "b"), { recursive: true });
  await fs.mkdir(path.join(root, "c"));
  await fs.writeFile(path.join(root, "a", "one"), Buffer.alloc(100));
  await fs.writeFile(path.join(root, "a", "b", "two"), Buffer.alloc(50));
  await fs.writeFile(path.join(root, "c", "three"), Buffer.alloc(20));
  const job = new ScanJob([root], { engine: "node" });
  await job.promise;
  const totals = () => [job.tree.size, job.tree.files, job.tree.dirs, job.topFiles.length];
  assert.deepEqual(totals(), [170, 3, 3, 3]);
  updateScan(job, path.join(root, "a", "one"));
  assert.deepEqual(totals(), [70, 2, 3, 2]);
  updateScan(job, path.join(root, "a", "b"));
  assert.deepEqual(totals(), [20, 1, 2, 1]);
  updateScan(job, path.join(root, "c"), 5);
  assert.deepEqual(totals(), [5, 0, 2, 0]);
  assert.equal(findNode(job, path.join(root, "c"))?.size, 5);
  await fs.rm(root, { recursive: true, force: true });
});

test("clearTarget empties contents but keeps the folder, and dry run changes nothing", async () => {
  const { clearTarget } = await import("../src/ops.js");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "diskscout-clear-"));
  await fs.mkdir(path.join(dir, "sub"));
  await fs.writeFile(path.join(dir, "a.tmp"), Buffer.alloc(2048));
  await fs.writeFile(path.join(dir, "sub", "b.tmp"), Buffer.alloc(1024));
  const target = { id: "test", label: "test", paths: [dir], risk: "safe" as const, clearable: true, notes: "" };

  const dry = await clearTarget(target, true);
  assert.equal(dry.before, 3072);
  assert.equal(dry.freed, 0);
  assert.equal((await fs.readdir(dir)).length, 2);

  const real = await clearTarget(target, false);
  assert.equal(real.freed, 3072);
  assert.equal((await fs.readdir(dir)).length, 0);
  await fs.rm(dir, { recursive: true, force: true });
});

test("clearTarget refuses protected paths", async () => {
  const { clearTarget } = await import("../src/ops.js");
  const report = await clearTarget({ id: "bad", label: "bad", paths: [os.homedir()], risk: "safe", clearable: true, notes: "" }, false);
  assert.equal(report.itemsRemoved, 0);
  assert.equal(report.skipped.length, 1);
});
