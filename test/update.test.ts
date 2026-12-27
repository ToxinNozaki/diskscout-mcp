import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { isNewer, newerVersion, update } from "../src/update.js";

const ENTRY = path.join(import.meta.dirname, "..", "..", "dist", "src", "index.js");
const FAR = "99.0.0";
const real = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
let home: string;
let server: http.Server;
let base: string;
let drops = 0;
let release: { version: string; code: string; status?: number };
const app = (...parts: string[]) => path.join(home, ".diskscout", "app", ...parts);
const says = (version: string) => `console.log(${JSON.stringify(version)})`;
const nextCheck = () => fs.rm(app("last-check"), { force: true });
const start = async (env: Record<string, string> = {}) => {
  // Standard input is closed right away, so a real server stops by itself.
  const run = promisify(execFile)(process.execPath, [ENTRY], { env: { ...process.env, ...env } });
  run.child.stdin?.end();
  return run;
};

before(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), "diskscout-update-"));
  process.env.HOME = process.env.USERPROFILE = home;
  server = http.createServer((req, res) => {
    if (drops-- > 0) return void req.socket.destroy();
    if (req.url === "/latest") res.writeHead(302, { location: `${base}/tag/v${release.version}` }).end();
    else if (req.url === `/download/v${release.version}/update.json`) res.writeHead(release.status ?? 200).end(JSON.stringify({ "index.js": release.code, "scan.cs": "" }));
    else res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server.close();
  Object.assign(process.env, real);
  await fs.rm(home, { recursive: true, force: true });
});

test("versions compare by number", () => {
  assert.equal(isNewer("0.10.0", "0.9.9"), true);
  assert.equal(isNewer("1.0.0", "1.0.0"), false);
  assert.equal(isNewer("0.3.0", "1.0.0"), false);
});

test("an older or equal release is ignored, and checks are spaced out", async () => {
  release = { version: "1.0.0", code: says("1.0.0") };
  assert.equal(await update("1.0.0", base), undefined);
  release = { version: "1.0.1", code: says("1.0.1") };
  assert.equal(await update("1.0.0", base), undefined, "checked again too soon");
  assert.equal(newerVersion("1.0.0"), undefined);
});

test("broken, mislabeled and missing downloads are rejected and leave nothing behind", async () => {
  for (const bad of [{ version: FAR, code: "syntax error(" }, { version: FAR, code: says("1.2.3") }, { version: FAR, code: says(FAR), status: 500 }]) {
    await nextCheck();
    release = bad;
    await assert.rejects(update("1.0.0", base));
    assert.deepEqual(await fs.readdir(app()), ["last-check"]);
  }
});

test("dropped connections are retried, and being offline does not use up the check", async () => {
  await nextCheck();
  release = { version: "1.0.0", code: "" };
  drops = 2;
  assert.equal(await update("1.0.0", base), undefined);
  assert.deepEqual(await fs.readdir(app()), ["last-check"]);
  await nextCheck();
  drops = 3;
  await assert.rejects(update("1.0.0", base));
  assert.deepEqual(await fs.readdir(app()), []);
});

test("a good release is installed and used from the next start, unless updates are off", async () => {
  await nextCheck();
  release = { version: FAR, code: says(FAR) };
  assert.equal(await update("1.0.0", base), FAR);
  assert.equal((await start()).stdout.trim(), FAR);
  assert.match((await start({ DISKSCOUT_UPDATE: "off" })).stderr, /ready on stdio/);
});

test("if an installed update breaks later, the original version starts instead", async () => {
  await fs.writeFile(app(FAR, "index.js"), "throw new Error('broken')");
  const { stderr } = await start();
  assert.match(stderr, /could not start/);
  assert.match(stderr, /ready on stdio/);
});
