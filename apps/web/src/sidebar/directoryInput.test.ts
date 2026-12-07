import type { DirectoryEntry, Project } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  asDirectory,
  filterEntries,
  initialDirectory,
  separatorOf,
  splitPathInput,
} from "./directoryInput.ts";

const entry = (name: string): DirectoryEntry => ({ name, path: `/x/${name}`, isGit: false });
const project = (id: string, rootPath: string): Project => ({
  id,
  name: id,
  rootPath,
  isGit: false,
});

describe("splitPathInput", () => {
  it("splits at the last separator", () => {
    expect(splitPathInput("/a/b/pro")).toEqual({ dir: "/a/b/", filter: "pro" });
    expect(splitPathInput("/a/b/")).toEqual({ dir: "/a/b/", filter: "" });
    expect(splitPathInput("/")).toEqual({ dir: "/", filter: "" });
    expect(splitPathInput("C:\\Users\\me")).toEqual({ dir: "C:\\Users\\", filter: "me" });
    expect(splitPathInput("~")).toEqual({ dir: null, filter: "~" });
  });
});

describe("filterEntries", () => {
  const entries = ["Alpha", "beta", ".git", "my-alpha"].map(entry);
  it("hides dot directories unless asked", () => {
    expect(filterEntries(entries, "").map((e) => e.name)).toEqual(["Alpha", "beta", "my-alpha"]);
    expect(filterEntries(entries, ".").map((e) => e.name)).toEqual([".git"]);
  });
  it("puts prefix matches before substring matches, ignoring case", () => {
    expect(filterEntries(entries, "al").map((e) => e.name)).toEqual(["Alpha", "my-alpha"]);
    expect(filterEntries(entries, "zzz")).toEqual([]);
  });
});

describe("initialDirectory", () => {
  it("uses the parent of the newest real project", () => {
    expect(
      initialDirectory([
        project("a", "/work/a"),
        project("b", "/code/b"),
        { ...project("scratch", "/s"), id: "scratch" },
      ]),
    ).toBe("/code/");
    expect(initialDirectory([project("a", "/a")])).toBe("/");
  });
  it("falls back to home", () => {
    expect(initialDirectory([])).toBe("~/");
  });
});

describe("path helpers", () => {
  it("detects the separator and appends it once", () => {
    expect(separatorOf("C:\\a")).toBe("\\");
    expect(separatorOf("/a")).toBe("/");
    expect(asDirectory("/a", "/")).toBe("/a/");
    expect(asDirectory("/", "/")).toBe("/");
  });
});
