// Bundles the server and its dependencies into one small file, so installs need no node_modules.
import { build } from "esbuild";
import { copyFileSync, readFileSync, rmSync } from "node:fs";

// zod ships its error messages in about 50 languages. Only English is used here.
const englishOnly = {
  name: "english-only",
  setup: (b) => b.onLoad({ filter: /zod[\\/]v4[\\/]locales[\\/]index\.js$/ }, () => ({ contents: 'export { default as en } from "./en.js";' })),
};

rmSync("dist", { recursive: true, force: true });
await build({
  entryPoints: ["src/index.ts"],
  outfile: "dist/src/index.js",
  bundle: true,
  minify: true,
  platform: "node",
  target: "node22",
  format: "esm",
  legalComments: "none",
  define: { VERSION: JSON.stringify(JSON.parse(readFileSync("package.json", "utf8")).version) },
  plugins: [englishOnly],
  banner: { js: 'import{createRequire}from"node:module";const require=createRequire(import.meta.url);' },
});
copyFileSync("src/scan.cs", "dist/src/scan.cs");
