import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Db } from "./db.ts";

/**
 * 服务端能让 agent 在本机执行命令,所以连接必须带 token。
 * token 首次启动时随机生成并存进库里:服务端重启后浏览器带着旧 token 也能自动重连。
 */
export function loadOrCreateToken(db: Db): string {
  const row = db.prepare("SELECT value FROM meta WHERE key = 'auth_token'").get() as
    | { value: string }
    | undefined;
  if (row !== undefined) return row.value;
  const token = randomBytes(32).toString("hex");
  db.prepare("INSERT INTO meta (key, value) VALUES ('auth_token', ?)").run(token);
  return token;
}

const digest = (value: string) => createHash("sha256").update(value).digest();

/** 常量时间比较;先做哈希,避免长度泄露。 */
export function tokensEqual(expected: string, actual: string): boolean {
  return timingSafeEqual(digest(expected), digest(actual));
}
