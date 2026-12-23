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
 * Windows 上 npm / pnpm 装的 CLI 是 `.cmd` 垫片(带批处理头的脚本),不是 exe:
 * `claude-agent-acp`、`pi`、`opencode` 装出来都是 `xxx.cmd`。Node 20 起不允许直接 spawn 这种脚本
 * (会报 EINVAL,是 CVE-2024-27980 的修复),只能交给 cmd.exe 跑,所以这里把命令行改写一遍。
 *
 * 传进来的 `command` 通常是已经解析好的绝对路径(见 agents.ts 的 resolveExecutable)。
 */
export function launchSpec(
  command: string,
  args: ReadonlyArray<string>,
  options: LaunchOptions = {},
): LaunchSpec {
  const platform = options.platform ?? process.platform;
  if (platform !== "win32" || !/\.(cmd|bat)$/i.test(command)) return { command, args };
  return {
    // 命令和参数拼成一整行交给 Node:它自己会拼成 `cmd.exe /d /s /c "<整行>"`,和手写的一样
    command: [escapeForCmd(command), ...args.map(escapeArgForCmd)].join(" "),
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
