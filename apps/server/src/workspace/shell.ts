import { resolveOnPath } from "@zulv/provider-core/server/launch";

/** 怎么起这个壳:`command` 加 `args`;`shell` 为 true 时 spawn 要带 `shell: true`(Windows 的命令行字符串)。 */
export interface ShellSpec {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly shell?: boolean;
}

/** 在 PATH 里找命令(Windows 上带 PATHEXT);找不到是 null。测试注入假的。 */
export type FindCommand = (
  command: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
) => string | null;

/**
 * 终端用的交互 shell。
 * - macOS / Linux:用 `$SHELL`,没有就 `/bin/sh`,带 `-l`(登录 shell,`~/.zshrc` 里的 PATH 才在)。
 * - Windows:PowerShell。`cmd.exe` 太弱(agent 让用户敲的很多命令跑不了),而 PowerShell 每台 Windows 都有;
 *   装了 PowerShell 7(`pwsh`)就用它(和 VS Code 的默认一样:启动快、默认 UTF-8)。
 *   `$SHELL` 设了且找得到就用它(想换 Git Bash 之类可以自己设),参数由调用方给。从 Git Bash 里启动时
 *   `$SHELL` 是 `/usr/bin/bash` 这种 MSYS 路径,Windows 上起不来,就当没设。
 */
export function interactiveShell(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv = process.env,
  find: FindCommand = resolveOnPath,
): ShellSpec {
  if (platform === "win32") {
    const custom = env.SHELL?.trim();
    const chosen = custom === undefined || custom === "" ? null : find(custom, env, platform);
    if (chosen !== null) return { command: chosen, args: [] };
    const pwsh = find("pwsh", env, platform);
    return { command: pwsh ?? "powershell.exe", args: ["-NoLogo"] };
  }
  return { command: env.SHELL ?? "/bin/sh", args: ["-l"] };
}

/**
 * 跑一段命令字符串(项目配的"创建后命令""删除前命令")。
 * POSIX 走 `$SHELL -lc`,和终端同一个 shell,`.zshrc` 里的 nvm 之类可用;
 * Windows 交给 cmd.exe:`shell: true` 让它自己拼 `cmd /d /s /c "<命令>"`,命令里的引号和 `&&` 原样保留。
 */
export function commandShell(
  command: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): ShellSpec {
  if (platform === "win32") return { command: command, args: [], shell: true };
  return { command: env.SHELL ?? "/bin/sh", args: ["-lc", command] };
}
