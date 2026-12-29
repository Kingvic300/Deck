<div align="center">

<img src="site/logo.svg" width="80" height="80" alt="Deck logo">

# Deck

**One place to see and manage your Linux machine.**

Processes, services, packages, storage, network, firewall, logs, Docker, backups, a file
manager, a viewer for almost any file and a real terminal, in one window. Built with Tauri 2,
Rust and React.

[![Latest release](https://img.shields.io/github/v/release/Kingvic300/Deck?label=release&color=3cc8dc)](https://github.com/Kingvic300/Deck/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Linux-1c2333)](https://kingvic300.github.io/Deck/)
[![License: MIT](https://img.shields.io/github/license/Kingvic300/Deck?color=1c2333)](LICENSE)

[**Download**](https://kingvic300.github.io/Deck/) · [Releases](https://github.com/Kingvic300/Deck/releases) · [Feature status](docs/FEATURES.md) · [Roadmap](docs/ROADMAP.md)

<br>

<img src="docs/screenshot.png" alt="Deck's System Monitor showing CPU history, per-thread usage, frequency, load and temperature" width="900">

</div>

## What it does

| Section | Modules |
| :-- | :-- |
| **Overview** | Dashboard with live CPU, memory, disks, network, sensors, battery, GPU, processes, services, updates and health; Command Center (`Ctrl+Space`) that searches apps, files, processes, ports, packages and settings |
| **Files** | File manager with tabs and sessions, dual pane, six views, tags, undo, archives you can browse and edit, file conversion, folder rules, network sharing, Git status and checksums; PDF, Word, Excel, PowerPoint, OpenDocument, images, video, audio, code, Markdown, CSV, fonts and archives open in a tab, and so do finished downloads; Trash; File Search; Storage Manager with SMART health, treemap, large and duplicate files |
| **Performance** | System Monitor with history charts; Processes with tree, open files, connections and signals; Hardware inventory |
| **System** | Applications (APT, Flatpak, Snap, AppImage); Services and boot time; Startup programs and cron; Updates and firmware (fwupd); Date, time, language and keyboard; Users and automatic login; Printers (CUPS); Sound with per-app volume; Power profiles and battery health |
| **Network** | Interfaces, Wi-Fi join and hotspot, Bluetooth pairing, data use per app, DNS and hosts, ports and connections; Diagnostics (ping, traceroute, DNS, speed test); Bluetooth |
| **Security** | Audit that separates confirmed issues from potential risks, with evidence; UFW firewall; Privacy (camera and microphone use, history files) |
| **Developer** | Local servers and databases; Docker; Git and SSH keys; toolchains, PATH and environment variables |
| **Maintenance** | Cleanup; Backup with restic, BorgBackup and Timeshift; Logs with live streaming; Diagnostics and reports |
| **Personalization** | Themes, fonts and wallpaper; displays; keyboard, windows, screen lock and shortcuts (XFCE and GNOME) |
| **Utilities** | Real PTY terminal; clipboard history; screenshots and recording; calculator, units, colors, QR codes, notes, focus timer; Automation rules |

Every module states what it needs and how to install missing tools. Status per feature, including
what was verified on real hardware and what was not, is in [docs/FEATURES.md](docs/FEATURES.md).

## Installing

One command downloads the latest release and installs it with your package manager:

```sh
curl -fsSL https://kingvic300.github.io/Deck/install.sh | sh
```

It uses the `.deb` on Debian, Ubuntu, Kali and Mint, the `.rpm` on Fedora and openSUSE, and the
AppImage (in `~/.local/bin`, with a menu entry) everywhere else. Read it first at
[site/install.sh](site/install.sh); `DECK_DRY_RUN=1` prints what it would do without installing.

Or download a package from the [download page](https://kingvic300.github.io/Deck/) and run the
command from the folder you saved it to (usually `~/Downloads`):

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
| `npm test` | Frontend unit tests (Vitest) |
| `cargo test --manifest-path src-tauri/Cargo.toml` | Backend unit tests |
| `cargo test --manifest-path src-tauri/Cargo.toml -- --ignored --nocapture` | Also run tests that touch your real Trash and read every system source on this machine |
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

The archive, conversion and network sharing engines in `src-tauri/crates` come from [rustyfiles](https://github.com/gelenmedya/rustyfiles) (MIT, © 2026 Özer Güzel), and so does the design of the file manager. See `src-tauri/crates/LICENSE-rustyfiles`.
