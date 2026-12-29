# Feature status

Statuses: **Not started** · **In progress** · **Implemented** (backend and interface connected) ·
**Tested** (automated tests) · **Verified** (checked against the real system).
A feature is never marked done because its interface exists.

Verified on Kali Linux 2026.3, kernel 7.1.5, XFCE on X11, Intel i5-6300U laptop with an NVMe SSD,
Intel HD 520 graphics, Docker, 3,840 APT packages, 1 Flatpak and 12 Snaps.
"Live" below means the backend reader was run against this machine by
`cargo test live_smoke -- --ignored --nocapture` and returned real data.

## Foundation and shell

| Feature | Status | Notes |
| :-- | :-- | :-- |
| Tauri 2, React 19, TypeScript, Vite, Tailwind 4 | Verified | |
| Design tokens, type scale, dark/light/system theme, accent color | Verified | `src/styles.css` |
| Top-bar sections, per-section sidebar, icon rail (Ctrl+B) | Verified | |
| Custom dropdowns, dialogs, skeleton loaders | Verified | No native `<select>`; skeletons match content shape |
| SQLite settings, migrations, validated keys | Tested | `database.rs`, `commands.rs` |
| Operation history of every change Deck makes | Tested | Settings → Permissions |
| Environment detection | Verified | Distro, family, desktop, session, kernel, package managers, tools, sensors |
| Signed auto-update, release pipeline, download page | Implemented | Needs the `TAURI_SIGNING_PRIVATE_KEY` repository secret |
| Module enable/disable, permissions and tool availability | Implemented | Settings → Plugins |
| Error isolation per module | Implemented | A crashing page shows an error; others keep working |

## Overview

| Feature | Status | Notes |
| :-- | :-- | :-- |
| Dashboard: CPU, memory, network, storage, disk I/O, sensors, battery, GPU, top processes, services, updates, recent files, health | Verified | Rearrange, resize, hide; layout presets |
| Command Center: modules, actions, apps, files and folders, processes, ports, packages, automation rules, live readings, recent items | Implemented | Prefixes `/` `:` `@` `>`; confirm-twice for actions that change things |

## Files

| Feature | Status | Notes |
| :-- | :-- | :-- |
| Browse, breadcrumbs, history, places, devices with free space | Verified | |
| Tabs, dual pane, drag and drop (Ctrl to copy) | Implemented | |
| Create, rename, copy, cut, paste, move to Trash | Tested | Never overwrites; "(copy)" suffix |
| Properties, permissions, owner, inode; compact preview of any file | Verified | |
| Grid thumbnails (images; video frames and PDF first pages drawn by Deck), Space quick look | Implemented | No ffmpeg or poppler; thumbnails cached in ~/.cache/deck/thumbnails |
| Viewer: PDF (pdf.js, selectable text, zoom, page jump) | Verified | Fonts, character maps and image decoders bundled |
| Viewer: Word .docx and OpenDocument .odt (headings, bold/italic/underline, lists, tables, images) | Tested | Parsed in Rust; unit tests plus real documents |
| Viewer: Excel .xlsx/.xls/.xlsb, .ods, CSV and TSV (sheet tabs, first 1,000 rows) | Tested | calamine; own CSV parser |
| Viewer: PowerPoint .pptx and .odp (titles and text outline per slide) | Tested | Layout, shapes and pictures are not drawn |
| Viewer: images (zoom, pan, rotate, transparency), video and audio (Deck's own player controls) | Verified | Media streams from a built-in server on 127.0.0.1 with byte ranges, because WebKitGTK can't play asset:// URLs |
| Viewer: code with syntax highlighting, Markdown rendered and sanitized, fonts, archive listings, hex dump with built-in file type detection | Tested | .tar.xz/.zst/.bz2 decompressed in-process (liblzma compiled in, ruzstd, bzip2-rs) |
| Files open in a file manager tab: documents, PDFs, images, video, audio, code, Markdown, fonts and archives; packages, disk images and formats Deck can't read go to their default app | Implemented | Opened from the file manager, search, the Command Center, recent files, downloads and "Open with Deck" |
| Viewer player: volume linked to the computer's (volume keys included), to 125% on VLC's scale, wheel and arrow keys; left and right arrows skip 10 seconds | Implemented | Past 100% Deck raises its own stream in the sound server, as VLC does. Deck talks to the server directly (PulseAudio protocol, in Rust); without one the volume stops at 100% |
| Viewer player: Space plays and pauses anywhere on the page, resume where you stopped (videos 2 min+, audio 10 min+), previous and next file in the folder | Implemented | |
| Downloads watcher: finished downloads open in a file manager tab, notify, or nothing | Verified | Ignores .part/.crdownload until the download completes |
| Keep running in the background (autostart hidden, close hides) and "Open with Deck" for common file types | Implemented | Desktop entry declares MIME types without becoming the default |
| Checksums MD5, SHA-256, SHA-512 | Tested | |
| Archives: browse like a folder, open and drag out files, add, rename and delete inside, passwords, split parts; create ZIP, 7z, tar, tar.gz, tar.zst | Tested | Engine from rustyfiles; RAR is read only |
| Copy and move as jobs: progress, speed, pause, cancel, speed limit, one question for all taken names | Tested | A replaced item goes to the Trash |
| Undo and redo for copy, move, rename, create, extract and Trash | Tested | Ctrl Z, Ctrl Y |
| Views: details, list, grid, cards, columns, photos; kept per folder; groups and several sort keys | Implemented | |
| Tabs: pin, name, reorder, reopen, restored at start; named sessions | Tested | |
| Tags in seven colours, with a page for each | Implemented | Kept in Deck's database, not in the files |
| Folder rules: move, copy, tag or trash by name, size and age | Tested | Shows every file first; automatic runs stay inside home and mounted drives |
| Convert pictures, sound, video, tables, text and archives | Tested | Sound and video need ffmpeg |
| Compare two panes, and two text files line by line | Implemented | |
| Git branch and changes in the file list | Tested | |
| Network sharing with other Deck or rustyfiles computers, paired by code, encrypted | Implemented | Off until turned on; not yet tried between two machines |
| Shelf, command palette (F1), jump to folder (Ctrl P) | Implemented | |
| Folder size | Tested | Cancellable |
| Trash: list, restore, delete, empty | Tested | Real-trash round trip (`cargo test -- --ignored`) |
| File Search by name | Tested | Skips /proc, /sys, /dev, /run |
| Storage Manager: drives (lsblk), SMART (Polkit), mount/unmount/eject (udisks) | Live | SMART needs the password prompt |
| Format removable partitions | Implemented | Removable or USB only, unmounted, typed confirmation; not run on this machine |
| Treemap, large files, duplicates (SHA-256), empty folders | Tested | Live progress while scanning |
| Benchmark | Implemented | 256 MiB sequential write and read |
| Partition create/delete | Not started | Deck points to GParted for internal disks on purpose |
| Network shares (SFTP, SMB, FTP, WebDAV) through GVfs in the File Manager sidebar | Implemented | Asks before trusting an unknown SFTP server |
| Disk images (ISO, IMG) mounted read-only through udisks, eject from the sidebar | Implemented | |
| Batch rename: find and replace, add text, name and number, change case, with preview | Tested | Swaps and shifts handled through temporary names; unit tested |
| Startup disks (/etc/fstab): add by UUID with nofail, remove non-system entries | Implemented | Checked with findmnt --verify before saving; backup at /etc/fstab.deck-backup |
| Secure delete | Not started | |

## Performance

| Feature | Status | Notes |
| :-- | :-- | :-- |
| System Monitor with history for CPU, memory, each disk, interface, GPU, temperatures | Verified | Report export |
| GPU: amdgpu busy/VRAM/temp, i915 frequency, NVIDIA via nvidia-smi | Live (Intel) | AMD and NVIDIA paths not tested on hardware |
| Processes: list, tree, search, details, open files, connections, history | Verified | |
| Signals SIGTERM/SIGKILL (with warning)/STOP/CONT, priority (Polkit to raise) | Implemented | |
| Hardware: CPU, board, firmware, Secure Boot, PCI, USB, displays, network, input, sound, Bluetooth | Live | Memory modules via dmidecode with password |

## System

| Feature | Status | Notes |
| :-- | :-- | :-- |
| Applications: desktop apps with icons, launch | Live | 308 apps |
| Installed APT, Flatpak, Snap, AppImage; details and dependencies | Live | |
| Search and install from APT, Flathub, Snap; remove | Implemented | APT via Polkit; refuses essential packages |
| Unused dependencies, APT history, sources | Live | |
| Services: list, start, stop, restart, enable, disable, details, dependencies, logs | Live (read) | Changes go through Polkit |
| Timers, boot time analysis with slow-unit hints | Live | |
| Startup: autostart entries enable/disable/add/remove, cron jobs | Live | |
| Updates: APT, Flatpak, Snap; security marking; refresh; install selected | Live (read) | Kali has no separate security pocket |
| Power: profiles, battery health and history, screen timeouts, suspend/hibernate | Live | Battery history every 5 min |
| Firmware updates (fwupd): devices, available updates with release notes, install | Implemented | fwupd asks for authorization itself; 14 devices listed here |
| Date and time: time zone, automatic time (NTP), manual time; system language (generates missing locales); keyboard layouts and switch key | Implemented | timedatectl/localectl through Polkit; layouts applied to the running X11 session too |
| Users: list, administrator rights (sudo/wheel), change password, add user, automatic login (LightDM) | Implemented | Passwords reach chpasswd on stdin; refuses to remove the last administrator |
| Printers (CUPS): start the service, find network and USB printers, add with driverless printing, default, test page, pause, queue, cancel | Implemented | CUPS is installed but stopped here |
| Tray icon: Wi-Fi, Bluetooth and mute toggles; quick settings panel (Wi-Fi, Bluetooth, volume, output, brightness, night light, power profile, laptop battery) | Implemented | On Linux the tray shows a menu; the panel opens from it |
| Brightness (systemd-logind) and night light (GNOME setting or xrandr gamma) with schedule | Implemented | Night light follows its schedule while Deck runs |
| Setup checklist: missing tools grouped by package with one-click install; dashboard reminder | Implemented | |
| Settings export and import (settings, rules, notes, cd history, resume positions) | Implemented | Imported rules that run programs arrive turned off |
| Sound: output and input devices, ports, device and per-app volume and mute, move an app to another output, switch to a headset when it connects | Implemented | pactl (PulseAudio or PipeWire); device list checked against PipeWire 1.6 |

## Network and security

| Feature | Status | Notes |
| :-- | :-- | :-- |
| Interfaces, addresses, DNS, gateway, Wi-Fi list, saved connections, VPN status | Live | Saved passwords read only when you press Share |
| Pocket router (MiFi) battery from the router's local web interface (ZTE-style and Huawei HiLink), with low-battery alert | Live | Only private gateway addresses are contacted; read 25% from a ZTE-style MiFi here |
| Data use per app (TCP byte counters from `ss`, no root) | Implemented | UDP/QUIC traffic is not counted |
| DNS servers per connection with presets; hosts file (block sites, local names) in a Deck-managed section | Implemented | Backup kept as /etc/hosts.deck-backup |
| Wi-Fi: join (visible or hidden), disconnect, forget, auto-connect and priority, share as QR code, hotspot | Implemented | Passwords reach nmcli on stdin, never on a command line; a failed first join removes the new profile |
| Listening ports and active connections with owning process | Live | |
| Neighbours (devices on the network, passive) | Live | No network scanning |
| Public IP (ipify), ping, traceroute, DNS, connectivity checks, speed test (Cloudflare) | Implemented | Network requests only when you start them |
| Bluetooth: power, scan, pair (then trust and connect), connect, forget, battery level; also a Network Manager tab | Live (read) | Pairing uses a no-input agent; devices that need a typed PIN pair from desktop settings |
| Device alerts: Wi-Fi connects or drops, Bluetooth device connects or disconnects, Bluetooth battery at 20% or below | Implemented | Checked every 16 s; setting in Notifications |
| Security audit with evidence, issues vs potential risks, report | Live | 11 findings here, no false positives after fixing merged-/usr SUID matching |
| UFW: status, enable/disable, add/delete rules | Implemented | Polkit; UFW not installed here |
| Authentication log, authorized keys, Flatpak permissions | Live | |
| Privacy: camera/microphone in use, history files, Deck history | Live | |

## Developer

| Feature | Status | Notes |
| :-- | :-- | :-- |
| Local servers with process, command and folder; stop; open | Live | |
| Databases: PostgreSQL, MySQL/MariaDB, MongoDB, Redis; SQLite files | Live | |
| Project build output (node_modules, target, .venv…) | Live | 71 repositories |
| Docker: containers, images, volumes, networks, compose, logs, stats, prune | Live | |
| Git repositories, status, history, branches, config, GitHub CLI | Live | |
| SSH keys (generate Ed25519, copy public key), hosts | Live | |
| Toolchains (36 tools), PATH, environment variables, environment.d, venvs | Live | Secret-looking values hidden |

## Maintenance

| Feature | Status | Notes |
| :-- | :-- | :-- |
| Cleanup: thumbnails, browser and app caches, Trash, APT cache, journal | Live (measure) | Clears only on confirmation |
| Backup: restic and BorgBackup jobs, schedules, retention, verify, restore, history | Tested (unit) | restic and Borg are not installed here, so no real backup was run |
| Timeshift snapshots: list, create, delete | Implemented | Not installed here |
| Logs: journal filters, boots, live streaming, export, log files | Live | |
| Diagnostics: health checks with evidence, safe repair, report | Live | |

## Personalization

| Feature | Status | Notes |
| :-- | :-- | :-- |
| GTK, window, icon and cursor themes, fonts, dark style | Live (XFCE) | GNOME path implemented, not tested on GNOME |
| Wallpaper gallery | Live | |
| Display: resolution, refresh, rotation, primary, on/off, scale, keep-or-revert | Live (read) | X11 only; Wayland is explained |
| Windows, keyboard repeat, touchpad, screen lock, custom shortcuts | Live (XFCE) | KDE is pointed to System Settings |

## Utilities

| Feature | Status | Notes |
| :-- | :-- | :-- |
| Terminal: PTY, tabs, split panes, find, copy/paste, themes, font size, shell choice | Verified | Sessions survive switching modules |
| Terminal: `cd NAME` finds folders by name, ranked by the folders you visit most, with suggestions when nothing matches | Tested | bash and zsh, through a startup layer that runs your own files unchanged |
| Clipboard history: text and images, opt-in, local, password managers excluded, pin, viewer | Verified | Screenshot copied with xfce4-screenshooter was recorded |
| Screenshots (xfce4-screenshooter, gnome-screenshot, spectacle, scrot, import, grim) | Implemented | |
| Screen recording (ffmpeg, X11) | Implemented | |
| Calculator, unit converter | Tested | `npm test` |
| Colors with WCAG contrast, QR codes, notes, focus timer, do not disturb, recent files | Implemented | |
| Workspaces | Live | wmctrl when installed, otherwise xdotool and xprop |
| Automation: rules, triggers, actions, cooldown, history, defaults | Tested | 3 default alert rules |
| Notifications center, desktop notifications, bell | Implemented | |

## Resource use

Measured on the test machine over 20 s with a live page open, at the default 2 s interval, in the
unoptimized development build: the Deck process used about 4% of one CPU core and 270 MB of
resident memory; the WebKit page process about 7% and 390 MB. Sampling stops while the window is
hidden or minimized unless background monitoring is turned on, and slow sources (updates, Docker
stats, workspaces) refresh on longer intervals. Release builds are smaller and faster.

## Known gaps

- Partition editing, network shares (SFTP/SMB), ISO mounting, batch rename and secure delete are not built.
- Changes that need a password were exercised up to the Polkit prompt, not completed, on this machine.
- No macOS or Windows support: Deck is Linux-only by design.
