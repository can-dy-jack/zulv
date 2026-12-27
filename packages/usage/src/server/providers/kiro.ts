import { launchSpec } from "@zulv/provider-core/server/launch";
import { killChildTree } from "@zulv/provider-core/server/processGroup";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import type { AgentQuotaSnapshot, QuotaCredits, QuotaWindow } from "../../types.ts";
import type { QuotaProbe, QuotaProbeTarget } from "../probe.ts";

// Kiro 的 ACP 扩展方法 `_kiro/account/getUsage` 直接返回 GetUsageLimits 的结构化结果(套餐、赠送池、加购包),
// 不起会话、不留聊天记录,实测 2 秒左右。老版本 CLI 没这个方法(JSON-RPC -32601 或返回结构不认得)才退回
// `chat --no-interactive /usage --v2` 文本解析(要起 chat 进程、10 秒以上,还会在 Kiro 留一条空会话记录)。
const DEFAULT_WHOAMI_TIMEOUT_MS = 15_000;
const DEFAULT_USAGE_TIMEOUT_MS = 25_000;
/** 有输出之后安静这么久就当它说完了(CLI 打印完还要几秒才退出,只给回退文本模式用)。 */
const DEFAULT_IDLE_MS = 2_000;
const MAX_OUTPUT_CHARS = 64 * 1024;
const MAX_RPC_BUFFER_CHARS = 512 * 1024;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const asString = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;
const asNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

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

function clampPercent(value: number): number {
  return Math.round(Math.min(100, Math.max(0, value)) * 10) / 10;
}

/** `KIRO PRO+` → `Kiro Pro+`(套餐名是品牌名,不翻译)。 */
function formatPlan(raw: string): string {
  return raw
    .trim()
    .split(/\s+/)
    .map((word) => word.charAt(0) + word.slice(1).toLowerCase())
    .join(" ");
}

function localDayStart(year: number, month: number, day: number): number | null {
  const date = new Date(year, month - 1, day);
  return Number.isNaN(date.getTime()) ? null : Math.floor(date.getTime() / 1000);
}

/** 从现在起 N 天后那天的当地零点(`daysUntilExpiry` 只有天数,不拼一个伪精确的时刻)。 */
function expiryFromDays(now: Date, days: number): number | null {
  return localDayStart(now.getFullYear(), now.getMonth() + 1, now.getDate() + Math.floor(days));
}

/** `YYYY-MM-DD` → 本地零点 Unix 秒。 */
function parseIsoDay(text: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim());
  return match === null
    ? null
    : localDayStart(Number(match[1]), Number(match[2]), Number(match[3]));
}

/** 当地时间那天零点的 Unix 秒;`MM/DD` 没写年份,已经过去就算明年。 */
function parseResetDate(text: string, now: Date): number | null {
  const iso = /resets on (\d{4})-(\d{2})-(\d{2})/i.exec(text);
  if (iso !== null) {
    return localDayStart(Number(iso[1]), Number(iso[2]), Number(iso[3]));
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

interface KiroCreditPool {
  /** 单条额度池的名字;老版只有一条未命名 `Bonus credits` 时是 null(只汇总进 `credits`)。 */
  readonly label: string | null;
  readonly used: number;
  readonly total: number;
  /** 到期时间(Unix 秒,近似到当天);失效不重置,所以放 `expiresAt` 而不是 `resetsAt`。 */
  readonly expiresAt: number | null;
}

/**
 * 有名字的点数池(赠送、加购)各自一行进 `extra`,标成 `bonus`;只有老版那条没名字的 `Bonus credits`
 * 没法单列,才汇总进 `credits`。不再把各池的剩余加成一个"附加点数":Kiro 没有这么一个池,和逐池的行重复。
 */
function poolsToFields(pools: ReadonlyArray<KiroCreditPool>): {
  readonly credits: QuotaCredits | null;
  readonly extra: ReadonlyArray<QuotaWindow>;
} {
  const unnamed = pools.filter((pool) => pool.label === null);
  const credits: QuotaCredits | null =
    unnamed.length === 0
      ? null
      : {
          hasCredits: true,
          unlimited: false,
          balance: formatAmount(
            unnamed.reduce((sum, pool) => sum + Math.max(0, pool.total - pool.used), 0),
          ),
        };
  const extra: QuotaWindow[] = pools
    .filter((pool) => pool.label !== null && pool.total > 0)
    .map((pool) => ({
      usedPercent: pool.total > 0 ? clampPercent((pool.used / pool.total) * 100) : 0,
      windowDurationMins: null,
      resetsAt: null,
      ...(pool.expiresAt !== null ? { expiresAt: pool.expiresAt } : {}),
      label: pool.label,
      used: pool.used,
      limit: pool.total,
      bonus: true,
    }));
  return { credits, extra };
}

export interface KiroUsageReport {
  readonly planType: string | null;
  readonly primary: QuotaWindow | null;
  readonly credits: QuotaCredits | null;
  readonly extra?: ReadonlyArray<QuotaWindow>;
}

/**
 * 解析 `kiro-cli chat --no-interactive /usage --v2` 的输出(老版本回退用)。认得三种写法:
 * - 3.14+ 拆行赠送池:`Bonus credits` 下一行一个 `<名字>: used/total credits used, expires in N days`
 * - 3.x 套餐行:`Estimated Usage | resets on 2027-01-01 | KIRO PRO+` + `Credits (0.00 of 574 covered in plan), 0.0%`
 * - 旧版方框:`Monthly credits:` 进度条 + `Bonus credits:` 下一行 `x/y credits used`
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
      usedPercent: clampPercent(usedPercent),
      windowDurationMins: null,
      resetsAt: parseResetDate(text, now),
      ...(used !== null && limit !== null ? { used, limit } : {}),
    };
  }

  const pools: KiroCreditPool[] = [];
  const named =
    /^\s*(?:[┃|]\s*)?([^\n:]{1,60}?)\s*:\s*([\d.,]+)\s*\/\s*([\d.,]+)\s*credits used(?:,\s*expires in\s+(\d+)\s+days)?/gim;
  for (const match of text.matchAll(named)) {
    const name = (match[1] ?? "").trim();
    const poolUsed = parseAmount(match[2] ?? "");
    const poolTotal = parseAmount(match[3] ?? "");
    if (poolUsed === null || poolTotal === null || poolTotal <= 0) continue;
    const days = match[4] === undefined ? null : Number(match[4]);
    pools.push({
      label: /^bonus credits$/i.test(name) ? null : name,
      used: poolUsed,
      total: poolTotal,
      expiresAt: days !== null && Number.isFinite(days) ? expiryFromDays(now, days) : null,
    });
  }
  if (pools.length === 0) {
    const bonus =
      /Bonus credits:[^\d]{0,40}?([\d.,]+)\s*\/\s*([\d.,]+)(?:\s*credits used,\s*expires in\s+(\d+)\s+days)?/i.exec(
        text,
      );
    const bonusUsed = bonus?.[1] === undefined ? null : parseAmount(bonus[1]);
    const bonusLimit = bonus?.[2] === undefined ? null : parseAmount(bonus[2]);
    if (bonusUsed !== null && bonusLimit !== null && bonusLimit > 0) {
      const days = bonus?.[3] === undefined ? null : Number(bonus[3]);
      pools.push({
        label: null,
        used: bonusUsed,
        total: bonusLimit,
        expiresAt: days !== null && Number.isFinite(days) ? expiryFromDays(now, days) : null,
      });
    }
  }

  const { credits, extra } = poolsToFields(pools);
  if (planType === null && primary === null && credits === null) return null;
  return { planType, primary, credits, ...(extra.length > 0 ? { extra } : {}) };
}

/** Kiro ACP `_kiro/account/getUsage` 返回的 `data`(`transformUsageLimits` 的结果)→ 额度报告;结构不符返回 null。 */
export function parseKiroAcpUsage(raw: unknown, now: Date = new Date()): KiroUsageReport | null {
  if (!isRecord(raw)) return null;
  if (!Array.isArray(raw["usageBreakdowns"]) && !Array.isArray(raw["bonusCredits"])) return null;

  const planName = asString(raw["planName"]);
  const planType = planName === null || planName === "Unknown" ? null : formatPlan(planName);
  const resetRaw = asString(raw["billingCycleReset"]);
  const resetsAt = resetRaw === null ? null : parseIsoDay(resetRaw);

  const breakdowns = Array.isArray(raw["usageBreakdowns"])
    ? raw["usageBreakdowns"].filter(isRecord)
    : [];
  const main =
    breakdowns.find((item) => /^credits?$/i.test(asString(item["displayName"]) ?? "")) ??
    breakdowns.find((item) => item["hasLimit"] === true && (asNumber(item["limit"]) ?? 0) > 0);
  let primary: QuotaWindow | null = null;
  if (main !== undefined) {
    const used = asNumber(main["used"]) ?? 0;
    const limit = asNumber(main["limit"]);
    if (main["hasLimit"] === true && limit !== null && limit > 0) {
      primary = {
        usedPercent: clampPercent((used / limit) * 100),
        windowDurationMins: null,
        resetsAt,
        used,
        limit,
      };
    } else {
      const percent = asNumber(main["percentage"]);
      if (percent !== null) {
        primary = {
          usedPercent: clampPercent(percent),
          windowDurationMins: null,
          resetsAt,
        };
      }
    }
  }

  const bonusPools: KiroCreditPool[] = [];
  const rawBonuses = Array.isArray(raw["bonusCredits"]) ? raw["bonusCredits"] : [];
  for (const item of rawBonuses) {
    if (!isRecord(item)) continue;
    const total = asNumber(item["total"]);
    if (total === null || total <= 0) continue;
    const days = asNumber(item["daysUntilExpiry"]);
    bonusPools.push({
      label: asString(item["name"]) ?? "Bonus credits",
      used: Math.max(0, asNumber(item["used"]) ?? 0),
      total,
      expiresAt: days !== null && days >= 0 ? expiryFromDays(now, days) : null,
    });
  }

  // 已购买且在有效期内的加购包:和赠送点数一样单独一行
  const addonPools: KiroCreditPool[] = [];
  const rawAddons = Array.isArray(raw["addOnCredits"]) ? raw["addOnCredits"] : [];
  for (const item of rawAddons) {
    if (!isRecord(item) || item["isActive"] !== true) continue;
    const total = asNumber(item["total"]);
    if (total === null || total <= 0) continue;
    const expiryText = asString(item["expiresAt"]);
    const expiryMs = expiryText === null ? Number.NaN : Date.parse(`${expiryText} UTC`);
    addonPools.push({
      label: "Add-on credits",
      used: Math.max(0, asNumber(item["used"]) ?? 0),
      total,
      expiresAt: Number.isFinite(expiryMs) ? Math.floor(expiryMs / 1000) : null,
    });
  }

  const { credits, extra } = poolsToFields([...bonusPools, ...addonPools]);
  if (planType === null && primary === null && extra.length === 0) return null;
  return { planType, primary, credits, ...(extra.length > 0 ? { extra } : {}) };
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

export class KiroRpcError extends Error {
  readonly code: number | null;
  constructor(code: number | null, message: string) {
    super(message);
    this.code = code;
  }
}

/** ACP 扩展不存在或返回结构不认得时抛出,触发回退到文本 `/usage --v2`。 */
export class KiroAcpUnsupportedError extends Error {}

type KiroAcpOutcome =
  | { readonly kind: "report"; readonly report: KiroUsageReport }
  | { readonly kind: "failed"; readonly message: string };

/** 起 `kiro-cli acp`,握手后调 `_kiro/account/getUsage`(只读账号额度,不建会话、不调模型)。 */
function askKiroAcpUsage(
  bin: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<KiroAcpOutcome> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(new Error("Quota probe aborted."));
      return;
    }
    const launch = launchSpec(bin, ["acp"], { env });
    const child = spawn(launch.command, [...launch.args], {
      ...(launch.shell === true ? { shell: true } : {}),
      cwd: os.tmpdir(),
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const waiting = new Map<number, { ok: (result: unknown) => void; fail: (e: Error) => void }>();
    let nextId = 0;
    let buffer = "";
    let stderr = "";
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      killChildTree(child);
      fn();
    };
    const onAbort = () => finish(() => reject(new Error("Quota probe aborted.")));
    const timer = setTimeout(
      () =>
        finish(() =>
          reject(
            new Error(
              `Kiro ACP quota probe timed out after ${timeoutMs}ms.${stderr.trim() === "" ? "" : ` ${stderr.trim().slice(0, 300)}`}`,
            ),
          ),
        ),
      timeoutMs,
    );
    signal?.addEventListener("abort", onAbort, { once: true });
    const request = (method: string, params: unknown) =>
      new Promise<unknown>((ok, fail) => {
        const id = ++nextId;
        waiting.set(id, { ok, fail });
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });

    child.on("error", (error) => finish(() => reject(error)));
    child.on("close", (code) =>
      finish(() =>
        reject(
          new Error(
            `Kiro ACP exited before answering (code=${String(code)}).${stderr.trim() === "" ? "" : ` ${stderr.trim().slice(0, 300)}`}`,
          ),
        ),
      ),
    );
    child.stdin.on("error", () => {});
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < MAX_OUTPUT_CHARS) stderr += chunk.toString("utf8");
    });
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      if (buffer.length > MAX_RPC_BUFFER_CHARS)
        return finish(() => reject(new Error("Kiro ACP sent too much output.")));
      for (let index = buffer.indexOf("\n"); index >= 0; index = buffer.indexOf("\n")) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        let message: unknown;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        // 只收我们自己请求的回应;通知和 agent 发来的请求都不管
        if (!isRecord(message) || typeof message["id"] !== "number" || "method" in message)
          continue;
        const pending = waiting.get(message["id"]);
        if (pending === undefined) continue;
        waiting.delete(message["id"]);
        const error = message["error"];
        if (isRecord(error))
          pending.fail(
            new KiroRpcError(
              asNumber(error["code"]),
              asString(error["message"]) ?? "Kiro returned an error.",
            ),
          );
        else pending.ok(message["result"]);
      }
    });

    void (async (): Promise<KiroAcpOutcome> => {
      await request("initialize", { protocolVersion: 1, clientCapabilities: {} });
      const result = await request("_kiro/account/getUsage", {});
      if (!isRecord(result) || typeof result["success"] !== "boolean") {
        throw new KiroAcpUnsupportedError("Kiro ACP getUsage response has an unknown shape.");
      }
      if (result["success"] !== true) {
        return {
          kind: "failed",
          message: asString(result["message"]) ?? "Kiro failed to retrieve usage information.",
        };
      }
      const report = parseKiroAcpUsage(result["data"]);
      if (report === null) {
        throw new KiroAcpUnsupportedError("Kiro ACP getUsage returned an unrecognized payload.");
      }
      return { kind: "report", report };
    })().then(
      (outcome) => finish(() => resolve(outcome)),
      (error: unknown) =>
        finish(() => reject(error instanceof Error ? error : new Error(String(error)))),
    );
  });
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
    const launch = launchSpec(bin, args, { env: options.env });
    const proc = spawn(launch.command, [...launch.args], {
      ...(launch.shell === true ? { shell: true } : {}),
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const stop = () => {
      killChildTree(proc);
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

function okSnapshot(
  target: QuotaProbeTarget,
  email: string | null,
  report: KiroUsageReport,
): AgentQuotaSnapshot {
  return snapshot(target, {
    status: "ok",
    accountType: "subscription",
    planType: report.planType,
    email,
    primary: report.primary,
    secondary: null,
    ...(report.extra !== undefined && report.extra.length > 0 ? { extra: report.extra } : {}),
    credits: report.credits,
  });
}

function failureSnapshot(
  target: QuotaProbeTarget,
  email: string | null,
  detail: string,
): AgentQuotaSnapshot {
  const unauthenticated = isAuthErrorText(detail);
  return snapshot(target, {
    status: unauthenticated ? "unauthenticated" : "error",
    accountType: "unknown",
    ...(unauthenticated || email === null ? {} : { email }),
    ...(detail === "" ? {} : { message: detail.slice(0, 300) }),
  });
}

function firstLine(text: string): string {
  const line = stripAnsi(text)
    .split("\n")
    .map((item) => item.trim())
    .find((item) => item !== "");
  return line === undefined ? "" : line.slice(0, 300);
}

function isMethodUnsupported(error: unknown): boolean {
  return (
    error instanceof KiroAcpUnsupportedError ||
    (error instanceof KiroRpcError && error.code === -32601)
  );
}

export interface CreateKiroQuotaProbeOptions {
  readonly whoamiTimeoutMs?: number | undefined;
  readonly usageTimeoutMs?: number | undefined;
  readonly idleMs?: number | undefined;
  /** 跑回退的文本 `/usage` 时的工作目录(Kiro 会在这里记一条空会话),默认系统临时目录。 */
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
        // whoami 不开会话、一秒左右:先确认登录并拿邮箱,没登录就不用起 ACP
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

        try {
          const acp = await askKiroAcpUsage(bin, env, usageTimeoutMs, signal);
          if (acp.kind === "report") return okSnapshot(target, identity.email, acp.report);
          return failureSnapshot(target, identity.email, acp.message);
        } catch (error) {
          if (!isMethodUnsupported(error)) throw error;
          // 老版本 CLI 没有 `_kiro/account/getUsage`,退回文本 `/usage --v2`
        }

        const usage = await run(bin, ["chat", "--no-interactive", "/usage", "--v2"], {
          env,
          cwd,
          timeoutMs: 45_000,
          signal,
          idleMs,
          done: (stdout) => /manage your plan/i.test(stdout),
        });
        const output = `${usage.stdout}\n${usage.stderr}`;
        const report = parseKiroUsage(usage.stdout) ?? parseKiroUsage(output);
        if (report !== null) return okSnapshot(target, identity.email, report);
        return failureSnapshot(
          target,
          identity.email,
          firstLine(`${usage.stderr}\n${usage.stdout}`) ||
            `Kiro CLI exited without a usage report (code=${String(usage.exitCode)}).`,
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (isAuthErrorText(message)) {
          return snapshot(target, {
            status: "unauthenticated",
            accountType: "unknown",
            message,
          });
        }
        return snapshot(target, {
          status: "error",
          accountType: "unknown",
          message,
        });
      }
    },
  };
}

export const kiroQuotaProbe: QuotaProbe = createKiroQuotaProbe();
