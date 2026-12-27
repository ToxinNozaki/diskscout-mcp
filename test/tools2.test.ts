import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

let client: Client;
let root: string;
let fakeHome: string;
const text = (r: any) => r.content[0].text as string;
const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args }) as Promise<any>;

const connect = async (env: Record<string, string> = {}) => {
  const c = new Client({ name: "test", version: "0.0.0" });
  await c.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [path.join(import.meta.dirname, "..", "..", "dist", "src", "index.js")],
      env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome, DISKSCOUT_UPDATE: "off", ...env } as Record<string, string>,
    })
  );
  return c;
};

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "diskscout-t2-"));
  fakeHome = await fs.mkdtemp(path.join(os.tmpdir(), "diskscout-home-"));
  const big = Buffer.alloc(3 * 1024 * 1024, 7);
  await fs.mkdir(path.join(root, "proj", "node_modules", "pkg"), { recursive: true });
  await fs.mkdir(path.join(root, "proj", "src"), { recursive: true });
  await fs.mkdir(path.join(root, "other", "Cache"), { recursive: true });
  await fs.writeFile(path.join(root, "proj", "node_modules", "pkg", "blob.bin"), Buffer.alloc(4 * 1024 * 1024, 1));
  await fs.writeFile(path.join(root, "proj", "src", "index.ts"), "x");
  await fs.writeFile(path.join(root, "other", "Cache", "c.bin"), Buffer.alloc(2 * 1024 * 1024, 2));
  await fs.writeFile(path.join(root, "dup-a.iso"), big);
  await fs.writeFile(path.join(root, "other", "dup-b.iso"), big);
  await fs.link(path.join(root, "dup-a.iso"), path.join(root, "hardlink.iso"));
  await fs.writeFile(path.join(root, "same-size-different.iso"), Buffer.alloc(3 * 1024 * 1024, 9));
  for (const crate of ["crate", "not-a-crate"]) {
    await fs.mkdir(path.join(root, crate, "target"), { recursive: true });
    await fs.writeFile(path.join(root, crate, "target", "out.bin"), Buffer.alloc(1536 * 1024, crate.length));
  }
  await fs.writeFile(path.join(root, "crate", "Cargo.toml"), "[package]");
  await fs.writeFile(path.join(root, "proj", "package.json"), "{}");
  for (const app of [["AppData", "tool"], [".vscode", "ext"], ["no-package-json"]]) {
    await fs.mkdir(path.join(root, ...app, "node_modules"), { recursive: true });
    await fs.writeFile(path.join(root, ...app, "node_modules", "app.bin"), Buffer.alloc(1200 * 1024, app.join("").length));
    if (app.length > 1) await fs.writeFile(path.join(root, ...app, "package.json"), "{}");
  }
  const old = new Date(Date.now() - 200 * 86400000);
  await fs.utimes(path.join(root, "proj", "node_modules"), old, old);

  client = await connect();
  await call("scan_folder", { path: root });
});

after(async () => {
  await client.close();
  await fs.rm(root, { recursive: true, force: true });
  await fs.rm(fakeHome, { recursive: true, force: true });
});

test("find_dev_artifacts finds node_modules and reports age", async () => {
  const r = await call("find_dev_artifacts", { path: root, min_size_mb: 1 });
  assert.deepEqual(r.structuredContent.folders.map((f: any) => path.relative(root, f.path)), [path.join("proj", "node_modules"), path.join("crate", "target")]);
  assert.ok(r.structuredContent.folders[0].days_since_modified >= 199);
  assert.match(r.structuredContent.folders[0].restore_with, /install/);
  const none = await call("find_dev_artifacts", { path: root, min_size_mb: 1, older_than_days: 400 });
  assert.equal(none.structuredContent.folders.length, 0);
});

test("find_folders matches names with wildcards, case insensitively", async () => {
  const r = await call("find_folders", { names: ["cac*"], path: root });
  assert.equal(r.structuredContent.folders.length, 1);
  assert.equal(path.basename(r.structuredContent.folders[0].path), "Cache");
});

test("find_duplicates finds identical content and ignores same size different content", async () => {
  const r = await call("find_duplicates", { path: root, min_size_mb: 1 });
  assert.equal(r.structuredContent.groups.length, 1);
  const g = r.structuredContent.groups[0];
  assert.equal(g.copies, 2);
  // dup-a.iso and hardlink.iso are the same file on disk, so only one of them may be listed.
  assert.ok(g.files.some((f: string) => path.basename(f) === "dup-b.iso"));
  assert.equal(g.wasted_bytes, 3 * 1024 * 1024);
});

test("snapshots: save, list, change something, compare", async () => {
  const none = await call("compare_snapshot", {});
  assert.match(text(none), /No snapshots/);
  const saved = await call("save_snapshot", { path: root, name: "t2 snap" });
  assert.equal(saved.structuredContent.name, "t2-snap");
  const listed = await call("compare_snapshot", {});
  assert.equal(listed.structuredContent.snapshots.length, 1);

  await fs.writeFile(path.join(root, "other", "grown.bin"), Buffer.alloc(6 * 1024 * 1024, 3));
  await call("scan_folder", { path: root, rescan: true });
  const cmp = await call("compare_snapshot", { name: "t2-snap", min_change_mb: 1 });
  assert.ok(cmp.structuredContent.total_change_bytes >= 6 * 1024 * 1024);
  assert.ok(cmp.structuredContent.grew.some((g: any) => path.basename(g.path) === "other"));
  const missing = await call("compare_snapshot", { name: "nope" });
  assert.equal(missing.isError, true);
});

test("scan_status lists scans and can cancel", async () => {
  const s = await call("scan_status");
  assert.ok(s.structuredContent.scans.length >= 1);
  assert.equal(s.structuredContent.scans[0].status, "done");
  const bad = await call("scan_status", { cancel_path: root });
  assert.equal(bad.isError, true);
});

test("a new server answers from the saved scan, unless saving is off", async () => {
  const next = await connect();
  const r: any = await next.callTool({ name: "top_folders", arguments: { path: path.join(root, "proj") } });
  assert.equal(path.basename(r.structuredContent.folders[0].path), "node_modules");
  await next.close();
  const off = await connect({ DISKSCOUT_CACHE: "off" });
  assert.equal(((await off.callTool({ name: "top_folders", arguments: { path: root } })) as any).isError, true);
  await off.close();
});

test("create_report writes one offline page and escapes file names", async () => {
  const r = await call("create_report", { path: root });
  const html = await fs.readFile(r.structuredContent.file, "utf8");
  assert.ok(html.includes("node_modules"));
  assert.equal(html.match(/<\/script>/g)?.length, 1);
  assert.ok(!/https?:\/\//.test(html));
});

test("moving to the Recycle Bin updates the scan", { skip: process.platform !== "win32" }, async () => {
  const victim = path.join(root, "other", "grown.bin");
  const before = (await call("top_folders", { path: root })).structuredContent.total_bytes;
  const r = await call("move_to_recycle_bin", { paths: [victim], dry_run: false });
  assert.equal(r.structuredContent.results[0].ok, true, text(r));
  await assert.rejects(fs.access(victim));
  assert.equal((await call("top_folders", { path: root })).structuredContent.total_bytes, before - 6 * 1024 * 1024);
});

test("recycle bin tools are refused off Windows", async () => {
  if (process.platform === "win32") return;
  assert.equal((await call("recycle_bin_info")).isError, true);
  assert.equal((await call("empty_recycle_bin", { dry_run: false })).isError, true);
});
