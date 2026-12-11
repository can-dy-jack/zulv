import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import type { AgentQuotaSnapshot, QuotaCredits, QuotaWindow } from "../../types.ts";
import type { QuotaProbe, QuotaProbeTarget } from "../probe.ts";

// Kiro 的 ACP 接口不报额度,只能借 CLI 的 V2 `/usage`:它要先起一个 chat 进程(实测 10s 以上才出结果),
// 会在 Kiro 那边留一条空会话记录,所以 cwd 放在系统临时目录,不落到用户的项目里。
// 不带 `--v2` 时 V3 会把 "/usage" 当成提示词发给模型(要花额度),所以 CLI 不认 `--v2` 就报错、不重试。
const DEFAULT_WHOAMI_TIMEOUT_MS = 15_000;
const DEFAULT_USAGE_TIMEOUT_MS = 45_000;
/** 有输出之后安静这么久就当它说完了(CLI 打印完还要几秒才退出)。 */
const DEFAULT_IDLE_MS = 2_000;
const MAX_OUTPUT_CHARS = 64 * 1024;

function baseNameLower(filePath: string): string {
  return path.posix.basename(filePath.replace(/\\/g, "/")).toLowerCase();
}

function isKiroBinary(bin: string | undefined): boolean {
  if (bin === undefined || bin === "") return false;
  const name = baseNameLower(bin);
  return name === "kiro-cli" || name === "kiro-cli.exe";
}

function isKiroTarget(target: QuotaProbeTarget): boolean {
  return target.provider === "kiro" || isKiroBinary(target.command[0]);
}

/** Kiro 的启动命令(`kiro-cli acp` 或 zulv 装的绝对路径)换成可执行文件本身。 */
export function resolveKiroCli(command: ReadonlyArray<string>): string {
  const first = command[0];
  return isKiroBinary(first) && first !== undefined ? first : "kiro-cli";
}

// oxlint-disable-next-line no-control-regex
const ANSI_PATTERN = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, "").replace(/\r/g, "");
}

function parseAmount(raw: string): number | null {
  const value = Number(raw.replace(/,/g, ""));
  return Number.isFinite(value) ? value : null;
}

function formatAmount(value: number): string {
  return String(Number(value.toFixed(2)));
}

/** `KIRO PRO+` → `Kiro Pro+`(套餐名是品牌名,不翻译)。 */
function formatPlan(raw: string): string {
  return raw
    .trim()
    .split(/\s+/)
    .map((word) => word.charAt(0) + word.slice(1).toLowerCase())
    .join(" ");
}

/** 当地时间那天零点的 Unix 秒;`MM/DD` 没写年份,已经过去就算明年。 */
function parseResetDate(text: string, now: Date): number | null {
  const iso = /resets on (\d{4})-(\d{2})-(\d{2})/i.exec(text);
  if (iso !== null) {
    const date = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    return Number.isNaN(date.getTime()) ? null : Math.floor(date.getTime() / 1000);
  }
  const short = /resets on (\d{2})\/(\d{2})/i.exec(text);
  if (short !== null) {
    const month = Number(short[1]) - 1;
    const day = Number(short[2]);
    let date = new Date(now.getFullYear(), month, day);
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (date.getTime() < today.getTime()) date = new Date(now.getFullYear() + 1, month, day);
    return Number.isNaN(date.getTime()) ? null : Math.floor(date.getTime() / 1000);
  }
  return null;
}

export interface KiroUsageReport {
  readonly planType: string | null;
  readonly primary: QuotaWindow | null;
  readonly credits: QuotaCredits | null;
}

/**
 * 解析 `kiro-cli chat --no-interactive /usage --v2` 的输出。认得两种写法:
 * - 3.x:`Estimated Usage | resets on 2027-01-01 | KIRO FREE` + `Credits (1.69 of 50 covered in plan), 3.4%`
 * - 旧版的方框:`Monthly credits:` 进度条 + `(0.00 of 50 covered in plan)` + `Bonus credits: 0.00/100 credits used`
 * 什么都认不出来返回 null。
 */
export function parseKiroUsage(raw: string, now: Date = new Date()): KiroUsageReport | null {
  const text = stripAnsi(raw);
  // 套餐名全大写、同一行(`KIRO FREE`、`KIRO PRO+`、`KIRO PRO MAX`),不能跨行吞掉下一行的 `Credits`
  const planMatch = /\b(KIRO(?:[ \t]+[A-Z][A-Z+]*(?![A-Za-z]))+)/.exec(text);
  const planType = planMatch?.[1] === undefined ? null : formatPlan(planMatch[1]);

  let primary: QuotaWindow | null = null;
  const covered = /([\d.,]+)\s+of\s+([\d.,]+)\s+covered in plan/i.exec(text);
  const used = covered?.[1] === undefined ? null : parseAmount(covered[1]);
  const limit = covered?.[2] === undefined ? null : parseAmount(covered[2]);
  let usedPercent: number | null = null;
  if (used !== null && limit !== null && limit > 0) {
    usedPercent = (used / limit) * 100;
  } else if (/credits/i.test(text)) {
    // 只给了百分比(或额度是 0);不提 credits 的输出里的百分数不算
    const percent = /(\d+(?:\.\d+)?)\s*%/.exec(text);
    usedPercent = percent?.[1] === undefined ? null : Number(percent[1]);
  }
  if (usedPercent !== null && Number.isFinite(usedPercent)) {
    primary = {
      usedPercent: Math.round(Math.min(100, Math.max(0, usedPercent)) * 10) / 10,
      windowDurationMins: null,
      resetsAt: parseResetDate(text, now),
      ...(used !== null && limit !== null ? { used, limit } : {}),
    };
  }

  let credits: QuotaCredits | null = null;
  const bonus = /Bonus credits:[^\d]{0,40}?([\d.,]+)\s*\/\s*([\d.,]+)/i.exec(text);
  if (bonus?.[1] !== undefined && bonus[2] !== undefined) {
    const bonusUsed = parseAmount(bonus[1]);
    const bonusLimit = parseAmount(bonus[2]);
    if (bonusUsed !== null && bonusLimit !== null && bonusLimit > 0) {
      credits = {
        hasCredits: true,
        unlimited: false,
        balance: formatAmount(Math.max(0, bonusLimit - bonusUsed)),
      };
    }
  }

  if (planType === null && primary === null && credits === null) return null;
  return { planType, primary, credits };
}

export interface KiroWhoami {
  readonly loggedIn: boolean;
  readonly email: string | null;
}

export function parseKiroWhoami(raw: string, exitCode: number | null): KiroWhoami {
  const text = stripAnsi(raw);
  if (exitCode !== 0 || /not logged in|please log ?in|no active login/i.test(text)) {
    return { loggedIn: false, email: null };
  }
  const email = /^\s*Email:\s*(\S+)/im.exec(text)?.[1] ?? null;
  return { loggedIn: true, email };
}

function isAuthErrorText(text: string): boolean {
  return /not logged in|log ?in required|please log ?in|kiro-cli login|unauthori[sz]ed|authentication required|expired token|token (?:has )?expired/i.test(
    text,
  );
}

interface RunResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
}

interface RunOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal | undefined;
  /** 有 stdout 之后安静这么久就结束进程、按已有输出返回。 */
  readonly idleMs?: number | undefined;
  /** 输出里已经有结尾标志时直接结束。 */
  readonly done?: ((stdout: string) => boolean) | undefined;
}

function run(bin: string, args: ReadonlyArray<string>, options: RunOptions): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new Error("Quota probe aborted."));
      return;
    }
    const proc = spawn(bin, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const stop = () => {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill();
    };
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (idleTimer !== null) clearTimeout(idleTimer);
      options.signal?.removeEventListener("abort", onAbort);
      stop();
      fn();
    };
    const onAbort = () => finish(() => reject(new Error("Quota probe aborted.")));
    const timer = setTimeout(() => {
      finish(() => {
        if (stdout.trim() !== "") resolve({ stdout, stderr, exitCode: null });
        else reject(new Error(`Kiro quota probe timed out after ${options.timeoutMs}ms.`));
      });
    }, options.timeoutMs);
    options.signal?.addEventListener("abort", onAbort, { once: true });
    proc.on("error", (error) => finish(() => reject(error)));
    proc.stdout.on("data", (chunk: Buffer) => {
      if (stdout.length < MAX_OUTPUT_CHARS) stdout += chunk.toString("utf8");
      if (options.done?.(stdout) === true) {
        finish(() => resolve({ stdout, stderr, exitCode: null }));
        return;
      }
      if (options.idleMs !== undefined) {
        if (idleTimer !== null) clearTimeout(idleTimer);
        idleTimer = setTimeout(
          () => finish(() => resolve({ stdout, stderr, exitCode: null })),
          options.idleMs,
        );
      }
    });
    proc.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < MAX_OUTPUT_CHARS) stderr += chunk.toString("utf8");
    });
    proc.on("close", (code) => finish(() => resolve({ stdout, stderr, exitCode: code })));
  });
}

function snapshot(
  target: QuotaProbeTarget,
  fields: Omit<AgentQuotaSnapshot, "agentId" | "provider" | "checkedAt">,
): AgentQuotaSnapshot {
  return {
    agentId: target.agentId,
    provider: target.provider,
    checkedAt: Date.now(),
    ...fields,
  };
}

function firstLine(text: string): string {
  const line = stripAnsi(text)
    .split("\n")
    .map((item) => item.trim())
    .find((item) => item !== "");
  return line === undefined ? "" : line.slice(0, 300);
}

export interface CreateKiroQuotaProbeOptions {
  readonly whoamiTimeoutMs?: number | undefined;
  readonly usageTimeoutMs?: number | undefined;
  readonly idleMs?: number | undefined;
  /** 跑 `/usage` 时的工作目录(Kiro 会在这里记一条空会话),默认系统临时目录。 */
  readonly cwd?: string | undefined;
  readonly resolveCommand?: ((target: QuotaProbeTarget) => string) | undefined;
}

export function createKiroQuotaProbe(options?: CreateKiroQuotaProbeOptions): QuotaProbe {
  const whoamiTimeoutMs = options?.whoamiTimeoutMs ?? DEFAULT_WHOAMI_TIMEOUT_MS;
  const usageTimeoutMs = options?.usageTimeoutMs ?? DEFAULT_USAGE_TIMEOUT_MS;
  const idleMs = options?.idleMs ?? DEFAULT_IDLE_MS;
  const resolveCommand =
    options?.resolveCommand ?? ((target: QuotaProbeTarget) => resolveKiroCli(target.command));
  return {
    id: "kiro",
    matches: isKiroTarget,
    probe: async (target, signal) => {
      const bin = resolveCommand(target);
      const env: NodeJS.ProcessEnv = { ...process.env, ...target.env, NO_COLOR: "1" };
      const cwd = options?.cwd ?? os.tmpdir();
      try {
        // whoami 不开会话、一秒左右:先确认登录并拿邮箱,没登录就不用起 chat
        const who = await run(bin, ["whoami"], { env, cwd, timeoutMs: whoamiTimeoutMs, signal });
        const identity = parseKiroWhoami(`${who.stdout}\n${who.stderr}`, who.exitCode);
        if (!identity.loggedIn) {
          const detail = firstLine(`${who.stderr}\n${who.stdout}`);
          return snapshot(target, {
            status: "unauthenticated",
            accountType: "unknown",
            ...(detail === "" ? {} : { message: detail }),
          });
        }

        const usage = await run(bin, ["chat", "--no-interactive", "/usage", "--v2"], {
          env,
          cwd,
          timeoutMs: usageTimeoutMs,
          signal,
          idleMs,
          done: (stdout) => /manage your plan/i.test(stdout),
        });
        const output = `${usage.stdout}\n${usage.stderr}`;
        const report = parseKiroUsage(usage.stdout) ?? parseKiroUsage(output);
        if (report !== null) {
          return snapshot(target, {
            status: "ok",
            accountType: "subscription",
            planType: report.planType,
            email: identity.email,
            primary: report.primary,
            secondary: null,
            credits: report.credits,
          });
        }
        const detail = firstLine(`${usage.stderr}\n${usage.stdout}`);
        if (isAuthErrorText(output)) {
          return snapshot(target, {
            status: "unauthenticated",
            accountType: "unknown",
            ...(detail === "" ? {} : { message: detail }),
          });
        }
        return snapshot(target, {
          status: "error",
          accountType: "unknown",
          email: identity.email,
          message:
            detail === ""
              ? `Kiro CLI exited without a usage report (code=${String(usage.exitCode)}).`
              : detail,
        });
      } catch (error) {
        return snapshot(target, {
          status: "error",
          accountType: "unknown",
          message: error instanceof Error ? error.message : String(error),
        });
      }
    },
  };
}

export const kiroQuotaProbe: QuotaProbe = createKiroQuotaProbe();
