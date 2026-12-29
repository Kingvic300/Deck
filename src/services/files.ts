// The file manager's own commands: jobs, undo, archives, conversion, tags, rules, Git, sharing.
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { FileEntry } from "../types/system";
import { call, isTauri } from "./api";

export type Conflict = { src: string; dst: string; srcDir: boolean; dstDir: boolean; srcSize: number; dstSize: number; srcTime: number; dstTime: number };
export type Resolve = "replace" | "skip" | "keepBoth";
export type Job = {
  id: number;
  kind: string;
  title: string;
  phase: "running" | "asking" | "done" | "cancelled" | "failed";
  paused: boolean;
  items: number;
  totalItems: number;
  bytes: number;
  totalBytes: number;
  current: string;
  rate: number;
  error: string | null;
  needsPassword: boolean;
  question: Conflict[] | null;
  result: string[];
  notes: string[];
};
export type UndoState = { undo: string | null; redo: string | null };
export type ArchiveItem = { path: string; size: number; packed: number; isDir: boolean; modified: number | null; encrypted: boolean };
export type ArchiveListing = { items: ArchiveItem[]; truncated: boolean; editable: boolean; password: "required" | "wrong" | null };
export type ConvertTarget = { id: string; label: string; options: ("quality" | "size" | "metadata" | "bitrate")[] };
export type ConvertOptions = { quality?: number; maxSide?: number; keepMetadata?: boolean; bitrate?: number };
export type GitState = "modified" | "added" | "deleted" | "renamed" | "conflict" | "untracked" | "ignored";
export type GitView = { root: string; branch: string; ahead: number; behind: number; states: Record<string, GitState> };
export type Condition =
  | { kind: "extension" | "nameContains" | "nameLike"; value: string }
  | { kind: "largerMb" | "smallerMb" | "olderDays" | "newerDays"; value: number };
export type RuleAction = { kind: "move" | "copy"; folder: string } | { kind: "tag"; tag: string } | { kind: "trash" };
export type FolderRule = { id: number; name: string; enabled: boolean; folder: string; subfolders: boolean; all: boolean; conditions: Condition[]; action: RuleAction; auto: boolean };
export type Planned = { path: string; size: number; to: string | null };
export type Difference = "left" | "right" | "newerLeft" | "newerRight" | "different";
export type Peer = { id: string; name: string; os: string; trusted: boolean; link: string; estimate: number; rtt: number };
export type NearbyState = { on: boolean; visibility: "off" | "trusted" | "everyone"; peers: Peer[]; trusted: Peer[]; inbox: string };
export type NearbyOffer = { id: number; transfer: number; fromId: string; from: string; os: string; trusted: boolean; names: string[]; files: number; bytes: number };
export type NearbyEvent =
  | { kind: "peers"; peers: Peer[] }
  | { kind: "offer" | "receiving"; offer: NearbyOffer }
  | { kind: "progress"; transfer: number; done: number; total: number }
  | { kind: "finished"; transfer: number; ok: boolean; cancelled: boolean; error: string | null; paths: string[] }
  | { kind: "code"; peer: string; code: string }
  | { kind: "paired"; peer: string; ok: boolean }
  | { kind: "visibility"; visibility: NearbyState["visibility"] }
  | { kind: "speed"; peer: string; ok: boolean; up: number; down: number; rtt: number; error: string | null }
  | { kind: "status"; problem: string | null };

const on = <T>(name: string, cb: (v: T) => void): Promise<UnlistenFn> => (isTauri ? listen<T>(name, (e) => cb(e.payload)) : Promise.resolve(() => {}));

export const files = {
  jobs: () => call<Job[]>("files_jobs"),
  control: (id: number, action: "pause" | "resume" | "cancel" | "dismiss") => call<void>("files_job_control", { id, action }),
  answer: (id: number, answers: Resolve[] | null) => call<void>("files_job_answer", { id, answers }),
  transfer: (paths: string[], dest: string, mv: boolean) => call<number>("files_transfer", { paths, dest, mv }),
  duplicate: (paths: string[]) => call<number>("files_duplicate", { paths }),
  remove: (paths: string[]) => call<number>("files_delete", { paths }),
  undo: (redo: boolean) => call<string>("files_undo", { redo }),
  undoState: () => call<UndoState>("files_undo_state"),

  archiveList: (path: string, password: string | null) => call<ArchiveListing>("files_archive_list", { path, password }),
  archiveExtract: (path: string, dest: string, only: string[], password: string | null, named: boolean) => call<number>("files_archive_extract", { path, dest, only, password, named }),
  archiveCreate: (o: { paths: string[]; dest: string; name: string; format: string; level: number; password: string | null; volumeMb: number | null }) => call<number>("files_archive_create", o),
  archiveEdit: (path: string, action: "add" | "delete" | "rename" | "folder", items: string[], at: string, password: string | null) => call<number>("files_archive_edit", { path, action, items, at, password }),
  archivePeek: (path: string, inner: string, password: string | null) => call<string>("files_archive_peek", { path, inner, password }),

  convertTargets: (paths: string[]) => call<ConvertTarget[]>("files_convert_targets", { paths }),
  convert: (paths: string[], target: string, options: ConvertOptions) => call<number>("files_convert", { paths, target, options }),

  tags: () => call<Record<string, string[]>>("files_tags"),
  tag: (paths: string[], tag: string, on: boolean) => call<void>("files_tag", { paths, tag, on }),
  tagged: (tag: string) => call<FileEntry[]>("files_tagged", { tag }),
  git: (path: string) => call<GitView | null>("files_git", { path }),

  rules: () => call<FolderRule[]>("files_rules"),
  ruleSave: (rule: FolderRule) => call<number>("files_rule_save", { rule }),
  ruleDelete: (id: number) => call<void>("files_rule_delete", { id }),
  rulePreview: (rule: FolderRule) => call<Planned[]>("files_rule_preview", { rule }),
  ruleRun: (rule: FolderRule, paths: string[]) => call<number>("files_rule_run", { rule, paths }),

  clipSet: (paths: string[]) => call<void>("files_clip_set", { paths }),
  clipGet: () => call<{ files: string[]; other: "text" | "image" | null }>("files_clip_get"),
  clipPaste: (dest: string) => call<string>("files_clip_paste", { dest }),
  link: (paths: string[], dest: string) => call<void>("files_link", { paths, dest }),
  group: (paths: string[], name: string) => call<string>("files_group", { paths, name }),
  pictureInfo: (path: string) => call<{ width: number; height: number; bits: number } | null>("files_picture_info", { path }),
  compare: (left: string, right: string, contents: boolean, deep: boolean) => call<Record<string, Difference>>("files_compare", { left, right, contents, deep }),
  diff: (a: string, b: string) => call<string>("files_diff", { a, b }),

  nearby: () => call<NearbyState>("nearby_state"),
  nearbyEnable: (on: boolean) => call<NearbyState>("nearby_enable", { on }),
  nearbyDo: <T = unknown>(action: "visibility" | "send" | "accept" | "reject" | "pair" | "confirm" | "forget" | "cancel" | "speed", a: { id?: string; number?: number; paths?: string[]; yes?: boolean } = {}) => call<T>("nearby_do", { action, ...a }),

  onJob: (cb: (j: Job) => void) => on<Job>("files-job", cb),
  onUndo: (cb: (s: UndoState) => void) => on<UndoState>("files-undo", cb),
  onChanged: (cb: () => void) => on<null>("files-changed", cb),
  onNearby: (cb: (e: NearbyEvent) => void) => on<NearbyEvent>("files-nearby", cb),
};
