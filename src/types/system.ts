// Mirrors the Rust types in src-tauri/src/{environment,monitoring}. Keep in sync.

export interface Distro {
  id: string;
  idLike: string[];
  name: string;
  prettyName: string;
  version: string | null;
  family: "debian" | "fedora" | "arch" | "suse" | "unknown";
}

export interface Desktop {
  kind: "xfce" | "gnome" | "kde" | "other" | "unknown";
  raw: string | null;
  sessionType: string | null;
}

export interface Tool {
  name: string;
  purpose: string;
  path: string | null;
  package: string | null;
}

export interface Capabilities {
  systemd: boolean;
  battery: boolean;
  hwmonSensors: number;
  thermalZones: number;
  cpufreq: boolean;
  pressureStall: boolean;
  polkit: boolean;
}

export interface Environment {
  hostname: string | null;
  username: string | null;
  home: string | null;
  shell: string | null;
  kernel: string | null;
  arch: string;
  distro: Distro;
  desktop: Desktop;
  packageManagers: Tool[];
  tools: Tool[];
  capabilities: Capabilities;
}

export interface CpuMetrics {
  usage: number;
  cores: number[];
  model: string;
  frequencyMhz: number;
  governor: string | null;
  load: [number, number, number];
  temperature: number | null;
  pressure: number | null;
}

export interface MemoryMetrics {
  total: number;
  used: number;
  available: number;
  cached: number;
  buffers: number;
  swapTotal: number;
  swapUsed: number;
  pressure: number | null;
}

export interface Mount {
  device: string;
  mountPoint: string;
  fileSystem: string;
  total: number;
  available: number;
  removable: boolean;
  readOnly: boolean;
}

export interface DiskIo {
  name: string;
  readBps: number;
  writeBps: number;
  busy: number;
  latencyMs: number | null;
}

export interface NetIo {
  name: string;
  rxBps: number;
  txBps: number;
  rxTotal: number;
  txTotal: number;
}

export interface Temperature {
  chip: string;
  label: string;
  celsius: number;
  high: number | null;
  critical: number | null;
}

export interface Fan {
  chip: string;
  label: string;
  rpm: number;
}

export interface Battery {
  name: string;
  model: string | null;
  manufacturer: string | null;
  technology: string | null;
  status: string;
  percent: number | null;
  powerWatts: number | null;
  energyNowWh: number | null;
  energyFullWh: number | null;
  energyFullDesignWh: number | null;
  healthPercent: number | null;
  cycleCount: number | null;
  acOnline: boolean | null;
}

export interface Metrics {
  timestamp: number;
  uptime: number;
  processCount: number;
  cpu: CpuMetrics;
  memory: MemoryMetrics;
  mounts: Mount[];
  disks: DiskIo[];
  network: NetIo[];
  temperatures: Temperature[];
  fans: Fan[];
  batteries: Battery[];
  gpus: Gpu[];
}

export interface Gpu {
  card: string;
  name: string;
  vendor: string;
  driver: string | null;
  pciSlot: string | null;
  busyPercent: number | null;
  vramUsed: number | null;
  vramTotal: number | null;
  freqMhz: number | null;
  maxFreqMhz: number | null;
  temperature: number | null;
  powerWatts: number | null;
}

export interface Operation {
  id: number;
  at: number;
  module: string;
  action: string;
  target: string | null;
  outcome: string;
  detail: string | null;
}

export interface AppError {
  kind: "permission" | "not_found" | "io" | "database" | "json" | "invalid_input" | "unsupported" | "other";
  message: string;
}

export interface FileEntry {
  name: string;
  path: string;
  kind: "dir" | "file" | "symlink" | "other";
  targetIsDir: boolean;
  size: number;
  modified: number | null;
  mode: number;
  hidden: boolean;
  readable: boolean;
}

export interface Listing {
  path: string;
  parent: string | null;
  entries: FileEntry[];
  hiddenCount: number;
  writable: boolean;
}

export interface FileProperties {
  entry: FileEntry;
  permissions: string;
  octal: string;
  owner: string;
  group: string;
  uid: number;
  gid: number;
  linkTarget: string | null;
  hardLinks: number;
  inode: number;
  device: number;
  accessed: number | null;
  created: number | null;
  children: number | null;
}

export interface Place {
  id: string;
  label: string;
  path: string;
}

export interface TrashEntry {
  id: string;
  name: string;
  originalPath: string;
  deletedAt: number;
  isDir: boolean;
  size: number | null;
  entries: number | null;
}

export type Preview =
  | { kind: "text"; text: string; truncated: boolean }
  | { kind: "image"; dataUrl: string }
  | { kind: "binary" }
  | { kind: "tooLarge"; size: number };

export interface SearchResult {
  entries: FileEntry[];
  scanned: number;
  truncated: boolean;
  cancelled: boolean;
}

export interface DirSize {
  bytes: number;
  files: number;
  dirs: number;
  unreadable: number;
  cancelled: boolean;
}

export interface ProcessRow {
  pid: number;
  ppid: number | null;
  name: string;
  command: string;
  user: string;
  uid: number | null;
  cpu: number;
  memory: number;
  status: string;
  nice: number | null;
  threads: number;
  startTime: number;
  readBps: number;
  writeBps: number;
}

export interface Socket {
  protocol: "tcp" | "tcp6" | "udp" | "udp6";
  localAddress: string;
  localPort: number;
  remoteAddress: string;
  remotePort: number;
  state: string;
  uid: number;
  inode: number;
  pid: number | null;
  process: string | null;
}

export interface ProcessDetails {
  pid: number;
  exe: string | null;
  cwd: string | null;
  cmdline: string[];
  environCount: number;
  openFiles: { fd: number; target: string }[] | null;
  sockets: Socket[];
  limits: string | null;
  cgroup: string | null;
  oomScore: number | null;
  restricted: boolean;
}

export interface BlockDevice {
  name: string;
  path: string;
  kind: string;
  size: number;
  fsType: string | null;
  fsVersion: string | null;
  label: string | null;
  uuid: string | null;
  mountpoints: string[];
  model: string | null;
  serial: string | null;
  transport: string | null;
  removable: boolean;
  readOnly: boolean;
  rotational: boolean;
  fsUsed: number | null;
  fsAvail: number | null;
  partType: string | null;
  children: BlockDevice[];
}

/** A process keeping a mounted drive busy, so it cannot be ejected. */
export interface BusyProcess {
  pid: number;
  name: string;
  path: string;
}

export interface Smart {
  device: string;
  passed: boolean | null;
  model: string | null;
  serial: string | null;
  firmware: string | null;
  temperature: number | null;
  powerOnHours: number | null;
  powerCycles: number | null;
  percentageUsed: number | null;
  availableSpare: number | null;
  mediaErrors: number | null;
  reallocatedSectors: number | null;
  pendingSectors: number | null;
  dataWrittenBytes: number | null;
  messages: string[];
}

export interface Benchmark {
  directory: string;
  size: number;
  writeBps: number;
  readBps: number;
  readCached: boolean;
}

export interface SizeNode {
  name: string;
  path: string;
  size: number;
  files: number;
  isDir: boolean;
}

export interface Analysis {
  path: string;
  total: number;
  children: SizeNode[];
  cancelled: boolean;
}

export interface FoundFile {
  path: string;
  size: number;
  modified: number | null;
}

export interface DuplicateGroup {
  size: number;
  hash: string;
  files: FoundFile[];
}

export interface Scan<T> {
  items: T;
  cancelled: boolean;
}
export interface SoundDevice {
  index: number;
  name: string;
  description: string;
  volume: number;
  mute: boolean;
  isDefault: boolean;
  bus: string | null;
  icon: string | null;
  activePort: string | null;
  ports: { name: string; description: string; available: boolean }[];
}
export interface SoundApp {
  index: number;
  app: string;
  media: string | null;
  binary: string | null;
  icon: string | null;
  volume: number;
  mute: boolean;
  sink: number;
  corked: boolean;
}
export interface SoundLevel {
  volume: number;
  mute: boolean;
}
export interface Sound {
  available: boolean;
  server: string | null;
  outputs: SoundDevice[];
  inputs: SoundDevice[];
  apps: SoundApp[];
}
export interface WifiSaved {
  networks: { uuid: string; name: string; ssid: string; autoconnect: boolean; priority: number; active: boolean }[];
  hotspot: { ssid: string; active: boolean } | null;
  device: string | null;
}
export interface WifiShare {
  ssid: string;
  password: string | null;
  svg: string;
}
export interface Firmware {
  available: boolean;
  note: string | null;
  devices: {
    id: string;
    name: string;
    vendor: string | null;
    version: string | null;
    summary: string | null;
    updatable: boolean;
    internal: boolean;
    update: { version: string; summary: string | null; notes: string | null; size: number | null; urgency: string | null; needsReboot: boolean } | null;
  }[];
}
export interface DateTimeInfo {
  timezone: string;
  ntp: boolean;
  canNtp: boolean;
  synchronized: boolean;
  localRtc: boolean;
  timezones: string[];
  language: string | null;
  locales: string[];
  supported: string[];
  layouts: string[];
  switchKey: string | null;
  allLayouts: { code: string; name: string }[];
  x11: boolean;
}
export interface UsersInfo {
  users: { name: string; uid: number; fullName: string | null; home: string; shell: string; admin: boolean; current: boolean; autologin: boolean; groups: string[] }[];
  adminGroup: string;
  displayManager: string | null;
  autologinSupported: boolean;
  autologinLocked: boolean;
}
export interface Printing {
  installed: boolean;
  running: boolean;
  printers: { name: string; state: "idle" | "printing" | "disabled"; detail: string | null; uri: string | null; isDefault: boolean; accepting: boolean }[];
  jobs: { id: string; printer: string; user: string; size: number; submitted: string }[];
}
export interface FoundPrinter {
  uri: string;
  name: string;
  kind: "network" | "usb";
}
export interface NightLight {
  method: "gnome" | "xrandr" | null;
  applied: number;
  active: boolean;
}
export interface Share {
  path: string;
  label: string;
  kind: string;
  uri: string | null;
}
export interface DiskImage {
  device: string;
  file: string;
  mount: string | null;
}
export interface DataUse {
  apps: { app: string; pids: number[]; connections: number; downBps: number; upBps: number; downTotal: number; upTotal: number }[];
  sinceSecs: number;
}
export interface HostEntry {
  ip: string;
  name: string;
}
export interface HostsDns {
  entries: HostEntry[];
  system: HostEntry[];
  dns: { uuid: string; connection: string; device: string | null; servers: string[]; active: string[] }[];
}
export interface StartupDisks {
  entries: { line: number; source: string; device: string | null; label: string | null; mountpoint: string; fstype: string; options: string; mounted: boolean; protected: boolean; byDeck: boolean }[];
  candidates: { device: string; uuid: string; fstype: string; label: string | null; size: string; mountpoint: string | null }[];
  backup: string | null;
}
export interface ImportSummary {
  settings: number;
  skippedSettings: string[];
  automations: number;
  disabledAutomations: number;
  notes: number;
  cdHistory: boolean;
  browser: unknown;
}
export interface ScanProgress {
  phase: "listing" | "comparing";
  items: number;
  bytes: number;
  done: number;
  total: number;
  current: string;
}

export interface CleanupCategory {
  id: string;
  label: string;
  description: string;
  paths: string[];
  size: number;
  items: number;
  needsPassword: boolean;
  available: boolean;
  effect: string;
}

export interface Package {
  source: "apt" | "flatpak" | "snap" | "appimage";
  id: string;
  name: string;
  version: string;
  size: number | null;
  summary: string;
  manual: boolean | null;
  origin: string | null;
}
export interface DesktopApp {
  id: string;
  name: string;
  comment: string | null;
  exec: string | null;
  icon: string | null;
  iconPath: string | null;
  categories: string[];
  path: string;
  source: string;
}
export interface Installed {
  apt: Package[] | null;
  flatpak: Package[] | null;
  snap: Package[] | null;
  appimage: Package[];
}
export interface AptDetails {
  show: string;
  depends: string[];
  requiredBy: string[];
}
export interface HistoryEntry {
  date: string;
  command: string | null;
  action: string;
  packages: string[];
  requestedBy: string | null;
}
export interface Repository {
  file: string;
  line: string;
  enabled: boolean;
}
export interface Update {
  source: "apt" | "flatpak" | "snap";
  name: string;
  current: string | null;
  available: string;
  origin: string | null;
  security: boolean;
}
export interface Service {
  unit: string;
  description: string;
  load: string;
  active: string;
  sub: string;
  enabled: string | null;
  user: boolean;
}
export interface ServiceDetails {
  status: string;
  properties: [string, string][];
  requires: string[];
  requiredBy: string[];
  logs: string;
}
export interface Timer {
  unit: string;
  activates: string;
  next: number | null;
  last: number | null;
}
export interface Boot {
  summary: string;
  defaultTarget: string;
  blame: [string, number][];
  criticalChain: string;
}
export interface Autostart {
  id: string;
  name: string;
  exec: string;
  comment: string | null;
  enabled: boolean;
  scope: "user" | "system";
  onlyIn: string | null;
  path: string;
}
export interface CronJob {
  source: string;
  schedule: string;
  user: string | null;
  command: string;
}
export interface HwDevice {
  slot: string;
  class: string;
  vendor: string;
  name: string;
  driver: string | null;
}
export interface Hardware {
  cpu: [string, string][];
  system: [string, string][];
  memoryTotal: number;
  pci: HwDevice[];
  usb: HwDevice[];
  displays: { output: string; connected: boolean; primary: boolean; resolution: string | null; refresh: string | null; sizeMm: string | null; modes: string[] }[];
  network: { name: string; mac: string | null; driver: string | null; kind: string; state: string | null; speedMbps: number | null }[];
  input: string[];
  sound: string[];
  bluetooth: string[];
  firmware: [string, string][];
  missing: string[];
}
export interface MemoryModule {
  locator: string;
  size: string;
  kind: string;
  speed: string;
  manufacturer: string;
  partNumber: string;
}
export interface ScreenTimeouts {
  blankOnAc: number;
  blankOnBattery: number;
  offOnAc: number | null;
  offOnBattery: number | null;
}
export interface PowerInfo {
  profiles: string[] | null;
  activeProfile: string | null;
  profileDriver: string | null;
  tlp: boolean;
  canSuspend: boolean;
  canHibernate: boolean;
  screen: ScreenTimeouts | null;
  desktop: string;
}

export interface NetInterface {
  name: string;
  kind: string;
  state: string;
  mac: string | null;
  mtu: number;
  addresses: string[];
  speedMbps: number | null;
  rxBytes: number;
  txBytes: number;
  rxErrors: number;
  txErrors: number;
  driver: string | null;
}
export interface NetOverview {
  interfaces: NetInterface[];
  gateway: string | null;
  gatewayDevice: string | null;
  dns: string[];
  hostname: string | null;
  wifi: { active: boolean; ssid: string; signal: number; security: string; channel: string; rate: string; bssid: string }[];
  connections: { name: string; kind: string; device: string | null; active: boolean; vpn: boolean }[];
  neighbours: { ip: string; mac: string | null; device: string; state: string }[];
  wifiEnabled: boolean | null;
  networkManager: boolean;
}
export interface Check {
  name: string;
  ok: boolean;
  detail: string;
}
export interface Speed {
  downloadBps: number;
  uploadBps: number;
  latencyMs: number | null;
}
export interface BtDevice {
  mac: string;
  name: string;
  paired: boolean;
  connected: boolean;
  trusted: boolean;
  icon: string | null;
  battery: number | null;
}
export interface Bluetooth {
  available: boolean;
  controller: string | null;
  powered: boolean;
  discoverable: boolean;
  devices: BtDevice[];
}

export interface Firewall {
  ufwInstalled: boolean;
  enabled: boolean | null;
  otherTools: string[];
}
export interface Finding {
  id: string;
  title: string;
  severity: "issue" | "risk" | "info" | "ok";
  evidence: string[];
  cause: string | null;
  recommendation: string | null;
}
export interface AuthorizedKey {
  kind: string;
  comment: string;
  fingerprint: string | null;
}
export interface HistoryFile {
  id: string;
  label: string;
  path: string;
  size: number;
  entries: number;
}
export interface DeviceUse {
  device: string;
  kind: "camera" | "microphone";
  pid: number;
  process: string;
}

export interface Toolchain {
  name: string;
  group: string;
  path: string | null;
  version: string | null;
  package: string;
}
export interface EnvInfo {
  variables: [string, string][];
  path: { dir: string; exists: boolean; duplicate: boolean; programs: number }[];
  managed: [string, string][];
  managedFile: string;
}
export interface LocalServer {
  port: number;
  address: string;
  protocol: string;
  pid: number | null;
  process: string | null;
  command: string | null;
  cwd: string | null;
  url: string | null;
}
export interface Repo {
  path: string;
  name: string;
  branch: string | null;
  changes: number;
  ahead: number;
  behind: number;
  lastCommit: string | null;
  lastCommitAt: number | null;
  remote: string | null;
  artifacts: [string, number][];
}
export interface RepoDetails {
  status: string;
  log: [string, string, string, number][];
  branches: string[];
  remotes: string;
}
export interface SshKey {
  path: string;
  kind: string;
  bits: number | null;
  fingerprint: string;
  comment: string;
  publicKey: string;
  hasPrivate: boolean;
}
export interface SshHost {
  alias: string;
  hostName: string | null;
  user: string | null;
  port: string | null;
  identity: string | null;
}
export interface DockerInfo {
  available: boolean;
  error: string | null;
  containers: Record<string, string>[];
  images: Record<string, string>[];
  volumes: Record<string, string>[];
  networks: Record<string, string>[];
  stats: Record<string, string>[];
  compose: Record<string, string>[];
  disk: Record<string, string>[];
}
export interface DbService {
  name: string;
  unit: string | null;
  active: string | null;
  port: number;
  listening: boolean;
  process: string | null;
  client: string | null;
  connect: string;
}

export interface LogEntry {
  at: number;
  priority: number;
  unit: string | null;
  identifier: string | null;
  pid: string | null;
  message: string;
}
export interface LogQuery {
  source: "all" | "kernel" | "auth" | "user";
  priority?: number;
  unit?: string;
  grep?: string;
  since?: string;
  until?: string;
  boot?: number;
  limit?: number;
}
export interface HealthFinding {
  id: string;
  title: string;
  severity: "critical" | "warning" | "ok" | "unknown";
  evidence: string[];
  cause: string | null;
  action: string | null;
  open: string | null;
  repair: string | null;
}

export interface BackupJob {
  id: number;
  name: string;
  tool: "restic" | "borg";
  repository: string;
  sources: string[];
  excludes: string[];
  schedule: "manual" | "daily" | "weekly";
  keepDaily: number;
  keepWeekly: number;
  keepMonthly: number;
  lastRun: number | null;
  lastStatus: string | null;
  keyring: boolean;
}
export interface BackupRun {
  id: number;
  jobId: number;
  action: string;
  started: number;
  finished: number | null;
  status: string;
  output: string;
}
export interface BackupTools {
  restic: string | null;
  borg: string | null;
  timeshift: string | null;
  secretTool: boolean;
}
export interface Snapshot {
  id: string;
  time: string;
  paths: string[];
  hostname: string | null;
}
export type Trigger =
  | { kind: "storageBelow"; mount: string; percent: number }
  | { kind: "cpuTempAbove"; celsius: number }
  | { kind: "cpuAbove"; percent: number; minutes: number }
  | { kind: "memoryAbove"; percent: number }
  | { kind: "serviceFailed"; unit: string | null }
  | { kind: "driveRemoved" }
  | { kind: "processMissing"; name: string }
  | { kind: "interval"; minutes: number }
  | { kind: "daily"; time: string }
  | { kind: "batteryBelow"; percent: number };
export type AutoAction =
  | { kind: "notify"; message: string }
  | { kind: "runBackup"; jobId: number }
  | { kind: "runCommand"; command: string }
  | { kind: "writeReport" }
  | { kind: "clearCache"; category: string }
  | { kind: "syncFolder"; source: string; destination: string };
export interface Rule {
  id: number;
  name: string;
  enabled: boolean;
  trigger: Trigger;
  action: AutoAction;
  cooldownMinutes: number;
  lastRun: number | null;
}
export interface RuleRun {
  id: number;
  ruleId: number;
  at: number;
  status: string;
  detail: string;
}
export interface AppNotification {
  id: number;
  at: number;
  title: string;
  body: string;
  source: string;
  read: boolean;
}

export interface DeskSetting {
  id: string;
  group: string;
  label: string;
  help: string | null;
  kind: "choice" | "bool" | "int" | "text";
  value: string | number | boolean;
  options: string[];
  min: number | null;
  max: number | null;
  unit: string | null;
}
export interface DisplayOutput {
  name: string;
  connected: boolean;
  active: boolean;
  primary: boolean;
  size: string | null;
  rate: string | null;
  position: string | null;
  rotation: string;
  modes: { size: string; rates: string[] }[];
}

// File viewer (src-tauri/src/filesystem/viewer.rs)
export interface Run {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
}
export type DocBlock =
  | { type: "heading"; level: number; runs: Run[] }
  | { type: "paragraph"; runs: Run[] }
  | { type: "listItem"; level: number; runs: Run[] }
  | { type: "table"; rows: string[][] }
  | { type: "image"; src: string };
export interface SheetData {
  name: string;
  rows: string[][];
  totalRows: number;
  totalCols: number;
}
export interface SlideData {
  title: string | null;
  lines: [number, string][];
}
export interface ArchiveEntry {
  name: string;
  size: number;
  dir: boolean;
}
export type Viewable =
  | { kind: "image" | "video" | "audio" | "pdf" | "font" | "empty" | "folder" }
  | { kind: "text"; text: string; truncated: boolean; lang: string | null; lines: number }
  | { kind: "markdown"; text: string; truncated: boolean }
  | { kind: "document"; blocks: DocBlock[]; format: string }
  | { kind: "sheets"; sheets: SheetData[]; format: string }
  | { kind: "slides"; slides: SlideData[]; format: string }
  | { kind: "archive"; entries: ArchiveEntry[]; total: number; format: string }
  | { kind: "binary"; hex: string; description: string | null };
export interface Downloaded {
  path: string;
  name: string;
  size: number;
}
