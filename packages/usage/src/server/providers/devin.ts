import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { AgentQuotaSnapshot, QuotaCredits, QuotaWindow } from "../../types.ts";
import type { QuotaProbe, QuotaProbeTarget } from "../probe.ts";

// Devin 没有程序化的用量接口(`devin usage` 不存在,ACP 里没有 `/usage`,print 模式不认),只有交互界面(TUI)里的 `/usage`
// 面板和底部状态栏。所以这里在伪终端里启动 TUI,等会话就绪后输入 `/usage`,读屏幕上渲染出来的文字再解析。
// 成本高:启动完整的 TUI(加载插件、技能、MCP 服务)要十几秒,屏幕文案一变解析就会失效;因此是"重"探测,
// 界面不自动查,由用户手动触发,解析不出来就报"不支持"。不会发消息,所以不建会话、不耗额度。
const HEAVY_CACHE_MS = 5 * 60_000;
const DEFAULT_TIMEOUT_MS = 45_000;
const AUTH_TIMEOUT_MS = 8_000;
const READY_FALLBACK_MS = 25_000;
const MAX_OUTPUT_CHARS = 512 * 1024;
const COLS = 120;
const ROWS = 50;
const DAY_MINS = 24 * 60;

function baseNameLower(filePath: string): string {
  return path.posix.basename(filePath.replace(/\\/g, "/")).toLowerCase();
}

function isDevinBinary(bin: string | undefined): boolean {
  if (bin === undefined || bin === "") return false;
  const name = baseNameLower(bin);
  return name === "devin" || name === "devin.exe";
}

function isDevinTarget(target: QuotaProbeTarget): boolean {
  return target.provider === "devin" || isDevinBinary(target.command[0]);
}

/** Devin 的启动命令(`devin acp` 或绝对路径)换成可执行文件本身。 */
export function resolveDevinCli(command: ReadonlyArray<string>): string {
  const first = command[0];
  return isDevinBinary(first) && first !== undefined ? first : "devin";
}

export interface QuotaPty {
  onData(listener: (data: string) => void): void;
  onExit(listener: (exitCode: number) => void): void;
  write(data: string): void;
  kill(): void;
}

export type SpawnQuotaPty = (
  file: string,
  args: ReadonlyArray<string>,
  options: { cwd: string; env: Record<string, string>; cols: number; rows: number },
) => QuotaPty;

const clean = (raw: string): string => stripVTControlCharacters(raw).replace(/\r/g, "");

const DURATION = String.raw`((?:\d+\s*[dhm]\s*)+)`;

/** `24h 23m` / `3d 4h` / `45m` → 分钟;认不出来是 null。 */
export function parseDurationMins(text: string): number | null {
  let total = 0;
  let found = false;
  for (const match of text.matchAll(/(\d+)\s*([dhm])/g)) {
    found = true;
    const value = Number(match[1]);
    total += match[2] === "d" ? value * DAY_MINS : match[2] === "h" ? value * 60 : value;
  }
  return found ? total : null;
}

interface Row {
  readonly usedPercent: number;
  readonly resetMins: number | null;
}

/** 面板里 `Weekly ■■■■  95% used · resets in 24h 23m` 这样的一行(屏幕重绘会重复出现,取最后一次)。 */
function panelRow(text: string, label: "Daily" | "Weekly"): Row | null {
  const pattern = new RegExp(
    String.raw`\b${label}\b[^\n%]*?(\d+(?:\.\d+)?)%\s*used(?:\s*[·•|-]\s*resets in\s*${DURATION})?`,
    "gi",
  );
  const last = [...text.matchAll(pattern)].at(-1);
  if (last?.[1] === undefined) return null;
  return {
    usedPercent: Number(last[1]),
    resetMins: last[2] === undefined ? null : parseDurationMins(last[2]),
  };
}

export interface DevinUsageReport {
  readonly planType: string | null;
  readonly daily: Row | null;
  readonly weekly: Row | null;
  /** 状态栏上的"剩余 N%"(没读到面板时的退路):按已用换算。 */
  readonly footer: Row | null;
  /** 额外用量余额(美元)。 */
  readonly extraBalance: number | null;
}

/** 从 TUI 渲染出来的文字里读用量:面板(`/usage`)优先,状态栏当退路;什么都没有返回 null。 */
export function parseDevinUsage(raw: string): DevinUsageReport | null {
  const text = clean(raw);
  const daily = panelRow(text, "Daily");
  const weekly = panelRow(text, "Weekly");

  // 状态栏:`Max · 5% remaining (resets in 24h 23m)`;套餐名是紧挨着的那几个首字母大写的词
  const footerPattern = new RegExp(
    String.raw`((?:[A-Z][\w+-]*)(?: [A-Z][\w+-]*){0,2})\s*·\s*(\d+(?:\.\d+)?)%\s*remaining\s*\(resets in\s*${DURATION}\)`,
    "g",
  );
  const footerMatch = [...text.matchAll(footerPattern)].at(-1);
  const footer: Row | null =
    footerMatch?.[2] === undefined
      ? null
      : {
          usedPercent: 100 - Number(footerMatch[2]),
          resetMins: footerMatch[3] === undefined ? null : parseDurationMins(footerMatch[3]),
        };

  const balanceText = [...text.matchAll(/Extra usage balance\s+\$?\s*([\d,]+(?:\.\d+)?)/gi)].at(
    -1,
  )?.[1];
  const extraBalance = balanceText === undefined ? null : Number(balanceText.replace(/,/g, ""));

  if (daily === null && weekly === null && footer === null) return null;
  return {
    planType: footerMatch?.[1] ?? null,
    daily,
    weekly,
    footer,
    extraBalance: extraBalance !== null && Number.isFinite(extraBalance) ? extraBalance : null,
  };
}

const clampPercent = (value: number): number =>
  Math.round(Math.min(100, Math.max(0, value)) * 10) / 10;

function windowOf(row: Row, durationMins: number | null, now: number): QuotaWindow {
  return {
    usedPercent: clampPercent(row.usedPercent),
    windowDurationMins: durationMins,
    resetsAt: row.resetMins === null ? null : Math.floor((now + row.resetMins * 60_000) / 1000),
  };
}

/** 读到的用量换成额度快照:有日额度就是主窗口(日)+次窗口(周),只有周就是主窗口。 */
export function devinQuotaFromReport(
  agentId: string,
  provider: string,
  report: DevinUsageReport,
  now: number,
): AgentQuotaSnapshot {
  const daily = report.daily === null ? null : windowOf(report.daily, DAY_MINS, now);
  const weekly = report.weekly === null ? null : windowOf(report.weekly, 7 * DAY_MINS, now);
  const footer = report.footer === null ? null : windowOf(report.footer, null, now);
  const primary = daily ?? weekly ?? footer;
  const secondary = daily !== null ? weekly : null;
  const credits: QuotaCredits | null =
    report.extraBalance === null
      ? null
      : {
          hasCredits: report.extraBalance > 0,
          unlimited: false,
          balance: `$${report.extraBalance.toFixed(2)}`,
          kind: "money" as const,
        };
  return {
    agentId,
    provider,
    checkedAt: now,
    status: "ok",
    accountType: "subscription",
    ...(report.planType === null ? {} : { planType: report.planType }),
    primary,
    secondary,
    ...(credits === null ? {} : { credits }),
  };
}

// 就绪的信号:输入框的提示语出现了,并且输出安静下来。启动期间状态栏有转圈动画在不停地输出,
// 就绪后就静止了;不能靠"Starting session"消失来判断,原始输出流里旧的文字不会被擦掉。
const READY_MARKER = "Ask Devin";
const READY_QUIET_MS = 1_200;

/** 屏幕上出现了面板:有 Daily / Weekly 行,并且后面跟着余额或"本会话还没有用量"。 */
const panelReady = (text: string): boolean =>
  /\b(?:Daily|Weekly)\b[^\n%]*?\d+(?:\.\d+)?%\s*used/i.test(text) &&
  /Extra usage balance|No usage yet|this session/i.test(text);

interface DriveOptions {
  readonly spawnPty: SpawnQuotaPty;
  readonly bin: string;
  readonly env: Record<string, string>;
  readonly timeoutMs: number;
  readonly signal: AbortSignal | undefined;
}

interface DriveResult {
  readonly output: string;
  readonly timedOut: boolean;
}

/** 在伪终端里起 TUI、等就绪、输入 `/usage`,返回收到的全部输出(超时也返回已有的,让调用方尽量解析)。 */
function driveDevinTui({
  spawnPty,
  bin,
  env,
  timeoutMs,
  signal,
}: DriveOptions): Promise<DriveResult> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) return reject(new Error("Quota probe aborted."));
    const pty = spawnPty(bin, ["--respect-workspace-trust", "false"], {
      cwd: os.tmpdir(),
      env,
      cols: COLS,
      rows: ROWS,
    });
    let out = "";
    let phase: "starting" | "sent" | "done" = "starting";
    let sentAt = 0;
    let quiet: ReturnType<typeof setTimeout> | null = null;
    let ready = false;
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    const later = (fn: () => void, ms: number) => timers.push(setTimeout(fn, ms));

    const finish = (fn: () => void) => {
      if (phase === "done") return;
      phase = "done";
      for (const timer of timers) clearTimeout(timer);
      if (quiet !== null) clearTimeout(quiet);
      signal?.removeEventListener("abort", onAbort);
      try {
        pty.write("\u0003");
        pty.write("\u0003");
      } catch {
        // 已经退出
      }
      pty.kill();
      fn();
    };
    const onAbort = () => finish(() => reject(new Error("Quota probe aborted.")));
    signal?.addEventListener("abort", onAbort, { once: true });

    const sendUsage = () => {
      if (phase !== "starting") return;
      phase = "sent";
      sentAt = out.length;
      pty.write("/usage");
      // 斜杠命令的补全菜单要先出来,回车才会选中 /usage
      later(() => pty.write("\r"), 400);
    };

    pty.onData((data) => {
      out += data;
      if (out.length > MAX_OUTPUT_CHARS) {
        sentAt = Math.max(0, sentAt - (out.length - MAX_OUTPUT_CHARS));
        out = out.slice(-MAX_OUTPUT_CHARS);
      }
      if (phase === "starting") {
        if (quiet !== null) clearTimeout(quiet);
        ready ||= clean(out.slice(-4000)).includes(READY_MARKER);
        // 只看最近一段:整段输出每次都洗一遍,启动期间的转圈动画会让它越来越慢
        quiet = ready ? setTimeout(sendUsage, READY_QUIET_MS) : null;
      } else if (phase === "sent" && panelReady(clean(out.slice(sentAt)))) {
        later(() => finish(() => resolve({ output: out, timedOut: false })), 300);
      }
    });
    pty.onExit(() => finish(() => resolve({ output: out, timedOut: false })));
    later(sendUsage, READY_FALLBACK_MS);
    later(() => finish(() => resolve({ output: out, timedOut: true })), timeoutMs);
  });
}

function checkLogin(bin: string, env: NodeJS.ProcessEnv): Promise<"in" | "out" | "unknown"> {
  return new Promise((resolve) => {
    execFile(
      bin,
      ["auth", "status"],
      { cwd: os.tmpdir(), env, timeout: AUTH_TIMEOUT_MS, windowsHide: true, maxBuffer: 64 * 1024 },
      (error, stdout, stderr) => {
        const text = `${stdout}\n${stderr}`;
        if (/\bnot logged in\b/i.test(text)) return resolve("out");
        if (error === null && /\blogged in\b/i.test(text)) return resolve("in");
        resolve("unknown");
      },
    );
  });
}

export interface CreateDevinQuotaProbeOptions {
  /** 伪终端由调用方给(服务端用 node-pty;这个包不依赖原生模块)。 */
  readonly spawnPty: SpawnQuotaPty;
  readonly timeoutMs?: number | undefined;
  readonly resolveCommand?: ((target: QuotaProbeTarget) => string) | undefined;
}

export function createDevinQuotaProbe(options: CreateDevinQuotaProbeOptions): QuotaProbe {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const resolveCommand =
    options.resolveCommand ?? ((target: QuotaProbeTarget) => resolveDevinCli(target.command));
  return {
    id: "devin",
    matches: isDevinTarget,
    heavy: { method: "terminalScreen", cacheMs: HEAVY_CACHE_MS },
    probe: async (target, signal) => {
      const fields = { agentId: target.agentId, provider: target.provider };
      const fail = (status: "error" | "unsupported" | "unauthenticated", message?: string) =>
        ({
          ...fields,
          status,
          accountType: "unknown",
          checkedAt: Date.now(),
          ...(message === undefined ? {} : { message }),
        }) satisfies AgentQuotaSnapshot;
      try {
        const bin = resolveCommand(target);
        const env: Record<string, string> = {};
        for (const [key, value] of Object.entries({ ...process.env, ...target.env }))
          if (value !== undefined) env[key] = value;
        env["TERM"] = "xterm-256color";
        // 没登录时 TUI 会停在登录界面,白等一轮;先问一句(很快)
        if ((await checkLogin(bin, env)) === "out") return fail("unauthenticated");
        const { output, timedOut } = await driveDevinTui({
          spawnPty: options.spawnPty,
          bin,
          env,
          timeoutMs,
          signal,
        });
        const report = parseDevinUsage(output);
        if (report === null)
          return timedOut
            ? fail("error", `Devin did not show its usage within ${timeoutMs}ms.`)
            : fail(
                "unsupported",
                "Could not read Devin's usage screen; its layout may have changed.",
              );
        return devinQuotaFromReport(target.agentId, target.provider, report, Date.now());
      } catch (error) {
        return fail("error", error instanceof Error ? error.message : String(error));
      }
    },
  };
}
