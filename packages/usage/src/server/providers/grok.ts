import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import type { AgentQuotaSnapshot, QuotaWindow } from "../../types.ts";
import type { QuotaProbe, QuotaProbeTarget } from "../probe.ts";

// Grok Build 的 `grok usage` 要连后台服务,常常不可用;它的 ACP 服务(`grok agent stdio`)有个扩展方法
// `_x.ai/billing`,用 Grok 自己缓存的登录回答:套餐、本周额度池已用百分比和重置时间(和 grok.com 的用量页一致)。
// `initialize` 之后直接问,不用开会话(开会话会在 Grok 那边留一条会话记录),约 1 秒。
const METHOD = "_x.ai/billing";
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_OUTPUT_CHARS = 256 * 1024;
const MINUTE_MS = 60_000;

function baseNameLower(filePath: string): string {
  return path.posix.basename(filePath.replace(/\\/g, "/")).toLowerCase();
}

function isGrokBinary(bin: string | undefined): boolean {
  if (bin === undefined || bin === "") return false;
  const name = baseNameLower(bin);
  return name === "grok" || name === "grok.exe";
}

function isGrokTarget(target: QuotaProbeTarget): boolean {
  return target.provider === "grok" || isGrokBinary(target.command[0]);
}

/** Grok 的启动命令(`grok agent stdio` 或 zulv 装的绝对路径)换成可执行文件本身。 */
export function resolveGrokCli(command: ReadonlyArray<string>): string {
  const first = command[0];
  return isGrokBinary(first) && first !== undefined ? first : "grok";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const asNumber = (value: unknown): number | null => {
  if (typeof value === "string" && value.trim() !== "") value = Number(value);
  return typeof value === "number" && Number.isFinite(value) ? value : null;
};
const asString = (value: unknown): string | null => (typeof value === "string" ? value : null);
const clampPercent = (value: number): number =>
  Math.round(Math.min(100, Math.max(0, value)) * 10) / 10;
/** 金额字段是 `{ val }`;只拿来算同一类字段之间的比例,单位不用知道。 */
const moneyVal = (value: unknown): number | null =>
  isRecord(value) ? asNumber(value["val"]) : asNumber(value);

function parseTime(value: unknown): number | null {
  const text = asString(value);
  if (text === null) return null;
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? null : ms;
}

/** 周期的长度(分钟):起止都有、且是整数天才算数(按月的周期天数不固定,不写)。 */
function periodMinutes(startMs: number | null, endMs: number | null): number | null {
  if (startMs === null || endMs === null || endMs <= startMs) return null;
  const mins = Math.round((endMs - startMs) / MINUTE_MS);
  return mins % 1440 === 0 && mins >= 1440 && mins <= 7 * 1440 ? mins : null;
}

/** `_x.ai/billing` 的响应(`{ config, subscription_tier, on_demand_enabled, … }`)换成额度快照。 */
export function parseGrokQuota(
  agentId: string,
  provider: string,
  response: unknown,
  checkedAt: number,
): AgentQuotaSnapshot {
  const base = { agentId, provider, checkedAt };
  if (!isRecord(response)) {
    return {
      ...base,
      status: "error",
      accountType: "unknown",
      message: "Unexpected usage response.",
    };
  }
  const tier = asString(response["subscription_tier"]);
  const config = isRecord(response["config"]) ? response["config"] : null;

  let primary: QuotaWindow | null = null;
  const percent = config === null ? null : asNumber(config["creditUsagePercent"]);
  if (config !== null && percent !== null) {
    const period = isRecord(config["currentPeriod"]) ? config["currentPeriod"] : null;
    const start = parseTime(period?.["start"] ?? config["billingPeriodStart"]);
    const end = parseTime(period?.["end"] ?? config["billingPeriodEnd"]);
    primary = {
      usedPercent: clampPercent(percent),
      windowDurationMins: periodMinutes(start, end),
      resetsAt: end === null ? null : Math.floor(end / 1000),
    };
  }

  // 按需用量(超出套餐之后按量付费):已用 / 上限,只给百分比
  const extra: QuotaWindow[] = [];
  const onDemandCap = config === null ? null : moneyVal(config["onDemandCap"]);
  const onDemandUsed = config === null ? null : moneyVal(config["onDemandUsed"]);
  if (response["on_demand_enabled"] !== false && onDemandCap !== null && onDemandCap > 0) {
    extra.push({
      id: "onDemand",
      usedPercent: clampPercent(((onDemandUsed ?? 0) / onDemandCap) * 100),
      windowDurationMins: null,
      resetsAt: null,
      ...((onDemandUsed ?? 0) >= onDemandCap ? { limited: true } : {}),
    });
  }

  if (primary === null && extra.length === 0) {
    return {
      ...base,
      status: "unsupported",
      accountType: "unknown",
      ...(tier === null ? {} : { planType: tier }),
      message: "Grok did not report plan usage for this account.",
    };
  }
  return {
    ...base,
    status: "ok",
    accountType: "subscription",
    ...(tier === null ? {} : { planType: tier }),
    primary,
    secondary: null,
    ...(extra.length === 0 ? {} : { extra }),
  };
}

interface RpcFailure {
  readonly code: number | null;
  readonly message: string;
}

class GrokRpcError extends Error {
  readonly code: number | null;
  constructor(failure: RpcFailure) {
    super(failure.message);
    this.code = failure.code;
  }
}

/** 起 `grok agent stdio`,握手后问一个扩展方法,拿到结果就结束进程。 */
function askGrok(
  bin: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) return reject(new Error("Quota probe aborted."));
    const child = spawn(bin, ["agent", "stdio"], {
      cwd: os.tmpdir(),
      env,
      stdio: ["pipe", "pipe", "ignore"],
    });
    let settled = false;
    let buffer = "";
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (child.exitCode === null && child.signalCode === null) child.kill();
      fn();
    };
    const onAbort = () => finish(() => reject(new Error("Quota probe aborted.")));
    const timer = setTimeout(
      () => finish(() => reject(new Error(`Grok quota probe timed out after ${timeoutMs}ms.`))),
      timeoutMs,
    );
    signal?.addEventListener("abort", onAbort, { once: true });
    const send = (id: number, method: string, params: unknown) =>
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);

    child.on("error", (error) => finish(() => reject(error)));
    child.on("close", () => finish(() => reject(new Error("Grok exited before answering."))));
    child.stdin.on("error", () => {});
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      if (buffer.length > MAX_OUTPUT_CHARS)
        return finish(() => reject(new Error("Grok sent too much output.")));
      for (let index = buffer.indexOf("\n"); index >= 0; index = buffer.indexOf("\n")) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        let message: unknown;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (!isRecord(message) || typeof message["id"] !== "number") continue;
        if (isRecord(message["error"])) {
          const error = message["error"];
          return finish(() =>
            reject(
              new GrokRpcError({
                code: asNumber(error["code"]),
                message: asString(error["message"]) ?? "Grok returned an error.",
              }),
            ),
          );
        }
        if (message["id"] === 1) send(2, METHOD, {});
        else if (message["id"] === 2) return finish(() => resolve(message["result"]));
      }
    });
    send(1, "initialize", { protocolVersion: 1, clientCapabilities: {} });
  });
}

const isAuthText = (text: string): boolean =>
  /not (?:logged|signed) in|log ?in required|sign ?in|unauthori[sz]ed|authentication required|expired/i.test(
    text,
  );

export interface CreateGrokQuotaProbeOptions {
  readonly timeoutMs?: number | undefined;
  readonly resolveCommand?: ((target: QuotaProbeTarget) => string) | undefined;
}

export function createGrokQuotaProbe(options?: CreateGrokQuotaProbeOptions): QuotaProbe {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const resolveCommand =
    options?.resolveCommand ?? ((target: QuotaProbeTarget) => resolveGrokCli(target.command));
  return {
    id: "grok",
    matches: isGrokTarget,
    probe: async (target, signal) => {
      const fields = { agentId: target.agentId, provider: target.provider };
      try {
        const response = await askGrok(
          resolveCommand(target),
          { ...process.env, ...target.env, NO_COLOR: "1" },
          timeoutMs,
          signal,
        );
        return parseGrokQuota(target.agentId, target.provider, response, Date.now());
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof GrokRpcError) {
          // 这个 Grok 版本没有 `_x.ai/billing`
          if (error.code === -32601)
            return {
              ...fields,
              status: "unsupported",
              accountType: "unknown",
              checkedAt: Date.now(),
              message: "This Grok version cannot report plan usage.",
            };
          if (error.code === -32000 || isAuthText(message))
            return {
              ...fields,
              status: "unauthenticated",
              accountType: "unknown",
              checkedAt: Date.now(),
              message,
            };
        }
        return {
          ...fields,
          status: "error",
          accountType: "unknown",
          checkedAt: Date.now(),
          message,
        };
      }
    },
  };
}

export const grokQuotaProbe: QuotaProbe = createGrokQuotaProbe();
