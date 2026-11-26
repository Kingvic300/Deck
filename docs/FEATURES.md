# Feature status

Statuses: **Not started** · **In progress** · **Implemented** (backend + frontend connected) ·
**Tested** (automated tests) · **Verified** (checked by hand on real hardware).
A feature is never marked done because its interface exists.

Last checked on Kali Linux 2026.3, kernel 7.1.5, XFCE, Intel i5-6300U laptop.

## Phase 1: Foundation

| Feature | Status | Notes |
| :-- | :-- | :-- |
| Tauri 2 + React + TypeScript + Vite + Tailwind | Verified | |
| Design tokens (color, type scale), dark/light/system theme, accent color | Verified | `src/styles.css` |
| Collapsible sidebar, module registry | Verified | `src/features/registry.ts` |
| Command palette (Ctrl+Space / Ctrl+K): modules, theme switch | Verified | File, package and process search in phase 9 |
| SQLite settings with migrations and validation | Tested | `database.rs`, `commands.rs` |
| Operation history | Tested | Settings → Permissions |
| Environment detection: distro, family, desktop, session, kernel, package managers, tools, capabilities | Verified | `environment.rs` |
| Signed auto-update (GitHub Releases) | Implemented | Needs the first release to verify |
| Release pipeline, download page | Implemented | Needs the GitHub repository |

## Dashboard

| Feature | Status | Notes |
| :-- | :-- | :-- |
| CPU usage, per thread, frequency, governor, load, temperature, PSI | Verified | |
| Memory used/available/cache, swap, PSI | Verified | used = total − available, like `free` |
| Filesystems with free space | Verified | Skips tmpfs, squashfs, overlay, snap and docker mounts |
| Disk throughput, busy %, average latency | Tested | `/proc/diskstats` parser tests |
| Network rates and totals per interface | Verified | Idle virtual interfaces hidden |
| Temperatures and fans (hwmon, thermal zone fallback) | Verified | |
| Battery charge, power, health, cycles | Verified | Cycles not reported by every battery |
| Rearrange, resize, hide widgets | Verified | |
| Configurable interval, pause when hidden | Verified | |
| GPU | Not started | Phase 3 |

## Phase 2: Files

| Feature | Status | Notes |
| :-- | :-- | :-- |
| Browse any folder, breadcrumb, back/forward/up | Verified | |
| Places (XDG user dirs), devices with free space | Verified | |
| List and grid views, sort, filter, hidden files | Verified | |
| Open with default app (xdg-open) | Implemented | |
| Create folder / file, rename | Tested | |
| Copy, cut, paste (no overwrite; "(copy)" suffix) | Tested | Cross-filesystem move copies then deletes |
| Move to Trash, restore, delete permanently, empty | Tested | Real-trash test: `cargo test -- --ignored` |
| Properties: permissions, owner, group, inode, links, times | Verified | |
| Keyboard: Enter, Backspace, Delete, F2, F5, Ctrl+A/C/X/V/H, arrows | Implemented | |
| Tabs, dual pane | Not started | |
| Drag and drop | Not started | |
| Previews | Not started | |
| Search across folders | Not started | File Search module |
| Archives, checksums, batch rename, permissions editing | Not started | |
| Network shares (SFTP, SMB) | Not started | |
| Progress and cancellation for large copies | Not started | Copies run off the UI thread but show no progress yet |

## Later phases

Not started: system monitor history, processes, storage manager, applications, services,
startup, updates, power, network, security, developer toolkit, backup, logs, diagnostics,
personalization, terminal, clipboard, productivity tools, automation, notifications.
See [ROADMAP.md](ROADMAP.md).
