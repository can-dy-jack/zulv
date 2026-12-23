import { execFile } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { launchSpec } from "@zulv/provider-core/server/launch";
/**
 * ACP 适配器不是用户真正在用的那个程序:`claude-agent-acp` 带着自己依赖里的 Claude Code,
 * `codex-acp` 带着 `@openai/codex`(没设 `CLAUDE_CODE_EXECUTABLE` / `CODEX_PATH` 时)。
 * agent 握手报的版本(`agentInfo.version`)是适配器自己的,所以要另外读底下那个程序的版本。
 * 这里只读文件,不启动任何进程。
 */
const VERSION_TIMEOUT_MS = 5_000;
const readPackageJson = (file: string): Record<string, unknown> | null => {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};
/** 命令(通常是 `.bin` 里的链接)指向的 npm 包根目录:沿真实路径往上,第一个带 package.json 的目录。 */
export function packageRootOf(commandPath: string): string | null {
  let dir: string;
  try {
    dir = dirname(realpathSync(commandPath));
  } catch {
    return null;
  }
  for (;;) {
    if (existsSync(join(dir, "package.json"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}
/** 照 Node 的规则从 `from` 往上找依赖包的 package.json(嵌套安装和被提升到上层的都找得到)。 */
export function findDependencyManifest(from: string, dependency: string): string | null {
  let dir = from;
  for (;;) {
    const modules = basename(dir) === "node_modules" ? dir : join(dir, "node_modules");
    const file = join(modules, dependency, "package.json");
    if (existsSync(file)) return file;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}
/** 适配器依赖里某个包的 package.json 上的一个字段(默认 `version`),读不到是 null。 */
export function readDependencyVersion(
  commandPath: string,
  dependency: string,
  field = "version",
): string | null {
  const root = packageRootOf(commandPath);
  if (root === null) return null;
  const manifest = findDependencyManifest(root, dependency);
  if (manifest === null) return null;
  const value = readPackageJson(manifest)?.[field];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}
/** 用户用环境变量指向了另一个程序:问它自己的版本(`claude --version` → `2.1.334 (Claude Code)`)。 */
export function readBinaryVersion(binary: string): Promise<string | null> {
  return new Promise((resolve) => {
    const launch = launchSpec(binary, ["--version"]);
    execFile(
      launch.command,
      [...launch.args],
      {
        ...(launch.shell === true ? { shell: true } : {}),
        timeout: VERSION_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 64 * 1024,
      },
      (error, stdout) =>
        resolve(error === null ? (stdout.split("\n")[0]?.trim() ?? null) || null : null),
    );
  });
}
