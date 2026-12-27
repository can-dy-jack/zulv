import { accessSync, constants, statSync } from "node:fs";
import { delimiter, extname, isAbsolute, join } from "node:path";

/**
 * 实际交给 `spawn` 的命令行。
 * `shell` 为 true 时调用方必须带上 `shell: true`(那时 `command` 是一整行,`args` 为空)。
 */
export interface LaunchSpec {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly shell?: true;
}

export interface LaunchOptions {
  readonly platform?: NodeJS.Platform;
  /** 找命令用的环境(Windows 上只有 win32 会用到 PATH / PATHEXT)。 */
  readonly env?: NodeJS.ProcessEnv;
}

function isExecutable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * 在 PATH 里找命令的真实路径;Windows 上按 PATHEXT 补扩展名(`npm` → `npm.cmd`)。
 * 只查文件、不启动进程。找不到返回 null。
 *
 * **Windows 上不给扩展名时不要试裸名**:Node 的安装目录里 `npm`(给 git-bash 的 sh 脚本)、
 * `npm.cmd`、`npm.ps1` 是并存的,裸名会先命中那个脚本,CreateProcess 执行不了(报 ENOENT)。
 * 同理,pnpm 全局目录里的 `claude-agent-acp` 也是脚本、`claude-agent-acp.cmd` 才是能跑的。
 */
export function resolveOnPath(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const windows = platform === "win32";
  // 扩展名转小写:和 editors.ts 的 findCommand 一样,这样在大小写敏感的盘上也能命中真实文件名
  const extensions = windows
    ? (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD")
        .split(";")
        .filter(Boolean)
        .map((ext) => ext.toLowerCase())
    : [""];
  const candidates = (base: string) =>
    windows && extname(base) === "" ? extensions.map((ext) => base + ext) : [base];
  if (isAbsolute(command) || command.includes("/") || (windows && command.includes("\\")))
    return candidates(command).find(isExecutable) ?? null;
  const path = env.PATH ?? env.Path ?? "";
  for (const entry of path.split(delimiter)) {
    // Windows 的 PATH 里允许给带空格的目录加引号(`"C:\Program Files\x";C:\y`),cmd.exe 找命令时会去掉
    const dir = windows ? entry.replace(/^"(.*)"$/, "$1") : entry;
    if (dir === "") continue;
    const found = candidates(join(dir, command)).find(isExecutable);
    if (found !== undefined) return found;
  }
  return null;
}

/** cmd.exe 眼里的特殊字符(没加引号时):前面加 `^` 让它们不再是命令的一部分。空格也在内,等于给命令路径加了引号。 */
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

const escapeForCmd = (text: string): string => text.replace(CMD_META, "^$1");

/**
 * 参数要同时过两关:cmd.exe 的引号和目标程序自己的 CommandLineToArgvW。
 * 规则和 cross-spawn 一致:先把 `"` 写成 `\"`、结尾的 `\` 翻倍(否则会吃掉收尾的引号),再整体加引号,最后 `^` 转义。
 * 已知限制:`%VAR%` 的展开发生在 `^` 之前,参数里带 `%` 时仍可能被展开(agent 的参数是路径和开关,碰不到)。
 */
const escapeArgForCmd = (arg: string): string =>
  `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`.replace(CMD_META, "^$1");

/**
 * Windows 上的命令行要改两处,其他平台原样返回:
 *
 * 1. 裸命令名先按 PATH + PATHEXT 找成绝对路径。CreateProcess 只会自己补 `.exe`,
 *    而 npm / pnpm 装的 CLI(`npm`、`claude-agent-acp`、`pi`、`opencode`)其实是 `.cmd`,
 *    直接 spawn 裸名会 ENOENT。
 * 2. `.cmd` / `.bat` 交给 cmd.exe 跑。Node 20 起不允许直接 spawn 脚本(会报 EINVAL,
 *    是 CVE-2024-27980 的修复),所以拼成一行、由调用方带 `shell: true`。
 */
export function launchSpec(
  command: string,
  args: ReadonlyArray<string>,
  options: LaunchOptions = {},
): LaunchSpec {
  const platform = options.platform ?? process.platform;
  if (platform !== "win32") return { command, args };
  const env = options.env ?? process.env;
  const resolved = resolveOnPath(command, env, platform) ?? command;
  if (!/\.(cmd|bat)$/i.test(resolved)) return { command: resolved, args };
  return {
    // 命令和参数拼成一整行交给 Node:它自己会拼成 `cmd.exe /d /s /c "<整行>"`,和手写的一样
    command: [escapeForCmd(resolved), ...args.map(escapeArgForCmd)].join(" "),
    args: [],
    shell: true,
  };
}

/**
 * 自己拼命令行、自己起进程的地方(node-pty 的 `spawn(file, args)`)用这个:
 * 它们不认 `shell` 选项,要拿到显式的 `cmd.exe /d /s /c "<整行>"`。
 */
export function ptyLaunch(
  spec: LaunchSpec,
  env: NodeJS.ProcessEnv = process.env,
): { command: string; args: string[] } {
  if (spec.shell !== true) return { command: spec.command, args: [...spec.args] };
  const comspec = env.ComSpec ?? env.COMSPEC ?? "cmd.exe";
  return { command: comspec, args: ["/d", "/s", "/c", `"${spec.command}"`] };
}
