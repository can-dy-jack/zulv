import { launchSpec } from "@zulv/provider-core/server/launch";
import { killChildTree } from "@zulv/provider-core/server/processGroup";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import type { AgentQuotaSnapshot, QuotaWindow } from "../../types.ts";
import type { QuotaProbe, QuotaProbeTarget } from "../probe.ts";

// Grok Build 的 `grok usage` 要连后台服务,常常不可用;它的 ACP 服务(`grok agent stdio`)有扩展方法,
// 用 Grok 自己缓存的登录回答:套餐、本周额度池已用百分比和重置时间(和 grok.com 的用量页一致)。
// `initialize` 之后直接问,不用开会话(开会话会在 Grok 那边留一条会话记录),约 1 秒。
// 2.0(unified,实测 2.0.25)把 `_x.ai/billing` 换成了 `_x.ai/account/usage`,响应形状也变了
// (见 `parseGrokAccountUsage`);先问新的,-32601(没有这个方法)再退回 1.x 的旧方法,两个都没有才报 unsupported。
const ACCOUNT_USAGE_METHOD = "_x.ai/account/usage";
const BILLING_METHOD = "_x.ai/billing";
const USAGE_METHODS: ReadonlyArray<string> = [ACCOUNT_USAGE_METHOD, BILLING_METHOD];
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

/**
 * `_x.ai/account/usage`(2.0 unified 实测 2.0.25)的响应换成额度快照:
 * `{ kind: "planUsage", plan, period, usedPercent, resetsAtMs, onDemand: { mode, usedCents }, partialFailure }`。
 * 只认实测过的形状:`period` 只有 `weekly` 认(7 天),`onDemand.mode` 只有 `unlimited` 认(没有上限、不画窗口),
 * 别的取值不猜;`resetsAtMs` 是毫秒时间戳。
 */
export function parseGrokAccountUsage(
  agentId: string,
  provider: string,
  response: unknown,
  checkedAt: number,
): AgentQuotaSnapshot {
  const base = { agentId, provider, checkedAt };
  if (!isRecord(response) || response["kind"] !== "planUsage") {
    return {
      ...base,
      status: "error",
      accountType: "unknown",
      message: "Unexpected usage response.",
    };
  }
  const plan = asString(response["plan"]);
  const percent = asNumber(response["usedPercent"]);
  const resetsAtMs = asNumber(response["resetsAtMs"]);
  const primary: QuotaWindow | null =
    percent === null
      ? null
      : {
          usedPercent: clampPercent(percent),
          windowDurationMins: asString(response["period"]) === "weekly" ? 7 * 1440 : null,
          resetsAt: resetsAtMs === null ? null : Math.floor(resetsAtMs / 1000),
        };
  if (primary === null) {
    return {
      ...base,
      status: "unsupported",
      accountType: "unknown",
      ...(plan === null ? {} : { planType: plan }),
      message: "Grok did not report plan usage for this account.",
    };
  }
  return {
    ...base,
    status: "ok",
    accountType: "subscription",
    ...(plan === null ? {} : { planType: plan }),
    primary,
    secondary: null,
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

interface GrokAnswer {
  /** 真正回答的那个方法(2.0 回 `_x.ai/account/usage`,1.x 回 `_x.ai/billing`)。 */
  readonly method: string;
  readonly result: unknown;
}

/**
 * 起 `grok agent stdio`,握手后按顺序问一组扩展方法:第一个不回 -32601(没有这个方法)的就取它的结果,
 * 拿到结果就结束进程;方法全返回 -32601 时抛最后一个的错误。
 */
function askGrok(
  bin: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  methods: ReadonlyArray<string>,
): Promise<GrokAnswer> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) return reject(new Error("Quota probe aborted."));
    // Windows 上 npm 装的 grok 是 .cmd 垫片,要经 cmd.exe 起(见 launchSpec)
    const launch = launchSpec(bin, ["agent", "stdio"], { env });
    const child = spawn(launch.command, [...launch.args], {
      ...(launch.shell === true ? { shell: true } : {}),
      cwd: os.tmpdir(),
      env,
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    let settled = false;
    let buffer = "";
    let methodIndex = 0;
    let inFlight: { id: number; method: string } | null = null;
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
      () => finish(() => reject(new Error(`Grok quota probe timed out after ${timeoutMs}ms.`))),
      timeoutMs,
    );
    signal?.addEventListener("abort", onAbort, { once: true });
    let nextId = 1;
    const send = (method: string, params: unknown): number => {
      const id = nextId++;
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      return id;
    };
    const rpcError = (error: Record<string, unknown>) =>
      new GrokRpcError({
        code: asNumber(error["code"]),
        message: asString(error["message"]) ?? "Grok returned an error.",
      });
    const askNext = () => {
      const method = methods[methodIndex];
      if (method === undefined) return finish(() => reject(new Error("Grok has no usage method.")));
      inFlight = { id: send(method, {}), method };
    };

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
        const error = message["error"];
        if (inFlight === null) {
          // 还在等 initialize 的响应
          if (isRecord(error)) return finish(() => reject(rpcError(error)));
          askNext();
          continue;
        }
        if (message["id"] !== inFlight.id) continue;
        const method = inFlight.method;
        if (isRecord(error)) {
          const failure = rpcError(error);
          // 这个版本没有这个方法:换下一个(1.x 没有 `_x.ai/account/usage`,2.0 没有 `_x.ai/billing`)
          if (failure.code === -32601 && methodIndex + 1 < methods.length) {
            methodIndex += 1;
            askNext();
            continue;
          }
          return finish(() => reject(failure));
        }
        return finish(() => resolve({ method, result: message["result"] }));
      }
    });
    send("initialize", { protocolVersion: 1, clientCapabilities: {} });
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
        const { method, result } = await askGrok(
          resolveCommand(target),
          { ...process.env, ...target.env, NO_COLOR: "1" },
          timeoutMs,
          signal,
          USAGE_METHODS,
        );
        return method === ACCOUNT_USAGE_METHOD
          ? parseGrokAccountUsage(target.agentId, target.provider, result, Date.now())
          : parseGrokQuota(target.agentId, target.provider, result, Date.now());
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof GrokRpcError) {
          // 这个 Grok 版本两个用量方法都没有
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
