import { launchSpec } from "@zulv/provider-core/server/launch";
import { killChildTree } from "@zulv/provider-core/server/processGroup";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import type { AgentQuotaAccountType, AgentQuotaSnapshot, QuotaWindow } from "../../types.ts";
import type { QuotaProbe, QuotaProbeTarget } from "../probe.ts";

// Claude Code(claude-agent-acp ≥ 0.118):ACP 的 `quota/status`(initialize 里声明 `agentCapabilities.quota`)。
// 适配器借一个活着的会话读账号用量(和 `/usage` 同一份数据,只读、不调模型、不花额度),按"池"给出 5 小时 / 每周 /
// 各模型每周 / 额外用量。所以要先 `session/new`:带 `_meta.claudeCode.options` 让它不读用户的设置(不跑 hook、
// 不起用户的 MCP、不存会话记录),问完 `session/close`。
const DEFAULT_TIMEOUT_MS = 25_000;
const MAX_OUTPUT_CHARS = 512 * 1024;
const CLOSE_GRACE_MS = 2_000;
const USAGE_URL = "https://claude.ai/settings/usage";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const asString = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;
const asNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

function isClaudeTarget(target: QuotaProbeTarget): boolean {
  if (target.provider === "claude" || target.provider === "claude-acp") return true;
  const name = path.posix.basename((target.command[0] ?? "").replace(/\\/g, "/")).toLowerCase();
  return name === "claude-agent-acp" || name === "claude-agent-acp.exe";
}

export interface ClaudeQuotaReport {
  /** 适配器声明了 `quota`(0.118 之前没有)。 */
  readonly supported: boolean;
  /** `quota/status` 的 `pools`。 */
  readonly pools: ReadonlyArray<unknown>;
  /** `auth/status` 的结果;没问到是 null。 */
  readonly auth: unknown;
}

/** ISO 8601 的时长 `PT5H` / `P7D` → 分钟;认不出是 null。 */
function durationMins(value: unknown): number | null {
  const match =
    typeof value === "string" ? /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/.exec(value) : null;
  if (match === null) return null;
  const mins = Number(match[1] ?? 0) * 1440 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0);
  return mins > 0 ? mins : null;
}

/** 一个计量表 → 窗口;没有用量又没用完的(只知道状态)不画。 */
function meterWindow(meter: Record<string, unknown>): QuotaWindow | null {
  const exceeded = meter["status"] === "exceeded";
  const percent = asNumber(meter["usedPercent"]) ?? (exceeded ? 100 : null);
  if (percent === null) return null;
  const resets = asString(meter["resetsAt"]);
  const resetsMs = resets === null ? Number.NaN : Date.parse(resets);
  return {
    usedPercent: Math.max(0, Math.min(100, percent)),
    windowDurationMins: durationMins(meter["window"]),
    resetsAt: Number.isFinite(resetsMs) ? Math.floor(resetsMs / 1000) : null,
    ...(exceeded ? { limited: true } : {}),
  };
}

/** 登录方式:Claude 订阅、API key 还是别的(网关、云厂商)。 */
function accountOf(auth: unknown): {
  readonly state: string | null;
  readonly accountType: AgentQuotaAccountType;
  readonly planType: string | null;
  readonly email: string | null;
} {
  const accounts = isRecord(auth) && Array.isArray(auth["accounts"]) ? auth["accounts"] : [];
  const records = accounts.filter(isRecord);
  const account = records.find((entry) => entry["active"] === true) ?? records[0];
  const meta = isRecord(account?.["_meta"]) ? account["_meta"] : null;
  const kind = isRecord(meta?.["claudeCode"]) ? meta["claudeCode"]["kind"] : null;
  const accountType =
    kind === "account" ? "subscription" : kind === "api_key" ? "apiKey" : "unknown";
  return {
    state: isRecord(auth) ? asString(auth["state"]) : null,
    accountType,
    planType: accountType === "subscription" ? asString(account?.["label"]) : null,
    email: asString(account?.["email"]),
  };
}

/**
 * `quota/status` 的池 → 额度快照。`plan` 池的 5 小时、每周是主次窗口(其余计量表进 `extra`),
 * `seven_day_<模型>` 池是各模型的每周额度,`extra_usage` 是额外用量(币种是美元时带 已用 / 上限)。
 */
export function parseClaudeQuota(
  agentId: string,
  provider: string,
  report: ClaudeQuotaReport,
  checkedAt: number,
): AgentQuotaSnapshot {
  const base = { agentId, provider, checkedAt };
  const account = accountOf(report.auth);
  if (account.state === "unauthenticated")
    return {
      ...base,
      status: "unauthenticated",
      accountType: "unknown",
      message: "Claude Code is not signed in.",
    };
  if (!report.supported)
    return {
      ...base,
      status: "unsupported",
      accountType: account.accountType,
      message: "This claude-agent-acp does not report usage limits; version 0.118 or later does.",
    };
  const plan: QuotaWindow[] = [];
  const extra: QuotaWindow[] = [];
  let url: string | null = null;
  for (const pool of report.pools.filter(isRecord)) {
    const poolId = asString(pool["poolId"]);
    if (pool["state"] === "unavailable" || poolId === null) continue;
    url ??= asString(pool["url"]);
    const model = asString(pool["label"])?.replace(/\s+weekly$/i, "") ?? null;
    for (const meter of Array.isArray(pool["meters"]) ? pool["meters"].filter(isRecord) : []) {
      const window = meterWindow(meter);
      if (window === null) continue;
      const meterId = meter["meterId"];
      if (poolId === "plan") {
        if (meterId === "five_hour") plan.unshift({ ...window, id: "claudeFiveHour" });
        else if (meterId === "seven_day") plan.push({ ...window, id: "claudeWeekly" });
        else extra.push({ ...window, label: asString(meter["label"]) });
      } else if (poolId === "extra_usage") {
        const usd = asString(meter["unit"])?.toUpperCase() === "USD";
        const used = asNumber(meter["used"]);
        const limit = asNumber(meter["limit"]);
        extra.push({
          ...window,
          id: "claudeExtraUsage",
          ...(usd && used !== null && limit !== null ? { used, limit, unit: "usd" as const } : {}),
        });
      } else extra.push({ ...window, id: "claudeModelWeekly", label: model });
    }
  }
  const [primary = null, secondary = null, ...more] = plan;
  const windows = [...more, ...extra];
  const identity = {
    accountType: account.accountType,
    ...(account.planType === null ? {} : { planType: account.planType }),
    ...(account.email === null ? {} : { email: account.email }),
  };
  if (primary === null && windows.length === 0)
    return {
      ...base,
      status: "unsupported",
      ...identity,
      message:
        account.accountType === "apiKey"
          ? "Claude Code is using an API key, which has no subscription limits."
          : "Claude Code did not report usage limits for this account.",
    };
  return {
    ...base,
    status: "ok",
    ...identity,
    primary,
    secondary,
    ...(windows.length === 0 ? {} : { extra: windows }),
    workspace: { name: null, url: url ?? USAGE_URL },
  };
}

export class ClaudeRpcError extends Error {
  readonly code: number | null;
  constructor(code: number | null, message: string) {
    super(message);
    this.code = code;
  }
}

/** 起 claude-agent-acp:握手、开一个不读用户设置的会话、问 `quota/status` 和 `auth/status`,关掉会话。 */
function askClaude(
  command: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<ClaudeQuotaReport> {
  const [bin, ...args] = command;
  if (bin === undefined || bin === "")
    return Promise.reject(new Error("The Claude adapter command is missing."));
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) return reject(new Error("Quota probe aborted."));
    // Windows 上 npm 装的适配器是 .cmd 垫片,要经 cmd.exe 起(见 launchSpec)
    const launch = launchSpec(bin, args, { env });
    const child = spawn(launch.command, [...launch.args], {
      ...(launch.shell === true ? { shell: true } : {}),
      cwd: os.tmpdir(),
      env,
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    const waiting = new Map<number, { ok: (result: unknown) => void; fail: (e: Error) => void }>();
    let nextId = 0;
    let buffer = "";
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      // Windows 上经 cmd.exe 起的:只结束 cmd.exe 的话适配器会留下来,要连子孙一起结束
      killChildTree(child);
      fn();
    };
    const onAbort = () => finish(() => reject(new Error("Quota probe aborted.")));
    const timer = setTimeout(
      () => finish(() => reject(new Error(`Claude quota probe timed out after ${timeoutMs}ms.`))),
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
    child.on("close", () => finish(() => reject(new Error("Claude exited before answering."))));
    child.stdin.on("error", () => {});
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      if (buffer.length > MAX_OUTPUT_CHARS)
        return finish(() => reject(new Error("Claude sent too much output.")));
      for (let index = buffer.indexOf("\n"); index >= 0; index = buffer.indexOf("\n")) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        let message: unknown;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        // 只要我们自己请求的回应;通知(用量、命令列表)和 agent 发来的请求都不管
        if (!isRecord(message) || typeof message["id"] !== "number" || "method" in message)
          continue;
        const pending = waiting.get(message["id"]);
        if (pending === undefined) continue;
        waiting.delete(message["id"]);
        const error = message["error"];
        if (isRecord(error))
          pending.fail(
            new ClaudeRpcError(
              asNumber(error["code"]),
              asString(error["message"]) ?? "Claude returned an error.",
            ),
          );
        else pending.ok(message["result"]);
      }
    });

    void (async (): Promise<ClaudeQuotaReport> => {
      const init = await request("initialize", { protocolVersion: 1, clientCapabilities: {} });
      const capabilities = isRecord(init) ? init["agentCapabilities"] : null;
      const askAuth = () =>
        isRecord(capabilities) &&
        isRecord(capabilities["auth"]) &&
        capabilities["auth"]["status"] != null
          ? request("auth/status", {}).catch(() => null)
          : Promise.resolve(null);
      if (!isRecord(capabilities) || capabilities["quota"] == null)
        return { supported: false, pools: [], auth: await askAuth() };
      const created = await request("session/new", {
        cwd: os.tmpdir(),
        mcpServers: [],
        _meta: {
          claudeCode: {
            options: { settingSources: [], strictMcpConfig: true, persistSession: false },
          },
        },
      });
      const status = await request("quota/status", {});
      const auth = await askAuth();
      const sessionId = isRecord(created) ? asString(created["sessionId"]) : null;
      if (sessionId !== null)
        await Promise.race([
          request("session/close", { sessionId }).catch(() => {}),
          new Promise((done) => setTimeout(done, CLOSE_GRACE_MS)),
        ]);
      const pools = isRecord(status) && Array.isArray(status["pools"]) ? status["pools"] : [];
      return { supported: true, pools, auth };
    })().then(
      (report) => finish(() => resolve(report)),
      (error: unknown) =>
        finish(() => reject(error instanceof Error ? error : new Error(String(error)))),
    );
  });
}

export interface CreateClaudeQuotaProbeOptions {
  readonly timeoutMs?: number | undefined;
}

export function createClaudeQuotaProbe(options?: CreateClaudeQuotaProbeOptions): QuotaProbe {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return {
    id: "claude",
    matches: isClaudeTarget,
    probe: async (target, signal) => {
      const fields = { agentId: target.agentId, provider: target.provider };
      try {
        const report = await askClaude(
          target.command,
          { ...process.env, ...target.env },
          timeoutMs,
          signal,
        );
        return parseClaudeQuota(target.agentId, target.provider, report, Date.now());
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // 建不了会话多半是没登录(-32000 auth_required)
        const unauthenticated = error instanceof ClaudeRpcError && error.code === -32000;
        return {
          ...fields,
          status: unauthenticated ? "unauthenticated" : "error",
          accountType: "unknown",
          checkedAt: Date.now(),
          message,
        };
      }
    },
  };
}

export const claudeQuotaProbe: QuotaProbe = createClaudeQuotaProbe();
