import { launchSpec } from "@zulv/provider-core/server/launch";
import { killChildTree } from "@zulv/provider-core/server/processGroup";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import type { AgentQuotaSnapshot, QuotaCredits } from "../../types.ts";
import type { QuotaProbe, QuotaProbeTarget } from "../probe.ts";

// Junie(JetBrains)没有独立的用量命令:无头发 `junie "/usage"` 会把它当普通任务发给模型、白白消耗
// credits。ACP 会话里 `/usage` 是本地命令(命令列表里的 `stats`):开一个临时会话发过去,回合立刻
// 结束(token 全 0),回复的 Markdown 带套餐、剩余 credits 和充值链接;用完发 `session/delete`,
// 不在 `~/.junie/sessions` 里留记录。
const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_OUTPUT_CHARS = 256 * 1024;
/** `session/prompt` 回来之后等 `session/delete` 回执的宽限;等不到就当删掉了。 */
const DELETE_GRACE_MS = 2_000;

function baseNameLower(filePath: string | undefined): string {
  return path.posix.basename((filePath ?? "").replace(/\\/g, "/")).toLowerCase();
}

function isJunieBinary(bin: string | undefined): boolean {
  const name = baseNameLower(bin);
  return name === "junie" || name === "junie.exe";
}

function isJunieTarget(target: QuotaProbeTarget): boolean {
  return target.provider === "junie" || isJunieBinary(target.command[0]);
}

/** 启动参数换成探测要用的:保留其余参数,强制 ACP 模式(不带它本地 `junie` 会起 TUI)并跳过更新检查。 */
export function resolveJunieArgs(command: ReadonlyArray<string>): string[] {
  const args: string[] = [];
  for (const arg of command.slice(1)) {
    if (arg.startsWith("--acp") || arg === "--skip-update-check") continue;
    args.push(arg);
  }
  args.push("--acp=true", "--skip-update-check");
  return args;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const asString = (value: unknown): string | null => (typeof value === "string" ? value : null);

/** 从报告里找一行 `Key: value`;key 前面只允许列表符、空白和加粗,免得匹配到标题(如 "**License & quota**")。 */
function fieldLine(text: string, key: string): string | null {
  const wanted = `${key.toLowerCase()}:`;
  for (const line of text.split("\n")) {
    const index = line.toLowerCase().indexOf(wanted);
    if (index < 0) continue;
    if (line.slice(0, index).replace(/[-*\s_]/g, "") !== "") continue;
    return line
      .slice(index + wanted.length)
      .replace(/[*_]/g, "")
      .trim();
  }
  return null;
}

const isAuthText = (text: string): boolean =>
  /not (?:logged|signed) in|log ?in required|sign ?in|unauthori[sz]ed|authentication required|expired/i.test(
    text,
  );

export interface JunieUsageReport {
  /** `/usage` 回复的完整 Markdown。 */
  readonly text: string;
  /** `_auth/status_update` 里报的账号邮箱;没报是 null。 */
  readonly email: string | null;
}

/** `/usage` 的回复换成额度快照:它是 credits 余额(没有窗口、没有重置时间),放 `credits`;套餐放 `planType`。 */
export function parseJunieQuota(
  agentId: string,
  provider: string,
  report: JunieUsageReport,
  checkedAt: number,
): AgentQuotaSnapshot {
  const base = { agentId, provider, checkedAt };
  const planType = fieldLine(report.text, "License");
  const balance = fieldLine(report.text, "Balance left");
  if (balance === null || balance === "") {
    if (isAuthText(report.text)) {
      return {
        ...base,
        status: "unauthenticated",
        accountType: "unknown",
        message: "Junie is not signed in to JetBrains.",
      };
    }
    return {
      ...base,
      status: "unsupported",
      accountType: "unknown",
      ...(planType === null ? {} : { planType }),
      message: "Junie did not report a credit balance for this account.",
    };
  }
  const unlimited = /unlimited/i.test(balance);
  const credits: QuotaCredits = {
    hasCredits: true,
    unlimited,
    balance: unlimited ? null : balance,
  };
  return {
    ...base,
    status: "ok",
    accountType: "subscription",
    ...(planType === null || planType === "" ? {} : { planType }),
    ...(report.email === null ? {} : { email: report.email }),
    primary: null,
    secondary: null,
    credits,
  };
}

interface RpcFailure {
  readonly code: number | null;
  readonly message: string;
}

class JunieRpcError extends Error {
  readonly code: number | null;
  constructor(failure: RpcFailure) {
    super(failure.message);
    this.code = failure.code;
  }
}

function asRecordArray(value: unknown): ReadonlyArray<Record<string, unknown>> | null {
  if (!Array.isArray(value)) return null;
  const out: Array<Record<string, unknown>> = [];
  for (const item of value) if (isRecord(item)) out.push(item);
  return out;
}

/** 起 `junie --acp=true`,握手、开会话、发 `/usage`,拼出回复再删会话。 */
function askJunie(
  bin: string,
  args: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<JunieUsageReport> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) return reject(new Error("Quota probe aborted."));
    // Windows 上 npm 装的 junie 是 .cmd 垫片,要经 cmd.exe 起(见 launchSpec)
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
    let text = "";
    let email: string | null = null;
    let sessionId: string | null = null;
    let promptDone = false;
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
      () => finish(() => reject(new Error(`Junie quota probe timed out after ${timeoutMs}ms.`))),
      timeoutMs,
    );
    signal?.addEventListener("abort", onAbort, { once: true });
    const send = (id: number, method: string, params: unknown) =>
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    const collectChunk = (content: unknown) => {
      const blocks = asRecordArray(content);
      if (blocks !== null) {
        for (const block of blocks) collectChunk(block);
        return;
      }
      if (isRecord(content) && content["type"] === "text") text += asString(content["text"]) ?? "";
    };

    child.on("error", (error) => finish(() => reject(error)));
    child.on("close", () =>
      finish(() =>
        promptDone ? resolve({ text, email }) : reject(new Error("Junie exited before answering.")),
      ),
    );
    child.stdin.on("error", () => {});
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      if (buffer.length > MAX_OUTPUT_CHARS)
        return finish(() => reject(new Error("Junie sent too much output.")));
      for (let index = buffer.indexOf("\n"); index >= 0; index = buffer.indexOf("\n")) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        let message: unknown;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (!isRecord(message)) continue;
        const method = asString(message["method"]);
        if (method !== null) {
          // 通知:回复的正文和登录状态都在这里
          const params = isRecord(message["params"]) ? message["params"] : null;
          if (method === "session/update") {
            const update = params === null ? null : params["update"];
            if (isRecord(update) && update["sessionUpdate"] === "agent_message_chunk")
              collectChunk(update["content"]);
          } else if (method === "_auth/status_update") {
            const auth = params === null ? null : params["authStatus"];
            const account = isRecord(auth) && isRecord(auth["account"]) ? auth["account"] : null;
            if (isRecord(auth) && auth["kind"] === "account") {
              const found = asString(account?.["email"]);
              if (found !== null) email = found;
            }
          }
          continue;
        }
        if (typeof message["id"] !== "number") continue;
        if (isRecord(message["error"])) {
          const error = message["error"];
          return finish(() =>
            reject(
              new JunieRpcError({
                code: typeof error["code"] === "number" ? error["code"] : null,
                message: asString(error["message"]) ?? "Junie returned an error.",
              }),
            ),
          );
        }
        const id = message["id"];
        if (id === 1) send(2, "session/new", { cwd: os.tmpdir(), mcpServers: [] });
        else if (id === 2) {
          const result = isRecord(message["result"]) ? message["result"] : null;
          sessionId = asString(result?.["sessionId"]) ?? null;
          if (sessionId === null)
            return finish(() => reject(new Error("Junie did not open a session.")));
          send(3, "session/prompt", {
            sessionId,
            prompt: [{ type: "text", text: "/usage" }],
          });
        } else if (id === 3) {
          promptDone = true;
          if (sessionId !== null) send(4, "session/delete", { sessionId });
          graceTimer = setTimeout(() => finish(() => resolve({ text, email })), DELETE_GRACE_MS);
        } else if (id === 4) {
          return finish(() => resolve({ text, email }));
        }
      }
    });
    send(1, "initialize", { protocolVersion: 1, clientCapabilities: {} });
  });
}

export interface CreateJunieQuotaProbeOptions {
  readonly timeoutMs?: number | undefined;
}

export function createJunieQuotaProbe(options?: CreateJunieQuotaProbeOptions): QuotaProbe {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return {
    id: "junie",
    matches: isJunieTarget,
    probe: async (target, signal) => {
      const fields = { agentId: target.agentId, provider: target.provider };
      try {
        const report = await askJunie(
          target.command[0] ?? "junie",
          resolveJunieArgs(target.command),
          { ...process.env, ...target.env, NO_COLOR: "1" },
          timeoutMs,
          signal,
        );
        return parseJunieQuota(target.agentId, target.provider, report, Date.now());
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // Junie 建不了会话多半是没登录(-32000)
        if (error instanceof JunieRpcError && (error.code === -32000 || isAuthText(message))) {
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

export const junieQuotaProbe: QuotaProbe = createJunieQuotaProbe();
