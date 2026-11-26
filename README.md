<div align="center">

<img src="site/logo.svg" width="80" height="80" alt="Deck logo">

# Deck

**One place to see and manage your Linux machine.**

Live system readings straight from the kernel, a file manager that shares your desktop's Trash,
and more modules on the way. Built with Tauri 2, Rust and React.

[![Latest release](https://img.shields.io/github/v/release/Kingvic300/Deck?label=release&color=3cc8dc)](https://github.com/Kingvic300/Deck/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Linux-1c2333)](https://kingvic300.github.io/Deck/)
[![License: MIT](https://img.shields.io/github/license/Kingvic300/Deck?color=1c2333)](LICENSE)

[**Download**](https://kingvic300.github.io/Deck/) · [Releases](https://github.com/Kingvic300/Deck/releases) · [Feature status](docs/FEATURES.md) · [Roadmap](docs/ROADMAP.md)

<br>

<img src="docs/screenshot.png" alt="Deck's dashboard with live CPU, memory, storage, disk activity and sensor readings" width="900">

</div>

## What works today

| Module | What you can do |
| :-- | :-- |
| **Dashboard** | CPU usage per thread, frequency, governor, load and temperature; memory, swap and pressure (PSI); free space per filesystem; disk throughput, latency and busy time; network rates per interface; every hwmon temperature and fan; battery charge, power draw, health and cycles. Rearrange, resize and hide blocks. |
| **File Manager** | Browse the whole filesystem, open files with your default apps, create files and folders, rename, copy, cut and paste, move to Trash, list and grid views, sorting, filter, hidden files, properties with permissions, owner, inode and links. |
| **Trash** | The FreeDesktop trash shared with Thunar, Nautilus and Dolphin: restore, delete permanently, empty. |
| **Command Center** | `Ctrl+Space` (or `Ctrl+K`) to jump to any module or run an action. |
| **Settings** | Dark, light or system theme, accent color, monitoring interval, background monitoring, automatic updates, operation history, and a list of every module with its status. |

Modules that are not built yet show what they will use on your system and how to install any
missing tool. Nothing pretends to work. See [docs/FEATURES.md](docs/FEATURES.md).

## Installing

Get the package for your distribution from the [download page](https://kingvic300.github.io/Deck/):

| For | File | Install |
| :-- | :-- | :-- |
| Debian, Ubuntu, Kali, Linux Mint | `.deb` | `sudo apt install ./Deck_*.deb` |
| Any distribution | `.AppImage` | `chmod +x Deck_*.AppImage` and run it |
| Fedora, openSUSE | `.rpm` | `sudo dnf install ./Deck-*.rpm` |

Deck updates itself. New versions download in the background, are verified against the signing key
built into the app, and install when you restart.

## How it works

- **Rust backend, narrow commands.** The interface never gets a shell or a generic file API. Each
  action is one validated Tauri command (`src-tauri/src/commands.rs`). File paths must be absolute
  and cannot contain `..`.
- **Real data only.** Metrics come from `/proc` and `/sys` (`/proc/stat`, `/proc/meminfo`,
  `/proc/diskstats`, `/proc/net/dev`, `/proc/pressure`, `/sys/class/hwmon`,
  `/sys/class/power_supply`). When a sensor is missing, Deck says so.
- **Light.** One background thread samples at the interval you pick (2 s by default) and pauses
  while the window is hidden or minimized, unless you turn on background monitoring.
- **Logged.** Every change Deck makes to files or settings is recorded in a local SQLite database
  (`~/.local/share/io.github.kingvic300.deck/deck.db`) and shown under Settings → Permissions.
- **Environment detection.** Deck detects the distribution, desktop (XFCE, GNOME, KDE), kernel,
  package managers, system tools and sensors, and offers only what the machine supports.

## Development

Requirements: Rust (stable), Node.js 22+, and the Tauri Linux libraries:

```sh
sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev libsoup-3.0-dev librsvg2-dev patchelf
npm install
npm run tauri dev
```

| Command | What it does |
| :-- | :-- |
| `npm run tauri dev` | Run the app with hot reload |
| `npm run typecheck` | Type-check the frontend |
| `cargo test --manifest-path src-tauri/Cargo.toml` | Backend unit tests |
| `cargo test --manifest-path src-tauri/Cargo.toml -- --ignored` | Also run tests that touch your real Trash |
| `npm run tauri build` | Build `.deb`, `.AppImage` and `.rpm` locally |

### Project layout

```
src/                      React + TypeScript frontend
  features/registry.ts    every module: section, icon, status, phase, page
  features/<module>/      one folder per module
  components/  layouts/  stores/  services/  hooks/  types/  utils/
src-tauri/src/            Rust backend
  commands.rs             all Tauri commands (the only API the UI can call)
  environment.rs          distro, desktop, tools and hardware detection
  monitoring/             sampling thread, procfs readers, sensors and batteries
  filesystem/             listing, file operations, FreeDesktop trash
  database.rs             SQLite settings and operation history
site/                     download page (GitHub Pages)
scripts/                  release helpers
```

### Releasing

Same flow as [Forma](https://github.com/Kingvic300/Forma):

- Every push to `main` that touches the app bumps the patch version, tags it and starts the
  Release workflow (`.github/workflows/auto-release.yml`).
- For a minor or major version, run `scripts/bump.sh 0.2.0`.
- The Release workflow builds `.deb`, `.AppImage` and `.rpm` on Ubuntu 22.04, signs the updater
  files, publishes `latest.json`, then rewrites the notes into a download table.
- `site/` deploys to GitHub Pages and reads releases from the GitHub API.

The repository needs the secret `TAURI_SIGNING_PRIVATE_KEY` (and
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD` if the key has one). The public key is in
`src-tauri/tauri.conf.json`.

## License

MIT. See [LICENSE](LICENSE).
