// Builds the two install files for a release into out/: an npm tarball and a Claude Desktop extension.
import { execSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const run = (cmd) => execSync(cmd, { stdio: "inherit" });

rmSync("out", { recursive: true, force: true });
mkdirSync("out/bundle", { recursive: true });
run("npm pack --pack-destination out");
renameSync(`out/${pkg.name}-${pkg.version}.tgz`, `out/${pkg.name}.tgz`);

// What installed copies download to update themselves, see src/update.ts.
writeFileSync("out/update.json", JSON.stringify(Object.fromEntries(["index.js", "scan.cs"].map((f) => [f, readFileSync(`dist/src/${f}`, "utf8")]))));

cpSync("dist/src", "out/bundle/server", { recursive: true });
// Tells Node that server/index.js is an ES module.
writeFileSync("out/bundle/package.json", JSON.stringify({ name: pkg.name, version: pkg.version, type: "module" }));
cpSync("docs/icon.png", "out/bundle/icon.png");
cpSync("LICENSE", "out/bundle/LICENSE");
writeFileSync(
  "out/bundle/manifest.json",
  JSON.stringify(
    {
      manifest_version: "0.3",
      name: pkg.name,
      display_name: "DiskScout",
      version: pkg.version,
      description: pkg.description,
      author: { name: "ToxinNozaki", url: "https://github.com/ToxinNozaki" },
      repository: { type: "git", url: "https://github.com/ToxinNozaki/diskscout-mcp.git" },
      homepage: pkg.homepage,
      support: pkg.bugs.url,
      icon: "icon.png",
      server: { type: "node", entry_point: "server/index.js", mcp_config: { command: "node", args: ["${__dirname}/server/index.js"] } },
      tools_generated: true,
      keywords: pkg.keywords,
      license: pkg.license,
      compatibility: { platforms: ["win32", "darwin", "linux"], runtimes: { node: pkg.engines.node } },
    },
    null,
    2
  )
);
run(`npx -y @anthropic-ai/mcpb pack out/bundle out/${pkg.name}.mcpb`);
rmSync("out/bundle", { recursive: true });
