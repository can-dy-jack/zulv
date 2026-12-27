import { launchSpec } from "@zulv/provider-core/server/launch";
import { killChildTree } from "@zulv/provider-core/server/processGroup";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import type { AgentQuotaSnapshot, QuotaWindow } from "../../types.ts";
import type { QuotaProbe, QuotaProbeTarget } from "../probe.ts";

// Mistral Vibe(`vibe-acp`)内置 ACP 扩展方法:
// - `_auth/status`:握手后即可问,无需开会话即可确认是否已登录;
// - `_account/read` / `_identity/read`:开临时会话拿到 `sessionId` 后查询月度套餐用量(`budget.usage_percentage`、
//   `reset_at`、`payg_enabled`)、套餐类型(`plan`)与账号邮箱/工作区,用完发 `session/delete` 清理,不留会话记录。
const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_OUTPUT_CHARS = 256 * 1024;
/** 查询完成后等 `session/delete` 回执的宽限;等不到就当删掉了。 */
const DELETE_GRACE_MS = 2_000;
const BILLING_URL = "https://console.mistral.ai/billing";

function baseNameLower(filePath: string | undefined): string {
  return path.posix.basename((filePath ?? "").replace(/\\/g, "/")).toLowerCase();
}

function isVibeBinary(bin: string | undefined): boolean {
  if (bin === undefined || bin === "") return false;
  const name = baseNameLower(bin);
  return name === "vibe-acp" || name === "vibe-acp.exe";
}

export function isVibeTarget(target: QuotaProbeTarget): boolean {
  return (
    target.provider === "vibe" ||
    target.provider === "mistral-vibe" ||
    isVibeBinary(target.command[0])
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const asString = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;

const asNumber = (value: unknown): number | null => {
  if (typeof value === "string" && value.trim() !== "") value = Number(value);
  return typeof value === "number" && Number.isFinite(value) ? value : null;
};

const clampPercent = (value: number): number =>
  Math.round(Math.min(100, Math.max(0, value)) * 10) / 10;

function parseIsoEpochSeconds(value: unknown): number | null {
  const text = asString(value);
  if (text === null) return null;
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
}

const isAuthText = (text: string): boolean =>
  /not (?:logged|signed) in|log ?in required|sign ?in|missing api key|unauthori[sz]ed|authentication required|expired/i.test(
    text,
  );

export interface VibeRpcFailure {
  readonly code: number | null;
  readonly message: string;
}

export class VibeRpcError extends Error {
  readonly code: number | null;
  constructor(failure: VibeRpcFailure) {
    super(failure.message);
    this.code = failure.code;
  }
}

export interface VibeAcpAccountData {
  readonly authStatus: Record<string, unknown> | null;
  readonly account: Record<string, unknown> | null;
  readonly identity: Record<string, unknown> | null;
  readonly accountError: VibeRpcFailure | null;
}

/**
 * 起 `vibe-acp`,依次查 `_auth/status`、(若已登录)开临时会话查 `_account/read` + `_identity/read`,
 * 再发 `session/delete` 清理。供额度探测与账号探测共用。
 */
export function queryVibeAcp(
  command: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<VibeAcpAccountData> {
  const [bin, ...args] = command;
  if (bin === undefined || bin === "") {
    return Promise.reject(new Error("Mistral Vibe command is missing."));
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) return reject(new Error("Quota probe aborted."));
    const launch = launchSpec(bin, args, { env });
    const child = spawn(launch.command, [...launch.args], {
      ...(launch.shell === true ? { shell: true } : {}),
      cwd: os.tmpdir(),
      env,
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    let settled = false;
    let buffer = "";
    let authStatus: Record<string, unknown> | null = null;
    let sessionId: string | null = null;
    let account: Record<string, unknown> | null = null;
    let identity: Record<string, unknown> | null = null;
    let accountError: VibeRpcFailure | null = null;
    let accountDone = false;
    let identityDone = false;
    let resultsReady = false;
    let graceTimer: NodeJS.Timeout | null = null;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (graceTimer !== null) clearTimeout(graceTimer);
      signal?.removeEventListener("abort", onAbort);
      killChildTree(child);
      fn();
    };
    const onAbort = () => finish(() => reject(new Error("Quota probe aborted.")));
    const timer = setTimeout(
      () => finish(() => reject(new Error(`Mistral Vibe probe timed out after ${timeoutMs}ms.`))),
      timeoutMs,
    );
    signal?.addEventListener("abort", onAbort, { once: true });
    const send = (id: number, method: string, params: unknown) =>
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    const snapshot = (): VibeAcpAccountData => ({
      authStatus,
      account,
      identity,
      accountError,
    });
    const maybeCleanup = () => {
      if (!accountDone || !identityDone || resultsReady) return;
      resultsReady = true;
      if (sessionId !== null) {
        send(6, "session/delete", { sessionId });
        graceTimer = setTimeout(() => finish(() => resolve(snapshot())), DELETE_GRACE_MS);
      } else {
        finish(() => resolve(snapshot()));
      }
    };

    child.on("error", (error) => finish(() => reject(error)));
    child.on("close", () =>
      finish(() =>
        resultsReady
          ? resolve(snapshot())
          : reject(new Error("Mistral Vibe exited before answering.")),
      ),
    );
    child.stdin.on("error", () => {});
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      if (buffer.length > MAX_OUTPUT_CHARS)
        return finish(() => reject(new Error("Mistral Vibe sent too much output.")));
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
        const id = message["id"];
        const error = isRecord(message["error"])
          ? {
              code: asNumber(message["error"]["code"]),
              message: asString(message["error"]["message"]) ?? "Mistral Vibe returned an error.",
            }
          : null;

        if (id === 1) {
          if (error !== null) return finish(() => reject(new VibeRpcError(error)));
          send(2, "_auth/status", {});
        } else if (id === 2) {
          if (error !== null) {
            // 老版本没有 `_auth/status` 时跳过,继续走 `session/new`
            if (error.code !== -32601) return finish(() => reject(new VibeRpcError(error)));
            send(3, "session/new", { cwd: os.tmpdir(), mcpServers: [] });
          } else {
            authStatus = isRecord(message["result"]) ? message["result"] : null;
            if (authStatus?.["authenticated"] === false) {
              resultsReady = true;
              return finish(() => resolve(snapshot()));
            }
            send(3, "session/new", { cwd: os.tmpdir(), mcpServers: [] });
          }
        } else if (id === 3) {
          if (error !== null) return finish(() => reject(new VibeRpcError(error)));
          const result = isRecord(message["result"]) ? message["result"] : null;
          sessionId = asString(result?.["sessionId"]);
          if (sessionId === null)
            return finish(() => reject(new Error("Mistral Vibe did not open a session.")));
          send(4, "_account/read", { sessionId });
          send(5, "_identity/read", { sessionId });
        } else if (id === 4) {
          if (error !== null) accountError = error;
          else account = isRecord(message["result"]) ? message["result"] : null;
          accountDone = true;
          maybeCleanup();
        } else if (id === 5) {
          // `_identity/read` 只补邮箱和工作区,失败不影响额度本身
          if (error === null) identity = isRecord(message["result"]) ? message["result"] : null;
          identityDone = true;
          maybeCleanup();
        } else if (id === 6) {
          return finish(() => resolve(snapshot()));
        }
      }
    });
    send(1, "initialize", { protocolVersion: 1, clientCapabilities: {} });
  });
}

function workspaceNameOf(identity: Record<string, unknown> | null): string | null {
  if (identity === null) return null;
  const workspace = isRecord(identity["workspace"]) ? identity["workspace"] : null;
  const org = isRecord(identity["organization"]) ? identity["organization"] : null;
  return asString(workspace?.["name"]) ?? asString(org?.["name"]);
}

/** 把 `vibe-acp` 的 `_auth/status` + `_account/read` + `_identity/read` 结果换成额度快照。 */
export function parseVibeQuota(
  agentId: string,
  provider: string,
  data: VibeAcpAccountData,
  checkedAt: number,
): AgentQuotaSnapshot {
  const base = { agentId, provider, checkedAt };
  if (data.authStatus?.["authenticated"] === false) {
    return {
      ...base,
      status: "unauthenticated",
      accountType: "unknown",
      message: "Mistral Vibe is not signed in.",
    };
  }
  if (data.accountError !== null) {
    if (data.accountError.code === -32601) {
      return {
        ...base,
        status: "unsupported",
        accountType: "unknown",
        message: "This Mistral Vibe version cannot report plan usage.",
      };
    }
    if (data.accountError.code === -32000 || isAuthText(data.accountError.message)) {
      return {
        ...base,
        status: "unauthenticated",
        accountType: "unknown",
        message: data.accountError.message,
      };
    }
    return {
      ...base,
      status: "error",
      accountType: "unknown",
      message: data.accountError.message,
    };
  }
  const account = data.account;
  if (account === null) {
    return {
      ...base,
      status: "error",
      accountType: "unknown",
      message: "Unexpected Mistral Vibe usage response.",
    };
  }

  const status = asString(account["status"])?.toLowerCase() ?? "";
  if (status === "missing_key" || status === "unauthorized") {
    return {
      ...base,
      status: "unauthenticated",
      accountType: "unknown",
      message: "Mistral Vibe is not signed in.",
    };
  }

  const email = data.identity === null ? null : asString(data.identity["email"]);
  const workspaceName = workspaceNameOf(data.identity);
  const workspace = workspaceName === null ? null : { name: workspaceName, url: BILLING_URL };
  const plan = isRecord(account["plan"]) ? account["plan"] : null;
  const planKind = asString(plan?.["kind"])?.toLowerCase() ?? "";
  const planType = asString(plan?.["title"]) ?? asString(plan?.["name"]);
  const budget = isRecord(account["budget"]) ? account["budget"] : null;

  const usagePercent =
    budget === null ? null : asNumber(budget["usage_percentage"] ?? budget["usagePercentage"]);
  if (budget !== null && usagePercent !== null) {
    const resetsAt = parseIsoEpochSeconds(budget["reset_at"] ?? budget["resetAt"]);
    const paygEnabled = budget["payg_enabled"] === true || budget["paygEnabled"] === true;
    const primary: QuotaWindow = {
      id: "monthly",
      usedPercent: clampPercent(usagePercent),
      windowDurationMins: null,
      resetsAt,
      ...(!paygEnabled && usagePercent >= 100 ? { limited: true } : {}),
    };
    return {
      ...base,
      status: "ok",
      accountType: "subscription",
      ...(planType === null ? {} : { planType }),
      ...(email === null ? {} : { email }),
      primary,
      secondary: null,
      ...(workspace === null ? {} : { workspace }),
    };
  }

  if (planKind === "api" || planKind === "mistral_code") {
    return {
      ...base,
      status: "ok",
      accountType: "apiKey",
      ...(planType === null ? {} : { planType }),
      ...(email === null ? {} : { email }),
      ...(workspace === null ? {} : { workspace }),
    };
  }

  return {
    ...base,
    status: "unsupported",
    accountType: "unknown",
    ...(planType === null ? {} : { planType }),
    ...(email === null ? {} : { email }),
    ...(workspace === null ? {} : { workspace }),
    message:
      status === "unavailable"
        ? "Vibe plan usage only counts Mistral models."
        : "Mistral Vibe did not report plan usage for this account.",
  };
}

export interface CreateVibeQuotaProbeOptions {
  readonly timeoutMs?: number | undefined;
}

export function createVibeQuotaProbe(options?: CreateVibeQuotaProbeOptions): QuotaProbe {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return {
    id: "vibe",
    matches: isVibeTarget,
    probe: async (target, signal) => {
      const fields = { agentId: target.agentId, provider: target.provider };
      try {
        const command = target.command.length > 0 ? target.command : ["vibe-acp"];
        const data = await queryVibeAcp(
          command,
          { ...process.env, ...target.env, NO_COLOR: "1" },
          timeoutMs,
          signal,
        );
        return parseVibeQuota(target.agentId, target.provider, data, Date.now());
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof VibeRpcError && (error.code === -32000 || isAuthText(message))) {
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

export const vibeQuotaProbe: QuotaProbe = createVibeQuotaProbe();
