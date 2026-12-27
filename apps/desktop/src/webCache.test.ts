import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { parseWebCacheState, pruneStaleWebCache, webBuildId } from "./webCache.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "zulv-web-cache-"));
  dirs.push(dir);
  return dir;
}

function assets(names: readonly string[]): string {
  const dir = join(tempDir(), "assets");
  mkdirSync(dir);
  for (const name of names) writeFileSync(join(dir, name), "x");
  return dir;
}

describe("webBuildId", () => {
  it("depends on the set of file names, not their order or content", () => {
    const a = assets(["index-AAAA.js", "index-BBBB.css"]);
    const b = assets(["index-BBBB.css", "index-AAAA.js"]);
    writeFileSync(join(b, "index-AAAA.js"), "different content");
    expect(webBuildId(a)).not.toBeNull();
    expect(webBuildId(a)).toBe(webBuildId(b));
  });

  it("changes when a file is renamed, added or removed", () => {
    const base = webBuildId(assets(["index-AAAA.js", "UsagePivot-CCCC.js"]));
    expect(webBuildId(assets(["index-AAAA.js", "UsagePivot-DDDD.js"]))).not.toBe(base);
    expect(webBuildId(assets(["index-AAAA.js", "UsagePivot-CCCC.js", "new-EEEE.js"]))).not.toBe(
      base,
    );
    expect(webBuildId(assets(["index-AAAA.js"]))).not.toBe(base);
  });

  it("sees files in subfolders", () => {
    const a = assets(["index-AAAA.js"]);
    const b = assets(["index-AAAA.js"]);
    mkdirSync(join(b, "fonts"));
    writeFileSync(join(b, "fonts", "katex-FFFF.woff2"), "x");
    expect(webBuildId(b)).not.toBe(webBuildId(a));
  });

  it("returns null when the folder cannot be read", () => {
    expect(webBuildId(join(tempDir(), "missing"))).toBeNull();
  });
});

describe("parseWebCacheState", () => {
  it("reads the recorded build", () => {
    expect(parseWebCacheState({ build: "0123abcd" })).toBe("0123abcd");
  });

  it.each([null, "x", 1, {}, { build: 1 }, { build: "" }])("treats %j as no record", (value) => {
    expect(parseWebCacheState(value)).toBeNull();
  });
});

describe("pruneStaleWebCache", () => {
  function setup(names: readonly string[] = ["index-AAAA.js"]) {
    const assetsDir = assets(names);
    const stateFile = join(tempDir(), "web-cache.json");
    let clears = 0;
    const clear = () => {
      clears += 1;
      return Promise.resolve();
    };
    return { assetsDir, stateFile, clear, clears: () => clears };
  }

  it("clears once for a build it has not seen, then leaves the cache alone", async () => {
    const { assetsDir, stateFile, clear, clears } = setup();
    expect(await pruneStaleWebCache({ assetsDir, stateFile, clear })).toBe("cleared");
    expect(await pruneStaleWebCache({ assetsDir, stateFile, clear })).toBe("current");
    expect(clears()).toBe(1);
  });

  it("clears again after the build changes", async () => {
    const { assetsDir, stateFile, clear, clears } = setup();
    await pruneStaleWebCache({ assetsDir, stateFile, clear });
    writeFileSync(join(assetsDir, "index-BBBB.js"), "x");
    rmSync(join(assetsDir, "index-AAAA.js"));
    expect(await pruneStaleWebCache({ assetsDir, stateFile, clear })).toBe("cleared");
    expect(clears()).toBe(2);
  });

  it("clears when the record is unreadable", async () => {
    const { assetsDir, stateFile, clear, clears } = setup();
    writeFileSync(stateFile, "{not json");
    expect(await pruneStaleWebCache({ assetsDir, stateFile, clear })).toBe("cleared");
    expect(clears()).toBe(1);
  });

  it("does not record the build when clearing fails, so the next start tries again", async () => {
    const { assetsDir, stateFile, clear, clears } = setup();
    const failing = () => Promise.reject(new Error("busy"));
    await expect(pruneStaleWebCache({ assetsDir, stateFile, clear: failing })).rejects.toThrow(
      "busy",
    );
    expect(existsSync(stateFile)).toBe(false);
    expect(await pruneStaleWebCache({ assetsDir, stateFile, clear })).toBe("cleared");
    expect(clears()).toBe(1);
  });

  it("skips without a readable assets folder", async () => {
    const { stateFile, clear, clears } = setup();
    const assetsDir = join(tempDir(), "missing");
    expect(await pruneStaleWebCache({ assetsDir, stateFile, clear })).toBe("skipped");
    expect(clears()).toBe(0);
    expect(existsSync(stateFile)).toBe(false);
  });

  it("still reports the clear when the record cannot be written", async () => {
    const { assetsDir, clear, clears } = setup();
    const stateFile = join(tempDir(), "no-such-folder", "web-cache.json");
    expect(await pruneStaleWebCache({ assetsDir, stateFile, clear })).toBe("cleared");
    expect(await pruneStaleWebCache({ assetsDir, stateFile, clear })).toBe("cleared");
    expect(clears()).toBe(2);
  });
});
