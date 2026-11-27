# Roadmap

Each phase ends with the app runnable, tests passing and [FEATURES.md](FEATURES.md) updated.

| Phase | Scope | Main Linux interfaces and crates | Status |
| :-- | :-- | :-- | :-- |
| 1. Foundation | Shell, design system, navigation, dashboard, SQLite, environment detection, updater, releases | `sysinfo`, procfs, sysfs, `rusqlite`, `tauri-plugin-updater` | Done |
| 2. Files | File manager, trash, tabs, dual pane, previews, search, archives, checksums | `std::fs`, `trash`, `sha2`/`md-5`, `zip`/`tar`/`flate2`, `udisksctl` | Done |
| 3. System monitor | Per-core history, GPU (DRM sysfs, `nvidia-smi` when present), disk temperature, alerts | `/sys/class/drm`, hwmon, `smartctl -j` | Done |
| 4. Storage and processes | Partitions, SMART, treemap, large/duplicate files, cleanup, process tree, signals, open files | `lsblk -J`, `smartctl -j`, `/proc/<pid>`, `nix::sys::signal` | Done |
| 5. System management | APT/Flatpak/Snap, systemd services and timers, startup, updates, hardware, power profiles | `dpkg-query`/`apt`/`flatpak`/`snap`, `systemctl`, `systemd-analyze`, `powerprofilesctl`, `busctl` (logind), `pkexec` | Done |
| 6. Network and security | Interfaces, DNS, ports, ping/traceroute, UFW, permission audits, SSH, auth logs | `ip -j`, `nmcli`, `/proc/net/*`, `bluetoothctl`, `ufw` via `pkexec`, `journalctl` | Done |
| 7. Developer | Git, SSH keys/hosts, Docker, toolchains, localhost servers, database services | `git`, `docker` CLI, `ssh-keygen`, PATH scan | Done |
| 8. Utilities | PTY terminal, logs, backup (Borg, Restic, Timeshift), automation, desktop customization, productivity | `portable-pty` + xterm.js, `journalctl -o json`, restic/borg/timeshift, `xfconf-query`/`gsettings`/`xrandr`, `arboard`, `ffmpeg` | Done |
| 9. Command center and plugins | Universal search, quick actions, module permissions | | Done |
| 10. Hardening | Integration tests, profiling, security review, packaging polish | | Tests, docs and packaging done; ongoing |

## Rules that apply to every phase

- No shell is exposed to the frontend. External tools are run by the backend with fixed
  arguments, never through `sh -c`, and only after detecting they exist.
- Privileged actions run the one program they need through `pkexec`, ask each time, and are
  logged in the operation history.
- Destructive actions need an explicit confirmation that names what will be removed.
- Unsupported hardware or missing tools produce a clear message and an install hint.

## Where a command line is accepted on purpose

Two features take a command the user typed, both visible and opt-in:

- **Terminal** starts the user's login shell (only shells listed in `/etc/shells`) on a
  pseudo-terminal; keystrokes come from the keyboard, as in any terminal emulator.
- **Automation → Run a command** runs the program and arguments written in a rule, split with
  shell-word rules but executed directly, never through `sh -c`.

Everything else calls fixed programs with validated arguments.
