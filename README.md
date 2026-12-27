# diskscout-mcp

[![CI](https://github.com/ToxinNozaki/diskscout-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/ToxinNozaki/diskscout-mcp/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/ToxinNozaki/diskscout-mcp)](https://github.com/ToxinNozaki/diskscout-mcp/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Ask your AI assistant "why is my drive full?" and get a real answer, then clean it up together, safely.**

diskscout-mcp is a small [MCP](https://modelcontextprotocol.io) server that scans your drives, shows what is using the space, and clears caches or moves files to the Recycle Bin when you say so. It works with Claude Desktop, Claude Code and any other MCP client. Everything runs on your computer. The server never uploads anything, and only contacts GitHub to look for [updates](#updates).

[![Demo: someone asks why their C drive is full, diskscout scans it, opens the biggest folder on a map, finds 14.2 GB of caches and clears them after a yes](docs/demo.webp)](https://toxinnozaki.github.io/diskscout-mcp/#demo)

*Click it for the version with sound. The folders are made up. The scan is a real one, sped up: 2,166,495 files in 44.7 seconds.*

> **You:** My C drive is almost full. Find out why and help me fix it.
>
> **Claude:** C: is 96% full with 18 GB free. The biggest folders are AppData (84 GB), VirtualBox VMs (61 GB) and .gradle (22 GB). 14.2 GB of caches are safe to clear. Want me to start with the browser and npm caches?

*(Example conversation with made up numbers.)*

## Install

### Claude Desktop: one click

1. Download [**diskscout-mcp.mcpb**](https://github.com/ToxinNozaki/diskscout-mcp/releases/latest/download/diskscout-mcp.mcpb).
2. Double click it, or drag it into Claude Desktop under **Settings > Extensions**.
3. Click **Install**.

You do not need Node.js or a terminal for this.

### Claude Code: one command

Needs [Node.js 22 or newer](https://nodejs.org).

```bash
claude mcp add --scope user diskscout -- npx -y https://github.com/ToxinNozaki/diskscout-mcp/releases/latest/download/diskscout-mcp.tgz
```

### Any other MCP client

```json
{
  "mcpServers": {
    "diskscout": {
      "command": "npx",
      "args": ["-y", "https://github.com/ToxinNozaki/diskscout-mcp/releases/latest/download/diskscout-mcp.tgz"]
    }
  }
}
```

If your client cannot start `npx` on Windows, use `"command": "cmd"` and put `"/c", "npx"` in front of the arguments.

Then ask: *"Scan my C drive and tell me what is using the most space."*

<details>
<summary>Build it from source instead</summary>

```bash
git clone https://github.com/ToxinNozaki/diskscout-mcp.git
cd diskscout-mcp
npm install                # also builds the server
npm prune --omit=dev       # optional, removes the build tools again
```

Point your client at `node` with the full path to `dist/src/index.js`.

</details>

## What it does

- **Scans fast.** See [Speed](#speed) for measurements.
- **Shows what is big:** folders and files, with filters for type, age and size.
- **Draws a map.** `create_report` saves a clickable treemap as one offline web page (picture below).
- **Finds the usual suspects:** `node_modules` and other rebuildable folders, duplicate files, and any folder by name.
- **Knows where junk lives:** temp files, browser caches, package caches, shader caches, crash dumps and more, each with a risk level.
- **Tracks change.** Save a snapshot, scan again later, and see which folders grew.
- **Knows about the cloud.** OneDrive files that are online only are counted separately, because they take no space on your disk.
- **Remembers.** Scans survive a restart, and removed items disappear from the results without a rescan.
- **Keeps itself up to date** with the releases here on GitHub.
- **Is careful.** Every removal is a dry run first, protected folders are refused, and each real change is logged.

It has <!-- tool-count:start -->16<!-- tool-count:end --> tools. Windows gets everything. On macOS and Linux the scanning tools work, the cleanup list is shorter, and there is no Recycle Bin support.

![Report page with colored boxes, one per folder, sized by how much space they use](docs/report.png)

*(Example data.)*

## Tools

<!-- tools:start -->
| Tool | What it does | Changes files |
|---|---|---|
| [`list_drives`](#list_drives) | List drives | No |
| [`scan_folder`](#scan_folder) | Scan a folder or drive | No |
| [`top_folders`](#top_folders) | Biggest folders | No |
| [`top_files`](#top_files) | Biggest files | No |
| [`cleanup_candidates`](#cleanup_candidates) | Known cleanup targets | No |
| [`clear_cleanup_target`](#clear_cleanup_target) | Clear a cleanup target | Yes, dry run by default |
| [`move_to_recycle_bin`](#move_to_recycle_bin) | Move to Recycle Bin | Yes, dry run by default |
| [`find_dev_artifacts`](#find_dev_artifacts) | Find developer build folders | No |
| [`find_folders`](#find_folders) | Find folders by name | No |
| [`find_duplicates`](#find_duplicates) | Find duplicate files | No |
| [`save_snapshot`](#save_snapshot) | Save a snapshot | No |
| [`compare_snapshot`](#compare_snapshot) | Compare against a snapshot | No |
| [`create_report`](#create_report) | Create a visual report | No |
| [`recycle_bin_info`](#recycle_bin_info) | Recycle Bin size | No |
| [`empty_recycle_bin`](#empty_recycle_bin) | Empty the Recycle Bin | Yes, dry run by default |
| [`scan_status`](#scan_status) | Scan status | No |

### `list_drives`

Show every drive with total, used and free space. Start here to see which drive is filling up.

No parameters.

### `scan_folder`

Scan a folder or whole drive and show what is biggest in it. The result is remembered, so the other tools answer instantly. A whole drive usually takes under a minute on an SSD. The call waits up to wait_seconds, then reports progress. Call it again with the same path to keep waiting. A scan from the last hour is reused. Read only.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `path` | string | required | Folder or drive to scan, for example C:\ or C:\Users\me\AppData. Use ~ for the home folder. |
| `wait_seconds` | integer | `30` | How long to wait for the scan before returning progress. 0 starts the scan and returns immediately. |
| `rescan` | boolean | `false` | Scan again even if there is a recent result. |
| `engine` | string | `"auto"` | auto picks the fastest engine that works. Use node to double check if results look wrong. |

### `top_folders`

List the biggest folders inside a scanned path, largest first, with each folder's share of the total. Needs a finished scan that covers the path. Read only.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `path` | string | required | Folder to look inside. Must be inside a scanned location. |
| `depth` | integer | `1` | How many levels down to include. 1 lists direct sub folders only. |
| `limit` | integer | `25` | Maximum rows to return. |
| `min_size_mb` | number | `0` | Hide folders smaller than this many MB. |

### `top_files`

List the largest files in a scanned path, optionally filtered by extension, age or minimum size. Only the 5000 largest files of each scan are kept, so small file filters may return fewer rows than asked. Needs a finished scan. Read only.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `path` | string | optional | Limit to files below this folder. Defaults to the most recent scan. |
| `limit` | integer | `25` | Maximum rows to return. |
| `extensions` | string[] | optional | Only these file types, for example [".iso", ".zip"]. |
| `older_than_days` | number | optional | Only files not modified for at least this many days. |
| `min_size_mb` | number | `0` | Hide files smaller than this many MB. |

### `cleanup_candidates`

Measure well known places that are normally safe to clear: temp folders, browser and package manager caches, crash dumps and similar. Each result has a risk level (safe, caution, review, system) and an id. Items marked clearable can be emptied with clear_cleanup_target. Does not need a scan. Read only.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `min_size_mb` | number | `50` | Hide targets smaller than this many MB. |

### `clear_cleanup_target`

Permanently delete the contents of one clearable target from cleanup_candidates, for example npm-cache. The folders are kept, only what is inside is removed. Files in use are skipped, and a cache that a running program was started from is refused. In temp folders, anything changed in the last 7 days and anything with project or office files is kept. Defaults to a dry run that only reports what would happen. Only ids from cleanup_candidates are accepted.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `id` | string | required | Target id from cleanup_candidates, for example user-temp. |
| `dry_run` | boolean | `true` | When true nothing is deleted. Set to false only after the user agreed. |

### `move_to_recycle_bin`

Send specific files or folders to the Windows Recycle Bin. Windows only. System folders, drive roots and standard user folders are refused. Defaults to a dry run. Space is only freed after the Recycle Bin is emptied, and Windows may delete items larger than the Recycle Bin limit permanently, so check sizes first.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `paths` | string[] | required | Exact absolute paths of files or folders. No wildcards. |
| `dry_run` | boolean | `true` | When true nothing is moved. Set to false only after the user agreed to this exact list. |

### `find_dev_artifacts`

Find folders that projects can rebuild: node_modules, Python virtual environments and caches, Rust target folders, Gradle, Next.js and similar build caches. Folders that belong to installed programs are left out. Shows size, how long since each was touched and how to restore it. Needs a finished scan. Read only. To remove one, use move_to_recycle_bin.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `path` | string | optional | Limit to this folder. Defaults to the most recent scan. |
| `min_size_mb` | number | `50` | Hide folders smaller than this many MB. |
| `older_than_days` | number | optional | Only folders not modified for at least this many days. |
| `limit` | integer | `40` | Maximum rows to return. |

### `find_folders`

Find folders by name anywhere in a scanned path, with sizes. Names are case insensitive and may use * and ? wildcards, for example ["cache*", "temp"]. Needs a finished scan. Read only.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `names` | string[] | required | Folder names or patterns to look for. |
| `path` | string | optional | Limit to this folder. Defaults to the most recent scan. |
| `min_size_mb` | number | `0` | Hide folders smaller than this many MB. |
| `older_than_days` | number | optional | Only folders not modified for at least this many days. |
| `limit` | integer | `30` | Maximum rows to return. |

### `find_duplicates`

Find identical large files among the biggest files of a scan. Files are grouped by size, then compared by content hash, so this reads file contents. Needs a finished scan. Windows and program folders are left out, and online only cloud files are skipped so nothing gets downloaded. Stops after about 40 seconds and says so. Read only. Review the groups before removing any copy.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `path` | string | optional | Limit to this folder. Defaults to the most recent scan. |
| `min_size_mb` | number | `10` | Ignore files smaller than this many MB. |
| `limit` | integer | `20` | Maximum duplicate groups to return. |

### `save_snapshot`

Save the folder sizes of a finished scan to disk so a later scan can be compared against it. Keeps folders of 10 MB or more, four levels deep. Stored in ~/.diskscout/snapshots. Writes one small file, never touches your data.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `path` | string | optional | Scanned folder to snapshot. Defaults to the most recent scan. |
| `name` | string | optional | Name for the snapshot. Defaults to the folder and the date. |

### `compare_snapshot`

Show which folders grew or shrank since a saved snapshot. Needs a fresh finished scan that covers the snapshot's folder. Call without a name to list saved snapshots. Read only.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `name` | string | optional | Snapshot name. Leave out to list snapshots. |
| `min_change_mb` | number | `50` | Hide changes smaller than this many MB. |
| `limit` | integer | `20` | Maximum rows per direction. |

### `create_report`

Turn a finished scan into a web page with a clickable map of what uses the space, plus the largest files. Saved in ~/.diskscout/reports as one offline HTML file that the user can open in any browser. It contains folder and file names, so tell the user to check it before sharing.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `path` | string | optional | Scanned folder to show. Defaults to the most recent scan. |

### `recycle_bin_info`

Show how many items are in the Windows Recycle Bin and roughly how much space they use. Windows only. Read only.

No parameters.

### `empty_recycle_bin`

Permanently empty the Windows Recycle Bin on all drives. Items cannot be recovered afterwards. Windows only. Defaults to a dry run that only reports what is in it. Set dry_run to false only after the user agreed.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `dry_run` | boolean | `true` | When true nothing is deleted. |

### `scan_status`

List the scans held in memory with their progress, speed and age. Optionally cancel a running scan. Read only apart from cancelling.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `cancel_path` | string | optional | Root path of a running scan to cancel. |
<!-- tools:end -->

This section is generated from the code by `npm run docs`, so it always matches what the server really offers.

## Speed

Measured on a Windows 11 PC with an NVMe SSD:

| What was scanned | Version 0.2.0 | Version 0.3.0 |
|---|---|---|
| AppData, 891,000 files | 64 s, 519 MB memory | **13.5 s, 191 MB memory** |
| Whole C: drive, 2.2 million files | not measured | **45 s** |

Your numbers depend on your drive and antivirus. Compare the engines yourself with `npm test`, then `node scripts/bench.mjs <folder>`.

On Windows a small helper ([`src/scan.cs`](src/scan.cs), about 170 readable lines) asks Windows for folder listings directly. The listings already contain sizes and dates, so no file is opened, and only totals are passed on. Windows PowerShell compiles it when a scan starts, so there is no extra program to trust or install. It only reads.

Small folders, macOS and Linux use a parallel scanner in Node.js. The same scanner takes over if PowerShell is blocked on your computer, and the scan result says so.

## Safety model

Cleanup is where a tool like this can do harm, so the rules are strict and enforced in code, not in prompts.

| Guarantee | How |
|---|---|
| Nothing changes without a deliberate second step | `move_to_recycle_bin` and `clear_cleanup_target` default to `dry_run: true`. |
| System locations are untouchable | Drive roots, `Windows`, `Program Files`, `$Recycle.Bin`, `System Volume Information`, the user profile folder and the standard user folders (Documents, Desktop, Downloads, Pictures, Music, Videos, AppData) are refused. A folder that contains a protected folder is refused too. |
| Tricks do not get around that | Paths are checked as written and again after Windows resolves them, so short names (`PROGRA~1`), device paths (`\\?\`) and links cannot hide a protected folder. |
| No wildcards, no relative paths | Only exact absolute paths are accepted. |
| Your files go to the Recycle Bin, not into the void | `move_to_recycle_bin` never deletes permanently. |
| Permanent deletion is limited to regenerating caches | `clear_cleanup_target` only accepts ids from a built in list (temp folders, caches). It empties contents and keeps the folders. System files and the Downloads folder are never clearable. |
| Work in temp folders is kept | Every item is checked first. Anything changed in the last 7 days, anything with project or office files or a git repository, and anything a running program uses stays. |
| Running tools keep working | A cache is refused while a program that was started from it is running. |
| Links are never followed | Symlinks and junctions are skipped, so a cleanup cannot escape into somewhere else. |
| Everything is logged | Real changes are appended to `~/.diskscout/actions.log` as JSON lines. |
| Emptying the Recycle Bin is deliberate | `empty_recycle_bin` is permanent, so it defaults to a dry run and needs `dry_run: false`. |
| File contents are read only for duplicates | Only `find_duplicates` opens files, to hash them. It skips online only cloud files, so nothing gets downloaded. |

Two things worth knowing about the Recycle Bin: moving files there does not free space until it is emptied, and Windows may delete items larger than the bin's limit permanently. The dry run shows sizes first so you can judge.

## Updates

diskscout updates itself, however you installed it. When it starts, and at most every 6 hours, it asks GitHub for the newest [release](https://github.com/ToxinNozaki/diskscout-mcp/releases). A newer one is downloaded in the background, test started, and used the next time your app starts diskscout. Your original install is not changed, and it takes over again if an update cannot start. Without internet nothing happens and everything keeps working.

This means that new code from this repository runs on your computer automatically. If you would rather update by hand, set the environment variable `DISKSCOUT_UPDATE=off`.

## What it stores

Everything stays in `.diskscout` in your home folder. You can delete it at any time.

| Folder or file | Contents |
|---|---|
| `scans` | The newest 6 scans, compressed, usable for 7 days. They contain folder and file names. Set the environment variable `DISKSCOUT_CACHE=off` to never save them. |
| `snapshots`, `reports` | Only what you ask for. |
| `app` | The newest 2 downloaded updates, about 0.5 MB each. |
| `actions.log` | One line for every real change, including updates. |

The answers your assistant gets include file and folder names, and those go to your AI provider like the rest of the chat.

## Good to know

- Sizes are the file sizes Windows shows. Space on disk can differ a little because of compression and rounding, and files with several hard links are counted once per link.
- Folders your account cannot read are listed as unreadable and their size is missing. Run your MCP client as administrator if you need them.
- Each scan keeps the <!-- top-files:start -->5000<!-- top-files:end --> largest files, so filters for small files can return fewer rows than you asked for.
- Moving files to the Recycle Bin frees space only after you empty it.

## Development

```bash
npm install
npm test          # build, then run all tests
npm run docs      # update the tool list in this file and on the website
```

| File | Purpose |
|---|---|
| `src/scanner.ts`, `src/native.ts`, `src/scan.cs` | Scanning |
| `src/store.ts` | Remembering scans |
| `src/index.ts`, `src/update.ts`, `src/server.ts` | Starting and updating |
| `src/tools.ts`, `src/extra-tools.ts`, `src/report.ts` | The tools |
| `src/guard.ts`, `src/ops.ts`, `src/targets.ts` | What may be removed, and how |

Pull requests are welcome, see [CONTRIBUTING.md](CONTRIBUTING.md). To uninstall, remove the extension or run `claude mcp remove diskscout`, then delete `.diskscout` from your home folder.

## License

[MIT](LICENSE)
