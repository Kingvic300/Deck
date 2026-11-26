import { File, FileArchive, FileAudio, FileCode, FileImage, FileText, FileVideo, Folder, FolderSymlink, Link2, FileCog, type LucideIcon } from "lucide-react";
import type { FileEntry } from "../../types/system";

const EXT: [RegExp, LucideIcon, string][] = [
  [/^(png|jpe?g|gif|webp|svg|bmp|ico|tiff?|avif|heic)$/, FileImage, "Image"],
  [/^(mp4|mkv|webm|avi|mov|wmv|flv|m4v)$/, FileVideo, "Video"],
  [/^(mp3|flac|ogg|opus|wav|m4a|aac)$/, FileAudio, "Audio"],
  [/^(zip|tar|gz|tgz|bz2|xz|zst|7z|rar|iso|deb|rpm|appimage)$/, FileArchive, "Archive"],
  [/^(rs|ts|tsx|js|jsx|py|go|c|h|cpp|hpp|java|kt|sh|zsh|bash|rb|php|cs|dart|lua|sql|html|css|json|toml|ya?ml|xml)$/, FileCode, "Code"],
  [/^(txt|md|log|csv|pdf|docx?|odt|rtf)$/, FileText, "Document"],
  [/^(conf|cfg|ini|desktop|service|rules)$/, FileCog, "Config"],
];

export function ext(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1).toLowerCase() : "";
}

export function iconFor(e: Pick<FileEntry, "kind" | "targetIsDir" | "name">): LucideIcon {
  if (e.kind === "dir") return Folder;
  if (e.kind === "symlink") return e.targetIsDir ? FolderSymlink : Link2;
  const x = ext(e.name);
  return EXT.find(([re]) => re.test(x))?.[1] ?? File;
}

export function typeLabel(e: FileEntry): string {
  if (e.kind === "dir") return "Folder";
  if (e.kind === "symlink") return e.targetIsDir ? "Link to folder" : "Link";
  if (e.kind === "other") return "Special file";
  const x = ext(e.name);
  const hit = EXT.find(([re]) => re.test(x));
  return hit ? `${hit[2]}${x ? ` (.${x})` : ""}` : x ? `.${x} file` : "File";
}

export const isDirLike = (e: FileEntry) => e.kind === "dir" || (e.kind === "symlink" && e.targetIsDir);
