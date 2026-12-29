// Typed wrappers around Deck's Tauri commands. All system access goes through here.
import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { DataUse, DateTimeInfo, Firmware, HostEntry, HostsDns, NightLight, Printing, FoundPrinter, Share, DiskImage, StartupDisks, UsersInfo, ImportSummary, ScanProgress, Sound, SoundLevel, WifiSaved, WifiShare, Downloaded, Viewable, DeskSetting, DisplayOutput, AppNotification, BackupJob, BackupRun, BackupTools, Rule, RuleRun, Snapshot, HealthFinding, LogEntry, LogQuery, DbService, DockerInfo, EnvInfo, LocalServer, Repo, RepoDetails, SshHost, SshKey, Toolchain, AuthorizedKey, DeviceUse, Finding, Firewall, HistoryFile, Bluetooth, Check, NetOverview, Speed, AptDetails, Autostart, Boot, CronJob, DesktopApp, Hardware, HistoryEntry, Installed, MemoryModule, Package, PowerInfo, Repository, ScreenTimeouts, Service, ServiceDetails, Timer, Update, Analysis, Benchmark, BlockDevice, BusyProcess, CleanupCategory, DuplicateGroup, FoundFile, Scan, Smart, AppError, DirSize, ProcessDetails, ProcessRow, Socket, Environment, FileProperties, Listing, Metrics, Operation, Place, Preview, SearchResult, TrashEntry } from "../types/system";

export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export class CommandError extends Error {
  kind: AppError["kind"];
  constructor(e: AppError) {
    super(e.message);
    this.kind = e.kind;
  }
}

export async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri) throw new CommandError({ kind: "unsupported", message: "Deck's system features need the desktop app. Run it with `npm run tauri dev`." });
  try {
    return await invoke<T>(cmd, args);
  } catch (e) {
    if (e && typeof e === "object" && "message" in e) throw new CommandError(e as AppError);
    throw new CommandError({ kind: "other", message: String(e) });
  }
}

/** "list" is the details view, "compact" the plain list. */
export type FilesView = "list" | "grid" | "columns" | "cards" | "compact" | "photos";
export type SortBy = { key: "name" | "size" | "modified" | "type"; dir: 1 | -1 };

export type Settings = {
  theme: "dark" | "light" | "system";
  accent: string;
  monitorIntervalMs: number;
  backgroundMonitoring: boolean;
  autoUpdate: boolean;
  sidebarCollapsed: string[];
  sidebarRail: boolean;
  desktopNotifications: boolean;
  clipboardHistory: boolean;
  disabledModules: string[];
  terminalFontSize: number;
  terminalTheme: "deck" | "light" | "solarized" | "contrast";
  terminalShell: string;
  dashboardWidgets: string[];
  filesShowHidden: boolean;
  filesView: FilesView;
  /** Folders with a view of their own. */
  filesFolderViews: Record<string, FilesView>;
  filesSidebar: boolean;
  filesPreview: boolean;
  /** Folders in the sidebar's Pinned section; empty means your user folders. */
  filesPinned: string[];
  filesRestoreTabs: boolean;
  filesSession: unknown;
  filesSessions: Record<string, unknown>;
  filesSort: SortBy[];
  filesGroup: "none" | "type" | "modified" | "size" | "name" | "tag";
  filesGit: boolean;
  filesFullDates: boolean;
  filesSingleClick: boolean;
  /** MiB per second for copies; 0 is no limit. */
  filesSpeedLimit: number;
  /** A colour theme from src/themes.ts, or "". */
  colorTheme: string;
  nearbyEnabled: boolean;
  nearbyAutoAccept: boolean;
  downloadAction: "open" | "notify" | "off";
  runInBackground: boolean;
  audioAutoSwitch: boolean;
  deviceAlerts: boolean;
  nightLight: "off" | "on" | "schedule";
  nightLightTemp: number;
  nightLightFrom: string;
  nightLightTo: string;
  setupChecklistDismissed: boolean;
};

export const api = {
  updateCheck: () => call<{ version: string; notes: string | null } | null>("update_check"),
  updateDownload: (onProgress: (percent: number | null) => void) => call<void>("update_download", { onProgress: new Channel(onProgress) }),
  updateInstall: () => call<void>("update_install"),
  environment: () => call<Environment>("get_environment"),
  metricsLatest: () => call<Metrics | null>("metrics_latest"),
  metricsHistory: () => call<Metrics[]>("metrics_history"),
  settings: () => call<Partial<Settings>>("settings_get"),
  setSetting: <K extends keyof Settings>(key: K, value: Settings[K]) => call<void>("settings_set", { key, value }),
  operations: (limit?: number) => call<Operation[]>("operations_recent", { limit }),
  places: () => call<Place[]>("fs_places"),
  list: (path: string, showHidden: boolean) => call<Listing>("fs_list", { path, showHidden }),
  properties: (path: string) => call<FileProperties>("fs_properties", { path }),
  createFolder: (parent: string, name: string) => call<string>("fs_create_folder", { parent, name }),
  createFile: (parent: string, name: string) => call<string>("fs_create_file", { parent, name }),
  rename: (path: string, newName: string) => call<string>("fs_rename", { path, newName }),
  transfer: (paths: string[], dest: string, mv: boolean) => call<string[]>("fs_transfer", { paths, dest, mv }),
  trash: (paths: string[]) => call<void>("fs_trash", { paths }),
  open: (path: string) => call<void>("fs_open", { path }),
  checksum: (path: string, algo: "md5" | "sha256" | "sha512") => call<string>("fs_checksum", { path, algo }),
  preview: (path: string) => call<Preview>("fs_preview", { path }),
  archive: (paths: string[], dest: string, name: string) => call<string>("fs_archive", { paths, dest, name }),
  extract: (path: string) => call<string>("fs_extract", { path }),
  search: (root: string, query: string, includeHidden: boolean) => call<SearchResult>("fs_search", { root, query, includeHidden }),
  dirSize: (path: string) => call<DirSize>("fs_dir_size", { path }),
  cancelScans: () => call<void>("fs_cancel_scans"),
  thumbnail: (path: string) => call<string | null>("fs_thumbnail", { path }),
  saveThumbnail: (path: string, dataUrl: string) => call<string>("fs_save_thumbnail", { path, dataUrl }),
  inspect: (path: string) => call<Viewable>("fs_inspect", { path }),
  dataUrl: (path: string) => call<string>("fs_data_url", { path }),
  /** Address the player streams a video or audio file from (Deck's built-in media server). */
  mediaUrl: (path: string) => call<string>("media_url", { path }),
  /** Sets the level of Deck's sound stream in percent, up to 125; false when it can't. */
  playerVolume: (level: number) => call<boolean>("player_volume", { level }),
  backgroundSet: (enabled: boolean) => call<void>("background_set", { enabled }),
  pendingOpen: () => call<string | null>("pending_open"),
  downloadFolder: () => call<string | null>("download_folder"),
  quit: () => call<void>("app_quit"),
  onOpenFile: (cb: (path: string) => void): Promise<UnlistenFn> => (isTauri ? listen<string>("open-file", (e) => cb(e.payload)) : Promise.resolve(() => {})),
  onDownload: (cb: (d: Downloaded) => void): Promise<UnlistenFn> => (isTauri ? listen<Downloaded>("download-finished", (e) => cb(e.payload)) : Promise.resolve(() => {})),
  saveText: (path: string, contents: string) => call<void>("save_text", { path, contents }),
  processes: () => call<ProcessRow[]>("proc_list"),
  processDetails: (pid: number) => call<ProcessDetails>("proc_details", { pid }),
  signal: (pid: number, signal: "TERM" | "KILL" | "STOP" | "CONT", name: string) => call<void>("proc_signal", { pid, signal, name }),
  renice: (pid: number, value: number) => call<void>("proc_renice", { pid, value }),
  sockets: () => call<Socket[]>("sockets_list"),
  drives: () => call<BlockDevice[]>("storage_drives"),
  smart: (device: string) => call<Smart>("storage_smart", { device }),
  udisks: (action: "mount" | "unmount" | "power-off", device: string) => call<string>("storage_udisks", { action, device }),
  driveUsers: (mount: string) => call<BusyProcess[]>("storage_busy", { mount }),
  format: (device: string, fsType: "ext4" | "vfat" | "exfat", label: string) => call<void>("storage_format", { device, fsType, label }),
  benchmark: (dir: string) => call<Benchmark>("storage_benchmark", { dir }),
  analyze: (path: string) => call<Analysis>("storage_analyze", { path }),
  largeFiles: (root: string, minBytes: number) => call<Scan<FoundFile[]>>("storage_large_files", { root, minBytes }),
  duplicates: (root: string, minBytes: number) => call<Scan<DuplicateGroup[]>>("storage_duplicates", { root, minBytes }),
  emptyFolders: (root: string) => call<Scan<string[]>>("storage_empty_folders", { root }),
  storageCancel: () => call<void>("storage_cancel"),
  storageProgress: () => call<ScanProgress>("storage_progress"),
  removeEmpty: (paths: string[]) => call<number>("storage_remove_empty", { paths }),
  cleanupScan: () => call<CleanupCategory[]>("cleanup_scan"),
  cleanupClean: (id: string) => call<number>("cleanup_clean", { id }),
  apps: () => call<DesktopApp[]>("pkg_apps"),
  icons: (paths: string[]) => call<(string | null)[]>("pkg_icons", { paths }),
  launch: (id: string) => call<void>("pkg_launch", { id }),
  installed: () => call<Installed>("pkg_installed"),
  pkgSearch: (query: string) => call<Package[]>("pkg_search", { query }),
  pkgDetails: (name: string) => call<AptDetails>("pkg_details", { name }),
  pkgInstall: (source: string, id: string) => call<string>("pkg_install", { source, id }),
  pkgRemove: (source: string, id: string) => call<string>("pkg_remove", { source, id }),
  orphans: () => call<string[]>("pkg_orphans"),
  autoremove: () => call<string>("pkg_autoremove"),
  pkgHistory: () => call<HistoryEntry[]>("pkg_history"),
  repositories: () => call<Repository[]>("pkg_repositories"),
  updates: () => call<{ updates: Update[]; listsAgeSecs: number | null }>("updates_list"),
  updatesRefresh: () => call<string>("updates_refresh"),
  updatesInstall: (source: string, names: string[]) => call<string>("updates_install", { source, names }),
  services: (user: boolean) => call<Service[]>("svc_list", { user }),
  serviceAction: (unit: string, verb: "start" | "stop" | "restart" | "enable" | "disable", user: boolean) => call<void>("svc_action", { unit, verb, user }),
  serviceDetails: (unit: string, user: boolean) => call<ServiceDetails>("svc_details", { unit, user }),
  timers: (user: boolean) => call<Timer[]>("svc_timers", { user }),
  boot: () => call<Boot>("svc_boot"),
  startup: () => call<[Autostart[], CronJob[]]>("startup_list"),
  startupSet: (id: string, enabled: boolean) => call<void>("startup_set", { id, enabled }),
  startupAdd: (name: string, command: string) => call<string>("startup_add", { name, command }),
  startupRemove: (id: string) => call<void>("startup_remove", { id }),
  hardware: () => call<Hardware>("hw_collect"),
  memoryModules: () => call<MemoryModule[]>("hw_memory_modules"),
  power: () => call<PowerInfo>("power_info"),
  setProfile: (profile: string) => call<void>("power_set_profile", { profile }),
  sleep: (kind: "suspend" | "hibernate") => call<void>("power_sleep", { kind }),
  setScreen: (timeouts: ScreenTimeouts) => call<void>("power_set_screen", { timeouts }),
  batteryHistory: (hours: number) => call<[number, number, string, number | null][]>("power_battery_history", { hours }),
  netOverview: () => call<NetOverview>("net_overview"),
  netConnection: (action: "up" | "down", name: string) => call<string>("net_connection", { action, name }),
  netWifi: (on: boolean | null, rescan: boolean) => call<void>("net_wifi", { on, rescan }),
  wifiConnect: (ssid: string, password: string | null, security: string, hidden = false) => call<string>("net_wifi_connect", { ssid, password, security, hidden }),
  wifiSaved: () => call<WifiSaved>("net_wifi_saved"),
  routerBattery: () => call<{ percent: number; approximate: boolean; charging: boolean | null; network: string | null } | null>("net_router_battery"),
  wifiProfile: (uuid: string, autoconnect: boolean, priority: number) => call<void>("net_wifi_profile", { uuid, autoconnect, priority }),
  wifiForget: (uuid: string) => call<void>("net_wifi_forget", { uuid }),
  wifiShare: (uuid: string) => call<WifiShare>("net_wifi_share", { uuid }),
  hotspot: (on: boolean, ssid?: string, password?: string) => call<void>("net_hotspot", { on, ssid: ssid ?? null, password: password ?? null }),
  sound: () => call<Sound>("sound_status"),
  /** The computer's own volume in percent, the one the volume keys change; null without a sound server. */
  soundLevel: () => call<SoundLevel | null>("sound_level"),
  soundSetLevel: (change: { volume?: number; mute?: boolean }) => call<void>("sound_set_level", { volume: change.volume ?? null, mute: change.mute ?? null }),
  onSoundLevel: (cb: (l: SoundLevel) => void): Promise<UnlistenFn> => (isTauri ? listen<SoundLevel>("output-level", (e) => cb(e.payload)) : Promise.resolve(() => {})),
  firmware: () => call<Firmware>("fw_status"),
  firmwareRefresh: () => call<void>("fw_refresh"),
  firmwareUpdate: (id: string) => call<string>("fw_update", { id }),
  dateTime: () => call<DateTimeInfo>("dt_status"),
  dateTimeSet: (change: { timezone?: string; ntp?: boolean; time?: string }) => call<void>("dt_set", { timezone: change.timezone ?? null, ntp: change.ntp ?? null, time: change.time ?? null }),
  setLanguage: (locale: string) => call<void>("dt_language", { locale }),
  setLayouts: (layouts: string[], switchKey: string | null) => call<void>("dt_layouts", { layouts, switchKey }),
  users: () => call<UsersInfo>("users_list"),
  userPassword: (user: string, password: string) => call<void>("users_password", { user, password }),
  userAdmin: (user: string, on: boolean) => call<void>("users_admin", { user, on }),
  userAdd: (name: string, fullName: string, password: string, admin: boolean) => call<void>("users_add", { name, fullName, password, admin }),
  userAutologin: (user: string | null) => call<void>("users_autologin", { user }),
  printing: () => call<Printing>("print_status"),
  printStart: () => call<void>("print_start"),
  printDiscover: () => call<FoundPrinter[]>("print_discover"),
  printAdd: (name: string, uri: string) => call<void>("print_add", { name, uri }),
  printAction: (action: "default" | "remove" | "test" | "enable" | "disable" | "cancel" | "cancel-all", target: string) => call<string>("print_action", { action, target }),
  brightness: () => call<{ device: string; percent: number } | null>("screen_brightness"),
  setBrightness: (percent: number) => call<void>("screen_set_brightness", { percent }),
  nightStatus: () => call<NightLight>("night_status"),
  nightSync: () => call<NightLight>("night_sync"),
  nightPreview: (kelvin: number) => call<void>("night_preview", { kelvin }),
  shares: () => call<[Share[], DiskImage[]]>("shares_list"),
  shareConnect: (uri: string, opts: { user?: string; password?: string; domain?: string; trustHost?: boolean }) => call<string>("shares_connect", { uri, user: opts.user ?? null, password: opts.password ?? null, domain: opts.domain ?? null, trustHost: !!opts.trustHost }),
  shareDisconnect: (uri: string) => call<void>("shares_disconnect", { uri }),
  imageMount: (path: string) => call<string>("image_mount", { path }),
  imageEject: (device: string) => call<void>("image_eject", { device }),
  batchRename: (items: [string, string][]) => call<number>("fs_batch_rename", { items }),
  dataUse: () => call<DataUse>("net_data_use"),
  dataUseReset: () => call<void>("net_data_use_reset"),
  hostsDns: () => call<HostsDns>("hosts_status"),
  hostsSet: (entries: HostEntry[]) => call<void>("hosts_set", { entries }),
  dnsSet: (uuid: string, servers: string[]) => call<void>("dns_set", { uuid, servers }),
  startupDisks: () => call<StartupDisks>("fstab_status"),
  fstabAdd: (uuid: string, mountpoint: string) => call<void>("fstab_add", { uuid, mountpoint }),
  fstabRemove: (line: number) => call<void>("fstab_remove", { line }),
  settingsExport: (path: string, browser: unknown) => call<void>("settings_export", { path, browser }),
  settingsImport: (path: string) => call<ImportSummary>("settings_import", { path }),
  quickOpen: () => call<void>("quick_open"),
  quickOpenDeck: (module?: string) => call<void>("quick_open_deck", { module: module ?? null }),
  soundUse: (kind: "output" | "input", name: string) => call<void>("sound_use", { kind, name }),
  soundSet: (kind: "output" | "input" | "app", target: string, change: { volume?: number; mute?: boolean; port?: string }) => call<void>("sound_set", { kind, target, volume: change.volume ?? null, mute: change.mute ?? null, port: change.port ?? null }),
  soundMoveApp: (stream: number, sink: string) => call<void>("sound_move_app", { stream, sink }),
  ping: (host: string, count: number) => call<string>("net_ping", { host, count }),
  traceroute: (host: string) => call<string>("net_traceroute", { host }),
  dns: (name: string, record: string) => call<string>("net_dns", { name, record }),
  connectivity: () => call<Check[]>("net_connectivity"),
  publicIp: () => call<string>("net_public_ip"),
  speedTest: () => call<Speed>("net_speed_test"),
  bluetooth: () => call<Bluetooth>("bt_status"),
  btAction: (action: "power-on" | "power-off" | "scan" | "connect" | "disconnect" | "pair" | "remove", mac?: string) => call<string>("bt_action", { action, mac }),
  firewall: () => call<Firewall>("sec_firewall"),
  ufwStatus: () => call<string>("sec_ufw_status"),
  ufwAction: (action: "enable" | "disable" | "allow" | "deny" | "limit" | "delete", opts: { port?: string; from?: string; number?: number } = {}) => call<string>("sec_ufw_action", { action, ...opts }),
  audit: () => call<Finding[]>("sec_audit"),
  authorizedKeys: () => call<AuthorizedKey[]>("sec_authorized_keys"),
  authLog: () => call<string>("sec_auth_log"),
  flatpakPermissions: () => call<[string, string][]>("sec_flatpak_permissions"),
  privacyHistory: () => call<HistoryFile[]>("privacy_history"),
  privacyClear: (id: string) => call<void>("privacy_clear", { id }),
  privacyDevices: () => call<DeviceUse[]>("privacy_devices"),
  clearDeckHistory: () => call<void>("privacy_clear_deck_history"),
  toolchains: () => call<Toolchain[]>("dev_toolchains"),
  venvs: () => call<{ path: string; python: string | null }[]>("dev_venvs"),
  env: () => call<EnvInfo>("dev_env"),
  setEnv: (key: string, value: string | null) => call<void>("dev_set_env", { key, value }),
  servers: () => call<LocalServer[]>("dev_servers"),
  repos: (sizes: boolean) => call<Repo[]>("dev_repos", { sizes }),
  repoDetails: (path: string) => call<RepoDetails>("dev_repo_details", { path }),
  gitConfig: () => call<[[string, string][], string | null]>("dev_git_config"),
  ssh: () => call<[SshKey[], SshHost[]]>("dev_ssh"),
  sshGenerate: (name: string, comment: string, passphrase: string) => call<string>("dev_ssh_generate", { name, comment, passphrase }),
  docker: () => call<DockerInfo>("dev_docker"),
  dockerAction: (kind: string, action: string, id: string) => call<string>("dev_docker_action", { kind, action, id }),
  dockerLogs: (id: string) => call<string>("dev_docker_logs", { id }),
  databases: () => call<[DbService[], [string, number][]]>("dev_databases"),
  ptyShells: () => call<[string[], string | null]>("pty_shells"),
  ptyOpen: (shell: string | null, cwd: string | null, cols: number, rows: number, sandbox: { network: boolean; files?: string[] } | null = null) => call<number>("pty_open", { shell, cwd, cols, rows, sandbox }),
  ptyWrite: (id: number, data: string) => call<void>("pty_write", { id, data }),
  ptyResize: (id: number, cols: number, rows: number) => call<void>("pty_resize", { id, cols, rows }),
  ptyClose: (id: number) => call<void>("pty_close", { id }),
  ptyCwd: (id: number) => call<string | null>("pty_cwd", { id }),
  logs: (query: LogQuery) => call<LogEntry[]>("logs_query", { query }),
  boots: () => call<{ index: number; first: number; last: number }[]>("logs_boots"),
  logFiles: () => call<{ path: string; size: number; modified: number | null }[]>("logs_files"),
  logTail: (path: string, lines: number) => call<string>("logs_tail", { path, lines }),
  logsFollow: (query: LogQuery) => call<void>("logs_follow", { query }),
  logsStop: () => call<void>("logs_stop"),
  onLogLines: (cb: (l: LogEntry[]) => void): Promise<UnlistenFn> => (isTauri ? listen<LogEntry[]>("log-lines", (e) => cb(e.payload)) : Promise.resolve(() => {})),
  health: () => call<HealthFinding[]>("health_check"),
  healthRepair: (repair: string) => call<void>("health_repair", { repair }),
  backupOverview: () => call<[BackupTools, BackupJob[], BackupRun[]]>("backup_overview"),
  backupSave: (job: BackupJob, password: string | null, remember: boolean) => call<number>("backup_save_job", { job, password, remember }),
  backupDelete: (id: number) => call<void>("backup_delete_job", { id }),
  backupRun: (jobId: number, action: "init" | "backup" | "list" | "check" | "prune" | "restore", password: string | null, extra?: string) => call<{ summary: string; snapshots: Snapshot[] | null }>("backup_run", { jobId, action, password, extra }),
  timeshiftList: () => call<string>("timeshift_snapshots"),
  timeshiftAction: (action: "create" | "delete", value: string) => call<string>("timeshift_action", { action, value }),
  rules: () => call<[Rule[], RuleRun[]]>("auto_list"),
  saveRule: (rule: Rule) => call<number>("auto_save", { rule }),
  deleteRule: (id: number) => call<void>("auto_delete", { id }),
  runRule: (id: number) => call<string>("auto_run_now", { id }),
  notifications: () => call<AppNotification[]>("notifications_list"),
  notificationsRead: () => call<void>("notifications_mark_read"),
  notificationsClear: () => call<void>("notifications_clear"),
  notificationsTest: () => call<void>("notifications_test"),
  onNotification: (cb: () => void): Promise<UnlistenFn> => (isTauri ? listen("notification", () => cb()) : Promise.resolve(() => {})),
  deskSettings: () => call<{ desktop: string; settings: DeskSetting[] }>("pers_settings"),
  setDeskSetting: (id: string, value: string | number | boolean) => call<void>("pers_set", { id, value }),
  wallpapers: () => call<{ current: string | null; available: string[] }>("pers_wallpapers"),
  wallpaperPreview: (path: string) => call<string>("pers_wallpaper_preview", { path }),
  setWallpaper: (path: string) => call<void>("pers_set_wallpaper", { path }),
  displays: () => call<{ supported: boolean; reason: string | null; outputs: DisplayOutput[]; scale: number | null }>("pers_displays"),
  setDisplay: (output: string, opts: { mode?: string; rate?: string; rotation?: string; primary?: boolean; off?: boolean }) => call<void>("pers_set_display", { output, mode: opts.mode ?? null, rate: opts.rate ?? null, rotation: opts.rotation ?? null, primary: !!opts.primary, off: !!opts.off }),
  setScale: (scale: number) => call<void>("pers_set_scale", { scale }),
  shortcuts: () => call<{ keys: string; command: string; editable: boolean }[]>("pers_shortcuts"),
  setShortcut: (keys: string, command: string | null) => call<void>("pers_set_shortcut", { keys, command }),
  launchSettings: (which: "panel" | "mouse" | "display" | "appearance") => call<void>("pers_launch", { which }),
  clipboard: () => call<[{ id: number; at: number; text: string; image: string | null; pinned: boolean }[], string[]]>("clip_list"),
  clipCopy: (id: number) => call<void>("clip_copy", { id }),
  clipPin: (id: number, pinned: boolean) => call<void>("clip_pin", { id, pinned }),
  clipDelete: (id: number | null) => call<void>("clip_delete", { id }),
  clipExclude: (apps: string[]) => call<void>("clip_set_excluded", { apps }),
  onClipboard: (cb: () => void): Promise<UnlistenFn> => (isTauri ? listen("clipboard", () => cb()) : Promise.resolve(() => {})),
  captureTools: () => call<{ screenshot: string | null; recorder: string | null; wayland: boolean; folder: string }>("capture_tools"),
  screenshot: (kind: "full" | "window" | "region", delay: number) => call<string>("shot_take", { kind, delay }),
  captures: () => call<{ path: string; size: number; at: number; video: boolean }[]>("shot_list"),
  recordStart: (audio: boolean) => call<string>("record_start", { audio }),
  recordStop: () => call<string>("record_stop"),
  recordStatus: () => call<string | null>("record_status"),
  qr: (text: string) => call<string>("qr_make", { text }),
  notes: () => call<{ id: number; title: string; body: string; updated: number }[]>("notes_list"),
  saveNote: (id: number | null, title: string, body: string) => call<number>("notes_save", { id, title, body }),
  deleteNote: (id: number) => call<void>("notes_delete", { id }),
  focusStatus: () => call<boolean | null>("focus_status"),
  focusToggle: (on: boolean) => call<void>("focus_toggle", { on }),
  workspaces: () => call<{ index: number; name: string; current: boolean; windows: [string, string][] }[]>("workspaces_list"),
  switchWorkspace: (index: number | null, window: string | null) => call<void>("workspace_switch", { index, window }),
  recentFiles: () => call<[string, number][]>("recent_list"),
  notify: (title: string, body: string) => call<void>("notify_now", { title, body }),
  trashList: () => call<TrashEntry[]>("trash_list"),
  trashRestore: (ids: string[]) => call<void>("trash_restore", { ids }),
  trashDelete: (ids: string[]) => call<number>("trash_delete", { ids }),
  trashEmpty: () => call<number>("trash_empty"),
  onMetrics: (cb: (m: Metrics) => void): Promise<UnlistenFn> => (isTauri ? listen<Metrics>("metrics", (e) => cb(e.payload)) : Promise.resolve(() => {})),
};

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Ask where to save, then write the text. Returns the path, or null if cancelled. */
export async function exportText(defaultName: string, contents: string): Promise<string | null> {
  const { save } = await import("@tauri-apps/plugin-dialog");
  const ext = defaultName.split(".").pop() ?? "txt";
  const path = await save({ defaultPath: defaultName, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
  if (!path) return null;
  await api.saveText(path, contents);
  return path;
}

/** URL the web view can load a local file from (images, video, audio), within the asset scope. */
export const assetUrl = (path: string) => convertFileSrc(path);

export const MEDIA = {
  image: /\.(png|jpe?g|gif|webp|svg|bmp|avif|ico)$/i,
  video: /\.(mp4|mkv|webm|mov|avi|m4v|ogv)$/i,
  audio: /\.(mp3|ogg|oga|opus|flac|wav|m4a|aac)$/i,
};
