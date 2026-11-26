# Roadmap

Each phase ends with the app runnable, tests passing and [FEATURES.md](FEATURES.md) updated.

| Phase | Scope | Main Linux interfaces and crates |
| :-- | :-- | :-- |
| 1. Foundation | Shell, design system, navigation, dashboard, SQLite, environment detection, updater, releases | `sysinfo`, procfs, sysfs, `rusqlite`, `tauri-plugin-updater` |
| 2. Files | File manager, trash, tabs, dual pane, previews, search, archives, checksums | `std::fs`, `trash`, `sha2`/`md-5`, `zip`/`tar`/`flate2`, `udisksctl` |
| 3. System monitor | Per-core history, GPU (DRM sysfs, `nvidia-smi` when present), disk temperature, alerts | `/sys/class/drm`, hwmon, `smartctl -j` |
| 4. Storage and processes | Partitions, SMART, treemap, large/duplicate files, cleanup, process tree, signals, open files | `lsblk -J`, `smartctl -j`, `/proc/<pid>`, `nix::sys::signal` |
| 5. System management | APT/Flatpak/Snap, systemd services and timers, startup, updates, hardware, power profiles | `zbus` (systemd, PackageKit, power-profiles-daemon, UPower), `pkexec` |
| 6. Network and security | Interfaces, DNS, ports, ping/traceroute, UFW, permission audits, SSH, auth logs | `zbus` (NetworkManager), `/proc/net/*`, `ss`, `ufw` via Polkit |
| 7. Developer | Git, SSH keys/hosts, Docker, toolchains, localhost servers, database services | `git2`, Docker Engine socket, PATH scan |
| 8. Utilities | PTY terminal, logs, backup (Borg, Restic, Timeshift), automation, desktop customization, productivity | `portable-pty` + xterm.js, `journalctl -o json`, `xfconf-query`/`gsettings`/`kwriteconfig` |
| 9. Command center and plugins | Universal search, quick actions, module permissions | |
| 10. Hardening | Integration tests, profiling, security review, packaging polish | |

## Rules that apply to every phase

- No shell is exposed to the frontend. External tools are run by the backend with fixed
  arguments, never through `sh -c`, and only after detecting they exist.
- Privileged actions use `pkexec` with a dedicated helper, ask each time, and are logged.
- Destructive actions need an explicit confirmation that names what will be removed.
- Unsupported hardware or missing tools produce a clear message and an install hint.
