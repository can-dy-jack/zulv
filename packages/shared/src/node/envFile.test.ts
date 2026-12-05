import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { defaultEnvFiles, loadEnvFiles } from "./envFile.ts";

function file(content: string): string {
  const path = join(mkdtempSync(join(tmpdir(), "zulv-env-")), ".env");
  writeFileSync(path, content);
  return path;
}

test("只加载 ZULV_ 变量,引号和注释按 dotenv 规则处理", () => {
  const env: NodeJS.ProcessEnv = {};
  const loaded = loadEnvFiles(env, [
    file('# 注释\nZULV_PORT=1234\nZULV_HOME="/tmp/my zulv"\nOPENAI_API_KEY=secret\n'),
  ]);
  expect(env).toEqual({ ZULV_PORT: "1234", ZULV_HOME: "/tmp/my zulv" });
  expect(loaded.toSorted()).toEqual(["ZULV_HOME", "ZULV_PORT"]);
});

test("已有的环境变量优先,靠前的文件优先", () => {
  const env: NodeJS.ProcessEnv = { ZULV_PORT: "1" };
  loadEnvFiles(env, [
    file("ZULV_PORT=2\nZULV_HOST=first\n"),
    file("ZULV_HOST=second\nZULV_HOME=/x\n"),
  ]);
  expect(env).toEqual({ ZULV_PORT: "1", ZULV_HOST: "first", ZULV_HOME: "/x" });
});

test("文件不存在就跳过", () => {
  const env: NodeJS.ProcessEnv = {};
  expect(loadEnvFiles(env, ["/nonexistent/.env"])).toEqual([]);
  expect(env).toEqual({});
});

test("默认依次读当前目录、仓库根目录、~/.zulv,重复的目录只读一次", () => {
  expect(defaultEnvFiles("/repo/apps/desktop", "/home/me", "/repo")).toEqual([
    "/repo/apps/desktop/.env",
    "/repo/.env",
    "/home/me/.zulv/.env",
  ]);
  expect(defaultEnvFiles("/repo", "/home/me", "/repo")).toEqual([
    "/repo/.env",
    "/home/me/.zulv/.env",
  ]);
});
