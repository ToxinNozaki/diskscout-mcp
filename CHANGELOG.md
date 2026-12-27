# Changelog

## 0.3.2

Safer cleanup. Please update.

- Clearing a temp folder now checks every item in it. Anything changed in the last 7 days, anything with project or office files or a git repository, and anything a running program uses is kept. Before, only files that were open at that moment were left alone.
- A cache is refused while a program that was started from it is running, for example a tool started with `uvx`.
- `npm-cache` only clears downloads. Tools installed by `npx` are kept.
- The dry run shows what would really be removed, and what is kept and why. Temp folders are now marked `caution`.

## 0.3.1

- Update checks survive a dropped connection: they are tried three times, and a check made while offline is repeated at the next start.
- Added a demo video.

## 0.3.0

Faster, smaller and easier to install.

- New Windows scan engine that reads folder listings directly. It replaces the robocopy engine, uses far less memory and leaves no temporary log files behind.
- One click install for Claude Desktop (`.mcpb`) and a one line install for other clients. The server is now a single bundled file with no runtime dependencies.
- Automatic updates from GitHub releases. Set `DISKSCOUT_UPDATE=off` to turn them off.
- New tool `create_report`: a clickable treemap as one offline web page.
- Scans are saved and keep working after a restart. Set `DISKSCOUT_CACHE=off` to turn that off.
- `scan_folder` lists the biggest folders and files right away, and reuses a scan only if it is less than an hour old.
- Online only cloud files are counted separately.
- Results stay right after a cleanup without a rescan.
- New cleanup targets: Firefox, graphics shader caches, error reports, pnpm, uv, Go, Playwright, AI models, Docker and WSL disks.
- Fixed: `find_duplicates` could make OneDrive download online only files, and reported hard links as wasted space.
- `find_dev_artifacts` also finds Rust `target` folders.
- `find_duplicates` leaves out Windows and program folders, whose files must stay where they are.
- Fixed: `find_dev_artifacts` listed folders that belong to installed programs, which must not be removed.
- Fixed: short names such as `PROGRA~1`, device paths and system folders on other drives could get past the protected folder check.
- Removed: `engine: "robocopy"`, and the `scan_id` and `files_per_second` fields.

## 0.2.0

Speed and eight new tools.

- Much faster scanning. New Windows engine based on robocopy list mode, run in parallel across folders, with a built in self test and automatic fallback. The standard engine was rewritten around a callback work queue and a larger thread pool.
- Scans now report their engine and files per second. `scan_folder` gained an `engine` option (`auto`, `node`, `robocopy`).
- New tools: `find_dev_artifacts`, `find_folders`, `find_duplicates`, `save_snapshot`, `compare_snapshot`, `recycle_bin_info`, `empty_recycle_bin`, `scan_status`.
- Each scan now keeps the 5000 largest files (was 2000).
- Tests for the new tools and a parser test for robocopy output.

## 0.1.0

First release.

- Tools: `list_drives`, `scan_folder`, `top_folders`, `top_files`, `cleanup_candidates`, `clear_cleanup_target`, `move_to_recycle_bin`
- Parallel scanner with progress reporting and in memory scan cache
- Protected path guard, dry run by default, JSON audit log
- Windows cleanup targets: temp, Windows Update cache, crash dumps, browser caches, npm, pip, Yarn, Bun, NuGet, Gradle, Cargo, Conda, Discord, VS Code, Adobe, Steam
