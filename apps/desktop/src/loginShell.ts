import { execFile } from "node:child_process";

const MARK = "__ZULV_PATH__";

/** 从登录 shell 的输出里取出 PATH(rc 文件可能打印别的东西,所以用标记夹住)。 */
export function extractPath(output: string): string | null {
  const start = output.indexOf(MARK);
  const end = output.lastIndexOf(MARK);
  if (start === -1 || end === start) return null;
  const value = output.slice(start + MARK.length, end).trim();
  return value === "" ? null : value;
}

/**
 * 从 Finder / Dock 启动的 GUI 应用只有最简的 PATH,找不到 `pi`、`opencode` 这些装在用户目录里的命令。
 * 问一下登录 shell 要完整的 PATH;失败或超时就返回 null(用当前的)。
 */
export function loadLoginPath(shell: string, timeoutMs = 5000): Promise<string | null> {
  if (process.platform === "win32") return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(
      shell,
      ["-ilc", `printf '%s' "${MARK}$PATH${MARK}"`],
      { timeout: timeoutMs, encoding: "utf8" },
      (error, stdout) => resolve(error === null ? extractPath(stdout) : extractPath(stdout ?? "")),
    );
  });
}
