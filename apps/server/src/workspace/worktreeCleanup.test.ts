import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { tempDir } from "../../test/helpers.ts";
import { directoryBytes } from "./worktreeCleanup.ts";

describe("directoryBytes", () => {
  it("adds up the files below, without following links", async () => {
    const root = tempDir("zulv-usage-");
    mkdirSync(join(root, "src", "deep"), { recursive: true });
    writeFileSync(join(root, "a.txt"), "12345");
    writeFileSync(join(root, "src", "b.txt"), "123");
    writeFileSync(join(root, "src", "deep", "c.txt"), "1");
    // 链到外面的大文件、大目录(pnpm 的 node_modules 那样)不算
    const outside = tempDir("zulv-usage-outside-");
    writeFileSync(join(outside, "big.bin"), Buffer.alloc(4096));
    symlinkSync(join(outside, "big.bin"), join(root, "link.bin"));
    symlinkSync(outside, join(root, "linked-dir"));
    expect(await directoryBytes(root)).toBe(9);
  });

  it("gives up (null) when it runs out of time", async () => {
    const root = tempDir("zulv-usage-");
    writeFileSync(join(root, "a.txt"), "1");
    expect(await directoryBytes(root, -1)).toBeNull();
  });

  it("counts a missing directory as empty", async () => {
    expect(await directoryBytes(join(tempDir("zulv-usage-"), "gone"))).toBe(0);
  });
});
