// Every Deck module registers here. The sidebar, command palette, plugin list and feature
// tracker all read this list, so adding a module is one entry plus its page component.
import { lazy, type ComponentType, type LazyExoticComponent } from "react";
import {
  Activity, AppWindow, Archive, BadgeInfo, Bell, Bluetooth, Boxes, Brush, Clipboard, Code2, Command, Container, Cpu,
  FileSearch, FolderOpen, Gauge, GitBranch, HardDrive, LayoutDashboard, ListTree, Monitor, Network, Palette, Plug,
  Power, RefreshCw, Rocket, ScrollText, Settings2, Shield, ShieldCheck, SquareTerminal, Stethoscope, Timer, Trash2,
  Wrench, Camera, Workflow, Eye, KeyRound, SlidersHorizontal, Volume2, CircuitBoard, Clock, Users, Printer, ListChecks, type LucideIcon,
} from "lucide-react";

/** Matches docs/FEATURES.md. A module is "verified" only after testing on real hardware. */
export type Status = "planned" | "in-progress" | "implemented" | "tested" | "verified";

export interface Module {
  id: string;
  label: string;
  section: string;
  icon: LucideIcon;
  status: Status;
  /** Roadmap phase that delivers the module (docs/ROADMAP.md). */
  phase: number;
  summary: string;
  /** "full" pages fill the content area edge to edge (file manager, terminal). */
  layout?: "full";
  /** System tools the module depends on; the page shows which are missing and how to install them. */
  needs?: string[];
  keywords?: string[];
  page?: LazyExoticComponent<ComponentType> & { preload?: () => Promise<unknown> };
}

export const SECTIONS = [
  "Overview", "Files", "Performance", "System", "Network", "Security", "Developer",
  "Maintenance", "Personalization", "Utilities", "Settings",
] as const;

// The loader is kept beside the lazy page so a hover can fetch the code before the click.
const page = (load: () => Promise<{ default: ComponentType }>) => Object.assign(lazy(load), { preload: load });

export const MODULES: Module[] = [
  // Overview
  { id: "dashboard", label: "Dashboard", section: "Overview", icon: LayoutDashboard, status: "implemented", phase: 1, summary: "Live CPU, memory, storage, network, sensors and battery at a glance.", keywords: ["home", "overview"], page: page(() => import("./dashboard/Dashboard")) },
  { id: "command-center", label: "Command Center", section: "Overview", icon: Command, status: "implemented", phase: 9, summary: "Ctrl+Space: search apps, files, modules, processes, ports and packages, and run actions.", keywords: ["palette", "search", "launcher"], page: page(() => import("./command-center/CommandCenter")) },

  // Files
  { id: "files", label: "File Manager", section: "Files", icon: FolderOpen, status: "implemented", phase: 2, layout: "full", summary: "Tabs, dual pane, drag and drop, archives and checksums. Documents, PDFs, images, video, audio and code open in a tab.", keywords: ["folder", "browse", "explorer", "viewer", "preview", "open", "pdf", "docx", "xlsx", "pptx", "video", "player", "document", "downloads"], needs: ["xdg-open"], page: page(() => import("./file-manager/FileManager")) },
  { id: "trash", label: "Trash", section: "Files", icon: Trash2, status: "implemented", phase: 2, layout: "full", summary: "Restore or permanently delete trashed items.", keywords: ["bin", "deleted", "restore", "recycle"], page: page(() => import("./file-manager/TrashPage")) },
  { id: "file-search", label: "File Search", section: "Files", icon: FileSearch, status: "implemented", phase: 2, summary: "Find files and folders by name anywhere on disk.", keywords: ["find", "locate"], page: page(() => import("./file-search/FileSearch")) },
  { id: "storage", label: "Storage Manager", section: "Files", icon: HardDrive, status: "implemented", phase: 4, summary: "Drives, SMART health, mount and eject, treemap, large, duplicate and empty files, benchmark.", keywords: ["disk", "smart", "partition", "usb", "treemap", "duplicate"], needs: ["lsblk", "smartctl", "udisksctl"], page: page(() => import("./storage/Storage")) },

  // Performance
  { id: "monitor", label: "System Monitor", section: "Performance", icon: Activity, status: "implemented", phase: 3, summary: "History charts for CPU, memory, each disk, network interface, GPU and temperatures.", keywords: ["graph", "gpu", "history", "report"], page: page(() => import("./system-monitor/SystemMonitor")) },
  { id: "processes", label: "Processes", section: "Performance", icon: ListTree, status: "implemented", phase: 4, layout: "full", summary: "Process tree, search, details, open files, connections, signals and priority.", keywords: ["task", "kill", "pid", "top"], page: page(() => import("./processes/Processes")) },
  { id: "hardware", label: "Hardware", section: "Performance", icon: Cpu, status: "implemented", phase: 5, page: page(() => import("./hardware/Hardware")), keywords: ["pci", "usb", "bios", "motherboard", "display"], summary: "CPU, memory, GPU, board, firmware, PCI, USB, displays and peripherals.", needs: ["lspci", "lsusb"] },

  // System
  { id: "applications", label: "Applications", section: "System", icon: AppWindow, status: "implemented", phase: 5, page: page(() => import("./applications/Applications")), keywords: ["apt", "flatpak", "snap", "install", "uninstall", "package"], summary: "APT, Flatpak, Snap and AppImage: install, remove, update, inspect.", needs: ["apt", "flatpak", "snap", "pkexec"] },
  { id: "services", label: "Services", section: "System", icon: Boxes, status: "implemented", phase: 5, page: page(() => import("./services/Services")), keywords: ["systemd", "systemctl", "daemon", "timer", "boot"], summary: "systemd units, timers, dependencies, logs and boot analysis.", needs: ["systemctl", "journalctl"] },
  { id: "startup", label: "Startup Manager", section: "System", icon: Rocket, status: "implemented", phase: 5, page: page(() => import("./startup/Startup")), keywords: ["autostart", "login", "cron"], summary: "Autostart entries, startup services, cron jobs and slow-boot analysis." },
  { id: "updates", label: "Updates", section: "System", icon: RefreshCw, status: "implemented", phase: 5, page: page(() => import("./updates/Updates")), keywords: ["upgrade", "security", "apt"], summary: "Pending APT, Flatpak and Snap updates, with security updates marked.", needs: ["apt", "pkexec"] },
  { id: "firmware", label: "Firmware", section: "System", icon: CircuitBoard, status: "implemented", phase: 5, page: page(() => import("./updates/Firmware")), keywords: ["bios", "uefi", "fwupd", "ssd", "thunderbolt", "dock"], summary: "BIOS, SSD, dock and Thunderbolt firmware updates from the Linux Vendor Firmware Service.", needs: ["fwupdmgr"] },
  { id: "datetime", label: "Date and Language", section: "System", icon: Clock, status: "implemented", phase: 5, page: page(() => import("./datetime/DateTime")), keywords: ["time zone", "timezone", "clock", "ntp", "locale", "keyboard", "layout", "language"], summary: "Time zone, automatic time, system language and keyboard layouts.", needs: ["timedatectl", "localectl"] },
  { id: "users", label: "Users", section: "System", icon: Users, status: "implemented", phase: 5, page: page(() => import("./users/Users")), keywords: ["account", "password", "sudo", "admin", "groups", "autologin"], summary: "People who can log in, administrator rights, passwords and automatic login.", needs: ["pkexec"] },
  { id: "printers", label: "Printers", section: "System", icon: Printer, status: "implemented", phase: 5, page: page(() => import("./printers/Printers")), keywords: ["cups", "print", "queue", "scanner"], summary: "Add printers, set the default, see the queue and print a test page.", needs: ["lpstat", "lpadmin"] },
  { id: "sound", label: "Sound", section: "System", icon: Volume2, status: "implemented", phase: 6, page: page(() => import("./sound/Sound")), keywords: ["audio", "volume", "speaker", "headphones", "microphone", "mic", "mute"], summary: "Output and input devices, volume for each app, and switching to a headset when it connects.", needs: ["pactl"] },
  { id: "power", label: "Power Manager", section: "System", icon: Power, status: "implemented", phase: 5, page: page(() => import("./power/Power")), keywords: ["battery", "suspend", "hibernate", "profile"], summary: "Battery health, power profiles, charging rate and thermal warnings.", needs: ["powerprofilesctl"] },

  // Network
  { id: "network", label: "Network Manager", section: "Network", icon: Network, status: "implemented", phase: 6, page: page(() => import("./network/Network")), keywords: ["wifi", "bluetooth", "ip", "dns", "ports", "vpn", "ethernet"], summary: "Join Wi-Fi networks, pair Bluetooth devices, and see interfaces, DNS, connections and ports.", needs: ["nmcli", "ip", "ss"] },
  { id: "net-diagnostics", label: "Diagnostics", section: "Network", icon: Stethoscope, status: "implemented", phase: 6, page: page(() => import("./network/Diagnostics")), keywords: ["ping", "traceroute", "dns", "speed test"], summary: "Ping, traceroute, DNS lookup and connectivity reports.", needs: ["ping", "traceroute"] },
  { id: "bluetooth", label: "Bluetooth", section: "Network", icon: Bluetooth, status: "implemented", phase: 6, page: page(() => import("./network/BluetoothPage")), keywords: ["headphones", "pair"], summary: "Adapters and paired devices.", needs: ["bluetoothctl"] },

  // Security
  { id: "security", label: "Security Center", section: "Security", icon: ShieldCheck, status: "implemented", phase: 6, page: page(() => import("./security/SecurityCenter")), keywords: ["audit", "suid", "ssh", "hardening", "login"], summary: "Permission audits, SUID files, SSH config, failed logins, Secure Boot and encryption status." },
  { id: "firewall", label: "Firewall", section: "Security", icon: Shield, status: "implemented", phase: 6, page: page(() => import("./security/Firewall")), keywords: ["ufw", "ports", "block"], summary: "UFW status and rules.", needs: ["ufw", "pkexec"] },
  { id: "privacy", label: "Privacy", section: "Security", icon: Eye, status: "implemented", phase: 6, page: page(() => import("./security/Privacy")), keywords: ["camera", "microphone", "history", "recent files"], summary: "Recent-files history, clipboard data and app permissions." },

  // Developer
  { id: "developer", label: "Developer Toolkit", section: "Developer", icon: Code2, status: "implemented", phase: 7, page: page(() => import("./developer/DeveloperToolkit")), keywords: ["localhost", "port", "server", "database", "node_modules"], summary: "Localhost servers, port owners, project shortcuts and database services." },
  { id: "docker", label: "Docker", section: "Developer", icon: Container, status: "implemented", phase: 7, page: page(() => import("./developer/Docker")), keywords: ["container", "image", "compose"], summary: "Containers, images, volumes, networks, logs and Compose.", needs: ["docker"] },
  { id: "git-ssh", label: "Git and SSH", section: "Developer", icon: GitBranch, status: "implemented", phase: 7, page: page(() => import("./developer/GitSsh")), keywords: ["repository", "commit", "branch", "key"], summary: "Repositories, status, history, SSH keys and hosts.", needs: ["git", "gh"] },
  { id: "dev-envs", label: "Development Environments", section: "Developer", icon: Wrench, status: "implemented", phase: 7, page: page(() => import("./developer/DevEnvironments")), keywords: ["node", "python", "rust", "go", "java", "path", "env"], summary: "Node, Python, Rust, Go, Java, .NET, PHP and Flutter toolchains, PATH and env vars." },

  // Maintenance
  { id: "cleanup", label: "Cleanup", section: "Maintenance", icon: Trash2, status: "implemented", phase: 4, summary: "Caches, thumbnails, trash, APT cache and old journal logs, cleared only on request.", keywords: ["cache", "free space", "junk"], page: page(() => import("./cleanup/Cleanup")) },
  { id: "backup", label: "Backup and Recovery", section: "Maintenance", icon: Archive, status: "implemented", phase: 8, page: page(() => import("./backup/Backup")), keywords: ["restic", "borg", "timeshift", "snapshot", "restore"], summary: "BorgBackup, Restic and Timeshift: schedules, history, restore and verification.", needs: ["borg", "restic", "timeshift"] },
  { id: "logs", label: "Logs", section: "Maintenance", icon: ScrollText, status: "implemented", phase: 8, layout: "full", page: page(() => import("./logs/Logs")), keywords: ["journal", "journalctl", "kernel", "dmesg", "syslog"], summary: "Journal, kernel, boot and auth logs with live streaming and filters.", needs: ["journalctl"] },
  { id: "diagnostics", label: "Diagnostics", section: "Maintenance", icon: Stethoscope, status: "implemented", phase: 8, page: page(() => import("./diagnostics/Diagnostics")), keywords: ["health", "check", "report", "problem"], summary: "Health checker with evidence, severity and safe fixes." },

  // Personalization
  { id: "appearance-desktop", label: "Appearance", section: "Personalization", icon: Palette, status: "implemented", phase: 8, page: page(() => import("./personalization/Appearance")), keywords: ["theme", "gtk", "icons", "cursor", "font", "wallpaper", "dark"], summary: "GTK, icon and cursor themes, fonts, wallpapers and dark mode." },
  { id: "display", label: "Display", section: "Personalization", icon: Monitor, status: "implemented", phase: 8, page: page(() => import("./personalization/Display")), keywords: ["resolution", "monitor", "refresh rate", "scaling", "xrandr"], summary: "Resolution, scaling, refresh rate and multiple monitors." },
  { id: "desktop-settings", label: "Desktop Settings", section: "Personalization", icon: SlidersHorizontal, status: "implemented", phase: 8, page: page(() => import("./personalization/DesktopSettings")), keywords: ["keyboard", "shortcut", "workspace", "touchpad", "lock", "panel"], summary: "Panels, shortcuts, input devices and screen locking for XFCE, GNOME and KDE." },

  // Utilities
  { id: "terminal", label: "Terminal", section: "Utilities", icon: SquareTerminal, status: "implemented", phase: 8, layout: "full", page: page(() => import("./terminal/TerminalPage")), keywords: ["shell", "bash", "zsh", "console", "pty"], summary: "Real PTY terminal with tabs, split panes, profiles and search." },
  { id: "clipboard", label: "Clipboard", section: "Utilities", icon: Clipboard, status: "implemented", phase: 8, page: page(() => import("./clipboard/Clipboard")), keywords: ["copy", "paste", "history"], summary: "Local clipboard history with exclusions and one-click clearing." },
  { id: "screenshots", label: "Screenshots", section: "Utilities", icon: Camera, status: "implemented", phase: 8, page: page(() => import("./screenshots/Screenshots")), keywords: ["screen capture", "record", "video"], summary: "Screenshots and screen recording integration." },
  { id: "productivity", label: "Productivity Tools", section: "Utilities", icon: Timer, status: "implemented", phase: 8, page: page(() => import("./productivity/Productivity")), keywords: ["calculator", "convert", "units", "color", "qr", "notes", "pomodoro", "focus", "workspace", "recent"], summary: "Calculator, unit converter, color picker, QR codes, notes and Pomodoro." },
  { id: "automation", label: "Automation", section: "Utilities", icon: Workflow, status: "implemented", phase: 8, page: page(() => import("./automation/Automation")), keywords: ["rule", "trigger", "schedule", "alert"], summary: "Trigger, condition and action rules with history and one-click disable." },

  // Settings
  { id: "settings-general", label: "General", section: "Settings", icon: Settings2, status: "implemented", phase: 1, summary: "Updates, startup behavior, and moving your settings to another computer.", keywords: ["export", "import", "backup settings"], page: page(() => import("./settings/General")) },
  { id: "setup", label: "Setup Checklist", section: "Settings", icon: ListChecks, status: "implemented", phase: 9, summary: "System tools Deck’s modules use that are not installed, with one-click install.", keywords: ["missing", "install", "dependencies", "tools"], page: page(() => import("./settings/Setup")) },
  { id: "settings-appearance", label: "Appearance", section: "Settings", icon: Brush, status: "implemented", phase: 1, summary: "Theme and accent color.", keywords: ["theme", "dark", "light", "accent"], page: page(() => import("./settings/Appearance")) },
  { id: "settings-performance", label: "Performance", section: "Settings", icon: Gauge, status: "implemented", phase: 1, summary: "Monitoring interval and background monitoring.", keywords: ["refresh", "interval"], page: page(() => import("./settings/Performance")) },
  { id: "settings-notifications", label: "Notifications", section: "Settings", icon: Bell, status: "implemented", phase: 8, page: page(() => import("./settings/Notifications")), keywords: ["alerts"], summary: "Resource alerts and update notifications." },
  { id: "settings-permissions", label: "Permissions", section: "Settings", icon: KeyRound, status: "implemented", phase: 1, summary: "How Deck asks for authorization, and the history of system operations.", keywords: ["polkit", "history", "audit"], page: page(() => import("./settings/Permissions")) },
  { id: "settings-plugins", label: "Plugins", section: "Settings", icon: Plug, status: "implemented", phase: 1, summary: "Every Deck module, its status and what it needs.", keywords: ["modules", "features", "status"], page: page(() => import("./settings/Plugins")) },
  { id: "settings-about", label: "About", section: "Settings", icon: BadgeInfo, status: "implemented", phase: 1, summary: "Version, updates and detected system environment.", keywords: ["version", "update", "distro", "kernel"], page: page(() => import("./settings/About")) },
];

export const moduleById = (id: string) => MODULES.find((m) => m.id === id);

/** Fetch a module's page code ahead of time (on hover), so opening it shows no loading state. */
const preloaded = new Set<string>();
export function preloadModule(id: string) {
  if (preloaded.has(id)) return;
  preloaded.add(id);
  moduleById(id)?.page?.preload?.().catch(() => preloaded.delete(id));
}

export const STATUS_LABEL: Record<Status, string> = {
  planned: "Not started",
  "in-progress": "In progress",
  implemented: "Implemented",
  tested: "Tested",
  verified: "Verified",
};


/**
 * What each module may do on the system, shown in Settings → Plugins. Modules call only the
 * narrow backend commands listed in src-tauri/src/lib.rs; none can run arbitrary code.
 */
export const PERMISSIONS: Record<string, string[]> = {
  dashboard: ["Reads /proc and /sys"],
  "command-center": ["Searches your home folder by name", "Launches apps you pick"],
  files: ["Reads, creates, renames, copies and moves files you choose", "Moves files to the Trash", "Opens files with default apps"],
  trash: ["Restores or permanently deletes trashed items (asks first)"],
  "file-search": ["Reads folder listings"],
  storage: ["Reads drive information", "Mounts and ejects drives (udisks)", "Reads SMART data (password)", "Formats removable drives (password, typed confirmation)"],
  monitor: ["Reads /proc, /sys and GPU sensors"],
  processes: ["Sends signals to your processes", "Changes priority (password to raise it)"],
  hardware: ["Reads /sys, lscpu, lspci, xrandr", "Reads memory modules (password)"],
  applications: ["Lists packages", "Installs and removes packages (password for APT)"],
  services: ["Starts, stops, enables and disables services (password)"],
  startup: ["Edits ~/.config/autostart"],
  updates: ["Refreshes package lists and installs updates (password)"],
  power: ["Changes power profile and screen timeouts", "Suspends or hibernates"],
  network: ["Reads network configuration", "Joins, forgets and shares Wi-Fi networks (reads a saved password only when you press Share)", "Starts a Wi-Fi hotspot", "Looks up your public IP (network request, on request)"],
  "net-diagnostics": ["Runs ping, traceroute and DNS lookups", "Speed test against speed.cloudflare.com (on request)"],
  bluetooth: ["Pairs, connects and removes Bluetooth devices"],
  sound: ["Changes sound devices and volumes", "Moves apps between outputs"],
  firmware: ["Downloads firmware update lists from fwupd.org (on request)", "Installs firmware updates (fwupd asks for your password)"],
  datetime: ["Changes time zone, time and automatic time (password)", "Changes system language and keyboard layouts (password)"],
  users: ["Changes passwords and administrator rights (password)", "Adds users (password)", "Sets automatic login (password)"],
  printers: ["Starts the printing service (password)", "Adds, removes and configures printers", "Cancels print jobs"],
  setup: ["Installs missing system packages you choose (password)"],
  security: ["Reads configuration, logs and file permissions"],
  firewall: ["Reads and changes UFW rules (password)"],
  privacy: ["Clears history files you choose"],
  developer: ["Reads sockets and your project folders", "Stops processes you choose"],
  docker: ["Controls Docker containers, images, volumes and networks"],
  "git-ssh": ["Reads Git repositories", "Creates SSH keys"],
  "dev-envs": ["Runs version commands", "Writes ~/.config/environment.d/60-deck.conf"],
  cleanup: ["Deletes cache contents you confirm", "Clears APT cache and old journals (password)"],
  backup: ["Runs restic, Borg and Timeshift", "Stores passwords only in the keyring when you ask"],
  logs: ["Reads the system journal and log files"],
  diagnostics: ["Reads measurements and logs", "Restarts a failed service (password)"],
  "appearance-desktop": ["Changes desktop theme, fonts and wallpaper"],
  display: ["Changes display mode, rate, rotation and scale"],
  "desktop-settings": ["Changes desktop settings and custom shortcuts"],
  terminal: ["Starts your login shell in a terminal"],
  clipboard: ["Reads the clipboard every second while history is on"],
  screenshots: ["Captures the screen and records video when you ask"],
  productivity: ["Stores notes", "Switches do not disturb", "Switches workspaces"],
  automation: ["Runs the actions in your rules: notifications, backups, reports, cache cleanup, folder sync, commands"],
};
