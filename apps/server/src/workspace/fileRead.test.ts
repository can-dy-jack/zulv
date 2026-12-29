import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { tempDir } from "../../test/helpers.ts";
import type { TurnItem } from "@zulv/contracts";
import {
  MAX_PREVIEW_IMAGE_BYTES,
  MAX_READ_BYTES,
  mentionsPath,
  readWorkspaceFile,
} from "./fileRead.ts";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
const item = (type: TurnItem["type"], text: string) => ({ type, text }) as TurnItem;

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

  it("图片整张给,太大的不给", async () => {
    const root = tempDir("ade-read-");
    writeFileSync(join(root, "a.png"), PNG);
    writeFileSync(
      join(root, "big.png"),
      Buffer.concat([PNG, Buffer.alloc(MAX_PREVIEW_IMAGE_BYTES)]),
    );

    expect(await readWorkspaceFile(root, "a.png")).toMatchObject({
      path: "a.png",
      binary: true,
      truncated: false,
      image: { mimeType: "image/png", data: PNG.toString("base64") },
    });
    const big = await readWorkspaceFile(root, "big.png");
    expect(big).toMatchObject({ truncated: true });
    expect(big.image).toBeUndefined();
  });

  it("工作目录外只给认可过的图片:认扩展名没用,要看文件头", async () => {
    const outside = tempDir("ade-read-out-");
    writeFileSync(join(outside, "shot.png"), PNG);
    writeFileSync(join(outside, "fake.png"), "token=secret");
    const root = tempDir("ade-read-");
    symlinkSync(join(outside, "shot.png"), join(root, "link.png"));
    const shot = join(outside, "shot.png");

    expect(await readWorkspaceFile(root, shot, () => true)).toMatchObject({
      path: realpathSync(shot),
      image: { mimeType: "image/png" },
    });
    for (const attempt of [
      () => readWorkspaceFile(root, shot, () => false),
      () => readWorkspaceFile(root, join(outside, "fake.png"), () => true),
      // 相对路径绕出去的不算
      () => readWorkspaceFile(root, "link.png", () => true),
    ])
      await expect(attempt()).rejects.toMatchObject({ code: "invalid" });
  });
});

describe("readWorkspaceFile 的视频", () => {
  const MP4 = Buffer.from("\0\0\0\x18ftypisom", "latin1");
  const url = (real: string, type: string) => `${type}:${real}`;

  it("不读内容,给播放地址;工作目录外同样要认可过、按文件头认", async () => {
    const outside = tempDir("ade-read-out-");
    writeFileSync(join(outside, "a.mp4"), MP4);
    writeFileSync(join(outside, "fake.mp4"), "token=secret");
    const root = tempDir("ade-read-");
    const clip = join(outside, "a.mp4");

    expect(await readWorkspaceFile(root, clip, () => true, url)).toMatchObject({
      binary: true,
      content: "",
      video: { mimeType: "video/mp4", url: `video/mp4:${realpathSync(clip)}` },
    });
    for (const attempt of [
      () => readWorkspaceFile(root, clip, () => false, url),
      () => readWorkspaceFile(root, join(outside, "fake.mp4"), () => true, url),
    ])
      await expect(attempt()).rejects.toMatchObject({ code: "invalid" });
  });
});

describe("mentionsPath", () => {
  it("agent 写过的才算,链接里编码过的也认", () => {
    const items = [
      item("user_message", "看看 /home/u/mine.png"),
      item("assistant_message", "[图](file:///home/u/%E6%88%AA%20%E5%9B%BE.png) 100%"),
      item("tool_call", "Read /home/u/b.png"),
    ];
    expect(mentionsPath(items, "/home/u/截 图.png")).toBe(true);
    expect(mentionsPath(items, "/home/u/b.png")).toBe(true);
    expect(mentionsPath(items, "/home/u/mine.png")).toBe(false);
    expect(mentionsPath(items, "/home/u/other.png")).toBe(false);
  });
});
