import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { tempDir } from "../../test/helpers.ts";
import { MAX_READ_BYTES, readWorkspaceFile } from "./fileRead.ts";

describe("readWorkspaceFile", () => {
  it("读工作目录里的文件:相对路径或里面的绝对路径都行", async () => {
    const root = tempDir("ade-read-");
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", "app.ts"), "export {};\n");

    const expected = {
      path: "src/app.ts",
      content: "export {};\n",
      size: 11,
      truncated: false,
      binary: false,
    };
    expect(await readWorkspaceFile(root, "src/app.ts")).toEqual(expected);
    expect(await readWorkspaceFile(root, "./src/../src/app.ts")).toEqual(expected);
    expect(await readWorkspaceFile(root, join(root, "src", "app.ts"))).toEqual(expected);
  });

  it("工作目录外的(含符号链接指出去的)、不存在的、文件夹都拒绝", async () => {
    const outside = tempDir("ade-read-out-");
    writeFileSync(join(outside, "secret.txt"), "no");
    const root = tempDir("ade-read-");
    mkdirSync(join(root, "dir"));
    symlinkSync(join(outside, "secret.txt"), join(root, "link.txt"));

    await expect(
      readWorkspaceFile(root, "../" + outside.split("/").pop() + "/secret.txt"),
    ).rejects.toMatchObject({ code: expect.stringMatching(/not_found|invalid/) });
    await expect(readWorkspaceFile(root, join(outside, "secret.txt"))).rejects.toMatchObject({
      code: "invalid",
    });
    await expect(readWorkspaceFile(root, "link.txt")).rejects.toMatchObject({ code: "invalid" });
    await expect(readWorkspaceFile(root, "missing.ts")).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(readWorkspaceFile(root, "dir")).rejects.toMatchObject({ code: "invalid" });
    await expect(readWorkspaceFile(root, "")).rejects.toMatchObject({ code: "invalid" });
  });

  it("太大的只给开头;二进制不给内容", async () => {
    const root = tempDir("ade-read-");
    writeFileSync(join(root, "big.txt"), "x".repeat(MAX_READ_BYTES + 10));
    writeFileSync(join(root, "img.bin"), Buffer.from([0x89, 0x50, 0x00, 0x01]));

    const big = await readWorkspaceFile(root, "big.txt");
    expect(big).toMatchObject({ truncated: true, size: MAX_READ_BYTES + 10 });
    expect(big.content).toHaveLength(MAX_READ_BYTES);
    expect(await readWorkspaceFile(root, "img.bin")).toMatchObject({ binary: true, content: "" });
  });
});
