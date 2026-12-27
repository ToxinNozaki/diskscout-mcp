#!/usr/bin/env node
import "./boot.js";
import { newerVersion, update, updatesOn } from "./update.js";

/** Filled in from package.json by scripts/build.mjs. */
declare const VERSION: string;

async function main(): Promise<void> {
  if (process.argv.includes("--version")) return console.log(VERSION);
  const newer = updatesOn() ? newerVersion(VERSION) : undefined;
  if (newer) {
    try {
      await import(newer);
      return;
    } catch (err) {
      console.error(`The downloaded update could not start, using ${VERSION}: ${(err as Error).message}`);
    }
  }
  const { startServer } = await import("./server.js");
  await startServer(VERSION);
  if (!updatesOn()) return;
  try {
    const version = await update(VERSION);
    if (version) console.error(`diskscout-mcp ${version} was downloaded and will be used from the next start.`);
  } catch (err) {
    console.error(`Could not check for updates: ${(err as Error).message}`);
  }
}

await main();
