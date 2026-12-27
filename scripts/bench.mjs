// Compare scan engines on a folder. Run npm test first, then: node scripts/bench.mjs C:\Users\me
import { ScanJob } from "../.test/src/scanner.js";
import { formatBytes } from "../.test/src/format.js";
import "../.test/src/boot.js";

const target = process.argv[2];
if (!target) {
  console.error("Usage: node scripts/bench.mjs <folder>");
  process.exit(1);
}
for (const engine of ["node", "auto"]) {
  const job = new ScanJob([target], { engine });
  await job.promise;
  const secs = (job.durationMs / 1000).toFixed(1);
  console.log(`${engine.padEnd(5)} -> engine ${job.engine.padEnd(8)} ${secs.padStart(7)}s  ${job.filesSeen.toLocaleString().padStart(10)} files  ${Math.round(job.filesSeen / secs).toLocaleString().padStart(9)}/s  ${formatBytes(job.tree.size)}${job.engineNote ? "  note: " + job.engineNote : ""}`);
}
