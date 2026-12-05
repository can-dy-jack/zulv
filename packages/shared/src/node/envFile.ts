import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse } from "dotenv";

const PREFIX = "ZULV_";

/**
 * 默认读取的 `.env`:先当前目录(命令行),再仓库根目录,最后 `~/.zulv/.env`(固定位置,桌面版从 Finder 启动时也能用)。
 * 仓库根目录要单独列:`vp run` 在包目录(apps/server、apps/desktop)里执行脚本,当前目录不是根目录。
 */
export function defaultEnvFiles(
  cwd = process.cwd(),
  home = homedir(),
  repoRoot?: string,
): string[] {
  const dirs = [cwd, ...(repoRoot === undefined ? [] : [repoRoot]), join(home, ".zulv")];
  return [...new Set(dirs.map((dir) => join(dir, ".env")))];
}

/**
 * 把 `.env` 文件里的 `ZULV_*` 变量补进 `env`。
 * 只补没设置的:真正的环境变量优先于文件,靠前的文件优先于靠后的。文件不存在就跳过。
 * 只认 `ZULV_` 前缀,避免项目目录里无关的 `.env` 污染 agent 和终端的环境。
 * 返回实际从文件里加载的变量名。
 */
export function loadEnvFiles(
  env: NodeJS.ProcessEnv = process.env,
  files: ReadonlyArray<string> = defaultEnvFiles(),
): string[] {
  const loaded: string[] = [];
  for (const file of files) {
    let text: Buffer;
    try {
      text = readFileSync(file);
    } catch {
      continue;
    }
    for (const [key, value] of Object.entries(parse(text))) {
      if (!key.startsWith(PREFIX) || env[key] !== undefined) continue;
      env[key] = value;
      loaded.push(key);
    }
  }
  return loaded;
}
