import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { AgentQuotaSnapshot, QuotaCredits, QuotaWindow } from "../../types.ts";
import type { QuotaProbe, QuotaProbeTarget } from "../probe.ts";
import { parseDurationMins, type SpawnQuotaPty } from "./devin.ts";

// Command Code 没有程序化的用量接口(无 `cmd usage`,ACP 里不暴露额度,-p 模式也读不到),
// 只有交互界面(TUI)里的 `/usage` 面板。这里在伪终端里以精简参数启动 TUI,就绪后输入 `/usage`,
// 读取渲染出的套餐、月度额度、5 小时 / 每周滚动窗口、额外额度和用量页链接。
// 属于"重"探测:界面不自动查,由用户手动触发,结果缓存 5 分钟;不发送消息、带 `--no-session`,不落盘会话也不耗额度。
const HEAVY_CACHE_MS = 5 * 60_000;
const DEFAULT_TIMEOUT_MS = 30_000;
const STATUS_TIMEOUT_MS = 8_000;
const READY_FALLBACK_MS = 12_000;
const READY_QUIET_MS = 900;
const MAX_OUTPUT_CHARS = 512 * 1024;
const COLS = 120;
const ROWS = 45;
const HOUR_MINS = 60;
const DAY_MINS = 24 * HOUR_MINS;

const LEAN_ARGS: ReadonlyArray<string> = [
  "--trust",
  "--skip-onboarding",
  "--no-session",
  "--no-skills",
  "--no-plugins",
  "--safe-mode",
  "--no-auto-update",
];
/** 较旧版本不支持精简参数时的退路。 */
const FALLBACK_ARGS: ReadonlyArray<string> = ["--trust", "--skip-onboarding"];

function baseNameLower(filePath: string): string {
  return path.posix.basename(filePath.replace(/\\/g, "/")).toLowerCase();
}

function isCommandCodeBinary(command: ReadonlyArray<string>): boolean {
  const first = command[0];
  if (first === undefined || first === "") return false;
  const name = baseNameLower(first);
  if (name === "cmd") return true;
  // Windows 上 `cmd.exe` 默认是系统命令解释器,只有路径里明确带 command-code 或第二参是 acp 才认
  if (name === "cmd.exe") {
    return first.replace(/\\/g, "/").toLowerCase().includes("command-code") || command[1] === "acp";
  }
  return false;
}

function isCommandCodeTarget(target: QuotaProbeTarget): boolean {
  return target.provider === "commandcode" || isCommandCodeBinary(target.command);
}

/** Command Code 的启动命令(`cmd acp` 或 zulv 装的绝对路径)换成可执行文件本身。 */
export function resolveCommandCodeCli(command: ReadonlyArray<string>): string {
  const first = command[0];
  return isCommandCodeBinary(command) && first !== undefined ? first : "cmd";
}

const clean = (raw: string): string => stripVTControlCharacters(raw).replace(/\r/g, "");

const clampPercent = (value: number): number =>
  Math.round(Math.min(100, Math.max(0, value)) * 10) / 10;

interface WindowRow {
  readonly usedPercent: number;
  readonly resetMins: number | null;
}

export interface CommandCodeUsageReport {
  readonly kind: "ok" | "noBillingData" | "unauthenticated" | "error";
  readonly planType: string | null;
  readonly monthlyUsedPercent: number | null;
  readonly renewDays: number | null;
  readonly fiveHour: WindowRow | null;
  readonly weekly: WindowRow | null;
  readonly extraCredits: number | null;
  readonly usageUrl: string | null;
}

const DURATION = String.raw`((?:\d+\s*[dhm]\s*)+)`;

function matchWindowRow(text: string, labelPattern: string): WindowRow | null {
  const pattern = new RegExp(
    String.raw`(?:${labelPattern})[^\n%]*?(\d+(?:\.\d+)?)%(?:\s*[·•|-]\s*(?:resets\s+in\s+${DURATION}|${DURATION}\s*后重置))?`,
    "gi",
  );
  const last = [...text.matchAll(pattern)].at(-1);
  if (last?.[1] === undefined) return null;
  const durationText = last[2] ?? last[3];
  return {
    usedPercent: Number(last[1]),
    resetMins: durationText === undefined ? null : parseDurationMins(durationText),
  };
}

function parseUsageUrl(text: string): string | null {
  const match = [
    ...text.matchAll(/(?:Full breakdown at|完整明细见)\s+((?:https?:\/\/)?[^\s)]+)/gi),
  ].at(-1);
  const raw = match?.[1]?.replace(/[.,;]+$/, "");
  if (raw === undefined || raw === "") return null;
  return /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
}

function parsePlanType(text: string): string | null {
  const en = [...text.matchAll(/\bUSAGE\s+([^\n·•]+?)\s+Plan(?:\s*[·•]|\s*$)/gi)].at(-1);
  if (en?.[1] !== undefined && en[1].trim() !== "") return en[1].trim();
  const zh = [...text.matchAll(/用量\s+([^\n·•]+?)\s*套餐(?:\s*[·•]|\s*$)/g)].at(-1);
  if (zh?.[1] !== undefined && zh[1].trim() !== "") return zh[1].trim();
  return null;
}

/** 从 Command Code TUI `/usage` 渲染出的文字里提取用量;完全认不出来返回 null。 */
export function parseCommandCodeUsage(raw: string): CommandCodeUsageReport | null {
  const full = clean(raw);
  // 取最后一次出现 USAGE / 用量 标题往后的部分,避开启动画面和 loading 帧
  const headers = [...full.matchAll(/(?:\bUSAGE\b|(?<=^|\s)用量(?=\s))/g)];
  const text = headers.length > 0 ? full.slice(headers.at(-1)!.index) : full;

  const planType = parsePlanType(text);
  const usageUrl = parseUsageUrl(text);

  const monthlyEn = [...text.matchAll(/(\d+(?:\.\d+)?)%\s*used\b/gi)].at(-1);
  const monthlyZh = [...text.matchAll(/已使用\s*(\d+(?:\.\d+)?)%/g)].at(-1);
  const monthlyRaw = monthlyEn?.[1] ?? monthlyZh?.[1];
  const monthlyUsedPercent = monthlyRaw === undefined ? null : Number(monthlyRaw);

  const renewEn = [...text.matchAll(/(\d+)\s+days?\s+to\s+renew\b/gi)].at(-1);
  const renewZh = [...text.matchAll(/(\d+)\s*天后续订/g)].at(-1);
  let renewDays: number | null = null;
  if (renewEn?.[1] !== undefined) renewDays = Number(renewEn[1]);
  else if (renewZh?.[1] !== undefined) renewDays = Number(renewZh[1]);
  else if (/\brenews\s+today\b|今日续订/i.test(text)) renewDays = 0;

  const fiveHour = matchWindowRow(text, String.raw`\b5-hour\b|5\s*小时`);
  const weekly = matchWindowRow(text, String.raw`\bWeekly\b|每周`);

  const extraText = [
    ...text.matchAll(/(?:Extra Credits|额外额度)\s*[:：]\s*\$?\s*([\d,]+(?:\.\d+)?)/gi),
  ].at(-1)?.[1];
  const extraParsed = extraText === undefined ? null : Number(extraText.replace(/,/g, ""));
  const extraCredits = extraParsed !== null && Number.isFinite(extraParsed) ? extraParsed : null;

  const hasWindows = monthlyUsedPercent !== null || fiveHour !== null || weekly !== null;
  if (hasWindows) {
    return {
      kind: "ok",
      planType,
      monthlyUsedPercent,
      renewDays,
      fiveHour,
      weekly,
      extraCredits,
      usageUrl,
    };
  }
  if (/Not authenticated|Run \/login to connect your account|未登录|未认证/i.test(text)) {
    return {
      kind: "unauthenticated",
      planType: null,
      monthlyUsedPercent: null,
      renewDays: null,
      fiveHour: null,
      weekly: null,
      extraCredits: null,
      usageUrl,
    };
  }
  if (/No billing data found|未找到账单数据/i.test(text)) {
    return {
      kind: "noBillingData",
      planType,
      monthlyUsedPercent: null,
      renewDays: null,
      fiveHour: null,
      weekly: null,
      extraCredits: null,
      usageUrl,
    };
  }
  if (/Something went wrong|出错了/i.test(text)) {
    return {
      kind: "error",
      planType,
      monthlyUsedPercent: null,
      renewDays: null,
      fiveHour: null,
      weekly: null,
      extraCredits: null,
      usageUrl,
    };
  }
  return null;
}

function windowFromRow(row: WindowRow, durationMins: number, now: number): QuotaWindow {
  return {
    usedPercent: clampPercent(row.usedPercent),
    windowDurationMins: durationMins,
    resetsAt: row.resetMins === null ? null : Math.floor((now + row.resetMins * 60_000) / 1000),
  };
}

/** 读到的 Command Code 用量转换成统一快照:按面板顺序排月度额度、5 小时、7 天窗口。 */
export function commandCodeQuotaFromReport(
  agentId: string,
  provider: string,
  report: CommandCodeUsageReport,
  now: number,
  user: string | null = null,
): AgentQuotaSnapshot {
  const workspace = report.usageUrl === null ? null : { name: null, url: report.usageUrl };
  if (report.kind === "unauthenticated") {
    return {
      agentId,
      provider,
      checkedAt: now,
      status: "unauthenticated",
      accountType: "unknown",
    };
  }
  if (report.kind === "noBillingData") {
    return {
      agentId,
      provider,
      checkedAt: now,
      status: "unsupported",
      accountType: "unknown",
      ...(user === null ? {} : { email: user }),
      ...(workspace === null ? {} : { workspace }),
      message: "No Command Code billing data found for this account.",
    };
  }
  if (report.kind === "error") {
    return {
      agentId,
      provider,
      checkedAt: now,
      status: "error",
      accountType: "unknown",
      ...(user === null ? {} : { email: user }),
      message: "Command Code failed to load usage data.",
    };
  }

  const windows: QuotaWindow[] = [];
  if (report.monthlyUsedPercent !== null) {
    const resetsAt =
      report.renewDays !== null && report.renewDays > 0
        ? Math.floor((now + report.renewDays * DAY_MINS * 60_000) / 1000)
        : null;
    windows.push({
      id: "monthly",
      usedPercent: clampPercent(report.monthlyUsedPercent),
      windowDurationMins: null,
      resetsAt,
    });
  }
  if (report.fiveHour !== null) {
    windows.push(windowFromRow(report.fiveHour, 5 * HOUR_MINS, now));
  }
  if (report.weekly !== null) {
    windows.push(windowFromRow(report.weekly, 7 * DAY_MINS, now));
  }

  const [primary = null, secondary = null, ...extra] = windows;
  const credits: QuotaCredits | null =
    report.extraCredits === null
      ? null
      : {
          hasCredits: report.extraCredits > 0,
          unlimited: false,
          balance: `$${report.extraCredits.toFixed(2)}`,
          kind: "money" as const,
        };

  return {
    agentId,
    provider,
    checkedAt: now,
    status: "ok",
    accountType: "subscription",
    ...(report.planType === null ? {} : { planType: report.planType }),
    ...(user === null ? {} : { email: user }),
    primary,
    secondary,
    ...(extra.length === 0 ? {} : { extra }),
    ...(workspace === null ? {} : { workspace }),
    ...(credits === null ? {} : { credits }),
  };
}

/** 面板已经画完(不再处于 loading 态):有底部关闭提示并且包含结果行。 */
const panelReady = (text: string): boolean => {
  if (!/(?:Press\s+Esc\s+to\s+close|按\s*Esc\s*关闭)/i.test(text)) return false;
  return (
    /\d+(?:\.\d+)?%\s*used\b|已使用\s*\d+(?:\.\d+)?%/i.test(text) ||
    /(?:5-hour|5\s*小时|Weekly|每周)[^\n%]*?\d+(?:\.\d+)?%/i.test(text) ||
    /No billing data found|未找到账单数据|Not authenticated|Something went wrong|出错了/i.test(text)
  );
};

interface DriveOptions {
  readonly spawnPty: SpawnQuotaPty;
  readonly bin: string;
  readonly args: ReadonlyArray<string>;
  readonly env: Record<string, string>;
  readonly timeoutMs: number;
  readonly signal: AbortSignal | undefined;
}

interface DriveResult {
  readonly output: string;
  readonly timedOut: boolean;
  readonly exitCode: number | null;
  readonly sent: boolean;
}

function driveCommandCodeTui({
  spawnPty,
  bin,
  args,
  env,
  timeoutMs,
  signal,
}: DriveOptions): Promise<DriveResult> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) return reject(new Error("Quota probe aborted."));
    const pty = spawnPty(bin, args, {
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
        pty.write("\u001b");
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
      later(() => pty.write("\r"), 350);
    };

    pty.onData((data) => {
      if (phase === "done") return;
      out += data;
      if (out.length > MAX_OUTPUT_CHARS) {
        sentAt = Math.max(0, sentAt - (out.length - MAX_OUTPUT_CHARS));
        out = out.slice(-MAX_OUTPUT_CHARS);
      }
      if (phase === "starting") {
        if (quiet !== null) clearTimeout(quiet);
        const tail = clean(out.slice(-4000));
        ready ||= tail.includes("Command Code") || tail.includes("❯");
        quiet = ready ? setTimeout(sendUsage, READY_QUIET_MS) : null;
      } else if (phase === "sent" && panelReady(clean(out.slice(sentAt)))) {
        later(
          () => finish(() => resolve({ output: out, timedOut: false, exitCode: null, sent: true })),
          250,
        );
      }
    });
    pty.onExit((exitCode) =>
      finish(() => resolve({ output: out, timedOut: false, exitCode, sent: phase === "sent" })),
    );
    later(sendUsage, READY_FALLBACK_MS);
    later(
      () =>
        finish(() =>
          resolve({ output: out, timedOut: true, exitCode: null, sent: phase === "sent" }),
        ),
      timeoutMs,
    );
  });
}

export interface CommandCodeStatus {
  readonly state: "in" | "out" | "unknown";
  readonly user: string | null;
}

/** 解析 `cmd status --json` 的输出。 */
export function parseCommandCodeStatus(stdout: string): CommandCodeStatus {
  const lines = clean(stdout)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      const parsed = JSON.parse(lines[i]!) as unknown;
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) continue;
      const record = parsed as Record<string, unknown>;
      const user =
        typeof record["user"] === "string" && record["user"].trim() !== ""
          ? record["user"].trim()
          : null;
      if (record["authenticated"] === false) return { state: "out", user: null };
      if (record["authenticated"] === true) return { state: "in", user };
    } catch {
      // 不是 JSON 行,继续往前找
    }
  }
  return { state: "unknown", user: null };
}

function checkStatus(bin: string, env: NodeJS.ProcessEnv): Promise<CommandCodeStatus> {
  return new Promise((resolve) => {
    execFile(
      bin,
      ["status", "--json"],
      {
        cwd: os.tmpdir(),
        env,
        timeout: STATUS_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 64 * 1024,
      },
      (_error, stdout) => resolve(parseCommandCodeStatus(stdout)),
    );
  });
}

export interface CreateCommandCodeQuotaProbeOptions {
  /** 伪终端由调用方给(服务端用 node-pty;这个包不依赖原生模块)。 */
  readonly spawnPty: SpawnQuotaPty;
  readonly timeoutMs?: number | undefined;
  readonly resolveCommand?: ((target: QuotaProbeTarget) => string) | undefined;
  /** 测试注入;默认跑 `cmd status --json`。 */
  readonly checkStatus?:
    | ((bin: string, env: NodeJS.ProcessEnv) => Promise<CommandCodeStatus>)
    | undefined;
}

export function createCommandCodeQuotaProbe(
  options: CreateCommandCodeQuotaProbeOptions,
): QuotaProbe {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const resolveCommand =
    options.resolveCommand ?? ((target: QuotaProbeTarget) => resolveCommandCodeCli(target.command));
  const statusOf = options.checkStatus ?? checkStatus;
  return {
    id: "commandcode",
    matches: isCommandCodeTarget,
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
        if (env["CMD_LOCAL_ONLY"] === "1") {
          return fail("unsupported", "Command Code is running in local-only (BYOK) mode.");
        }
        const status = await statusOf(bin, env);
        if (status.state === "out") return fail("unauthenticated");

        let result = await driveCommandCodeTui({
          spawnPty: options.spawnPty,
          bin,
          args: LEAN_ARGS,
          env,
          timeoutMs,
          signal,
        });
        // 较旧版本不认某个精简参数而立即退出时,退回最小参数集再试一次
        if (
          !result.sent &&
          result.exitCode !== null &&
          result.exitCode !== 0 &&
          /unknown option/i.test(clean(result.output))
        ) {
          result = await driveCommandCodeTui({
            spawnPty: options.spawnPty,
            bin,
            args: FALLBACK_ARGS,
            env,
            timeoutMs,
            signal,
          });
        }

        const report = parseCommandCodeUsage(result.output);
        if (report === null) {
          return result.timedOut
            ? fail("error", `Command Code did not show its usage within ${timeoutMs}ms.`)
            : fail(
                "unsupported",
                "Could not read Command Code's usage screen; its layout may have changed.",
              );
        }
        return commandCodeQuotaFromReport(
          target.agentId,
          target.provider,
          report,
          Date.now(),
          status.user,
        );
      } catch (error) {
        return fail("error", error instanceof Error ? error.message : String(error));
      }
    },
  };
}
