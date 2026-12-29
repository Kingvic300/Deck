import { describe, expect, it } from "vitest";
import { archiveChildren, archivePath, crumbs, fuzzy, HOME, locationName, parentLocation, parseArchive, resolveTyped } from "../src/features/file-manager/locations";
import { groupEntries, nextSort, sortEntries } from "../src/features/file-manager/sorting";
import { pressed } from "../src/features/file-manager/actions";
import { fromSession, restore, toSession } from "../src/features/file-manager/tabs";
import type { FileEntry } from "../src/types/system";

const f = (name: string, over: Partial<FileEntry> = {}): FileEntry => ({ name, path: `/d/${name}`, kind: "file", targetIsDir: false, size: 1, modified: 0, mode: 0, hidden: false, readable: true, ...over });

describe("locations", () => {
  it("goes up from a folder, an archive and a tag", () => {
    expect(parentLocation("/a/b")).toBe("/a");
    expect(parentLocation("/a")).toBe("/");
    expect(parentLocation("/")).toBeNull();
    expect(parentLocation(archivePath("/a/x.zip", "in/deep"))).toBe(archivePath("/a/x.zip", "in"));
    expect(parentLocation(archivePath("/a/x.zip", "in"))).toBe(archivePath("/a/x.zip"));
    expect(parentLocation(archivePath("/a/x.zip"))).toBe("/a");
    expect(parentLocation("tag:red")).toBe(HOME);
    expect(parseArchive("/a/b")).toBeNull();
    expect(locationName(archivePath("/a/x.zip"))).toBe("x.zip");
  });
  it("starts crumbs at the home folder", () => {
    expect(crumbs("/home/me/docs", "/home/me").map((c) => c.to)).toEqual(["/home/me", "/home/me/docs"]);
    expect(crumbs("/home/meow", "/home/me").map((c) => c.name)).toEqual(["/", "home", "meow"]);
    expect(crumbs(archivePath("/home/me/x.zip", "a"), "/home/me").map((c) => c.name)).toEqual(["me", "x.zip", "a"]);
  });
  it("reads typed addresses", () => {
    expect(resolveTyped("~/a/../b", "/x", "/home/me")).toBe("/home/me/b");
    expect(resolveTyped("sub", "/x", "/home/me")).toBe("/x/sub");
    expect(resolveTyped("file:///a%20b", "/x", null)).toBe("/a b");
    expect(resolveTyped("../../../..", "/x", null)).toBe("/");
  });
  it("lists a folder in an archive, with folders that are only implied", () => {
    const items = [{ path: "a/b/c.txt", size: 3, isDir: false, modified: 1 }, { path: "a/", size: 0, isDir: true, modified: 2 }, { path: "./top", size: 1, isDir: false, modified: 1 }];
    expect(archiveChildren(items, "").map((x) => [x.name, x.isDir])).toEqual([["a", true], ["top", false]]);
    expect(archiveChildren(items, "a")).toEqual([{ name: "b", path: "a/b", isDir: true, size: 0, modified: null }]);
  });
  it("ranks a straight match before scattered letters", () => {
    expect(fuzzy("doc", "Documents")!).toBeLessThan(fuzzy("doc", "Desktop/other/c")!);
    expect(fuzzy("xyz", "Documents")).toBeNull();
  });
});

describe("sorting", () => {
  it("sorts by several keys, folders first", () => {
    const list = [f("b10", { size: 2 }), f("b2", { size: 2 }), f("a", { size: 9 }), f("z", { kind: "dir" })];
    expect(sortEntries(list, [{ key: "size", dir: -1 }, { key: "name", dir: 1 }]).map((e) => e.name)).toEqual(["z", "a", "b2", "b10"]);
  });
  it("turns, replaces and adds keys", () => {
    expect(nextSort([{ key: "name", dir: 1 }], "name", false)).toEqual([{ key: "name", dir: -1 }]);
    expect(nextSort([{ key: "name", dir: 1 }], "size", false)).toEqual([{ key: "size", dir: 1 }]);
    expect(nextSort([{ key: "name", dir: 1 }], "size", true)).toEqual([{ key: "name", dir: 1 }, { key: "size", dir: 1 }]);
  });
  it("groups by date and tag", () => {
    const now = new Date(2026, 5, 15, 12).getTime();
    const g = groupEntries([f("old", { modified: 0 }), f("new", { modified: now - 1000 })], "modified", {}, now)!;
    expect(g.map((x) => x.label)).toEqual(["Today", "Older"]);
    expect(groupEntries([f("a"), f("b")], "tag", { "/d/b": ["red"] })!.map((x) => x.label)).toEqual(["Red", "No tag"]);
    expect(groupEntries([f("a")], "none", {})).toBeNull();
  });
});

describe("keys and sessions", () => {
  it("matches combos exactly", () => {
    const k = (key: string, o = {}) => ({ key, code: "", ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...o });
    expect(pressed(k("N", { ctrlKey: true, shiftKey: true }), "Ctrl+Shift+N")).toBe(true);
    expect(pressed(k("n", { ctrlKey: true }), "Ctrl+Shift+N")).toBe(false);
    expect(pressed(k("Delete", { shiftKey: true }), "Delete")).toBe(false);
    expect(pressed(k("!", { ctrlKey: true, shiftKey: true, code: "Digit1" }), "Ctrl+Shift+1")).toBe(true);
    expect(pressed(k(" "), "Space")).toBe(true);
  });
  it("keeps the open tab through a session and ignores broken ones", () => {
    const s = toSession({ tabs: [{ id: 7, left: "/a", right: "/a" }, { id: 9, left: "/b", right: "/c", pinned: true }], active: 9, dual: true });
    const back = fromSession(JSON.parse(JSON.stringify(s)))!;
    expect(back.tabs.find((t) => t.id === back.active)).toMatchObject({ left: "/b", right: "/c", pinned: true });
    expect(back.dual).toBe(true);
    expect(fromSession(null)).toBeNull();
    expect(fromSession({ tabs: [{ left: 3 }] })).toBeNull();
  });
  it("restores the last run once", () => {
    expect(restore({ tabs: [{ left: "/a", right: "/a" }], active: 0, dual: false })?.tabs).toHaveLength(1);
    expect(restore({ tabs: [{ left: "/x", right: "/x" }], active: 0, dual: false })?.tabs[0].left).toBe("/a");
  });
});
