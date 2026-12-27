import { launchSpec } from "@zulv/provider-core/server/launch";
import { killChildTree } from "@zulv/provider-core/server/processGroup";
import { spawn } from "node:child_process";
import path from "node:path";
import type { AgentQuotaSnapshot, QuotaCredits, QuotaWindow } from "../../types.ts";
import type { QuotaProbe, QuotaProbeTarget } from "../probe.ts";

const DEFAULT_TIMEOUT_MS = 10_000;

function baseNameLower(filePath: string): string {
  return path.posix.basename(filePath.replace(/\\/g, "/")).toLowerCase();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function isCodexTarget(target: QuotaProbeTarget): boolean {
  if (target.provider === "codex") return true;
  const bin = target.command[0];
  if (bin === undefined || bin === "") return false;
  const name = baseNameLower(bin);
  if (
    name === "codex" ||
    name === "codex.exe" ||
    name === "codex-acp" ||
    name.startsWith("codex-acp.")
  ) {
    return true;
  }
  const second = target.command[1];
  if (
    (name === "node" || name === "node.exe" || name === "bun" || name === "bun.exe") &&
    second !== undefined
  ) {
    return second.replace(/\\/g, "/").toLowerCase().includes("codex-acp");
  }
  return false;
}

/**
 * Resolve a Codex / codex-acp command into the matching `app-server --stdio` invocation.
 */
export function resolveCodexAppServerCommand(
  command: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const first = command[0];
  if (first !== undefined && first !== "") {
    const firstName = baseNameLower(first);
    if (firstName === "codex" || firstName === "codex.exe") {
      return [first, "app-server", "--stdio"];
    }
    if (firstName === "codex-acp" || firstName.startsWith("codex-acp.")) {
      return [first, "cli", "app-server", "--stdio"];
    }
    const second = command[1];
    if (
      (firstName === "node" ||
        firstName === "node.exe" ||
        firstName === "bun" ||
        firstName === "bun.exe") &&
      second !== undefined &&
      second.replace(/\\/g, "/").toLowerCase().includes("codex-acp")
    ) {
      return [first, second, "cli", "app-server", "--stdio"];
    }
  }
  return ["codex", "app-server", "--stdio"];
}

function parseWindow(raw: unknown): QuotaWindow | null {
  if (!isRecord(raw)) return null;
  const usedPercent = asNumber(raw["usedPercent"]);
  if (usedPercent === null) return null;
  return {
    usedPercent,
    windowDurationMins: asNumber(raw["windowDurationMins"]),
    resetsAt: asNumber(raw["resetsAt"]),
  };
}

function parseCredits(raw: unknown): QuotaCredits | null {
  if (!isRecord(raw)) return null;
  const hasCredits = asBoolean(raw["hasCredits"]);
  const unlimited = asBoolean(raw["unlimited"]);
  if (hasCredits === null || unlimited === null) return null;
  return {
    hasCredits,
    unlimited,
    balance: asString(raw["balance"]),
  };
}

function selectRateLimitSnapshot(rateLimitsResult: unknown): Record<string, unknown> | null {
  if (!isRecord(rateLimitsResult)) return null;
  const byLimitId = rateLimitsResult["rateLimitsByLimitId"];
  if (isRecord(byLimitId) && isRecord(byLimitId["codex"])) {
    return byLimitId["codex"];
  }
  const direct = rateLimitsResult["rateLimits"];
  return isRecord(direct) ? direct : null;
}

export function parseCodexQuota(
  agentId: string,
  provider: string,
  accountResult: unknown,
  rateLimitsResult: unknown,
  checkedAt: number,
): AgentQuotaSnapshot {
  const accountRecord = isRecord(accountResult) ? accountResult : null;
  const account =
    accountRecord !== null && isRecord(accountRecord["account"]) ? accountRecord["account"] : null;
  const requiresOpenaiAuth =
    accountRecord !== null ? asBoolean(accountRecord["requiresOpenaiAuth"]) : null;

  if (account === null && requiresOpenaiAuth === true) {
    return {
      agentId,
      provider,
      status: "unauthenticated",
      accountType: "unknown",
      checkedAt,
    };
  }

  const accountTypeTag = account !== null ? asString(account["type"]) : null;
  if (accountTypeTag === "apiKey") {
    return {
      agentId,
      provider,
      status: "ok",
      accountType: "apiKey",
      planType: null,
      email: null,
      primary: null,
      secondary: null,
      credits: null,
      checkedAt,
    };
  }

  const snapshot = selectRateLimitSnapshot(rateLimitsResult);
  if (accountTypeTag === "chatgpt" || snapshot !== null) {
    const planType =
      (account !== null ? asString(account["planType"]) : null) ??
      (snapshot !== null ? asString(snapshot["planType"]) : null);
    const email = account !== null ? asString(account["email"]) : null;
    const primary = snapshot !== null ? parseWindow(snapshot["primary"]) : null;
    const secondary = snapshot !== null ? parseWindow(snapshot["secondary"]) : null;
    const credits = snapshot !== null ? parseCredits(snapshot["credits"]) : null;
    const ordinaryUsageAllowed = isRecord(rateLimitsResult)
      ? asBoolean(rateLimitsResult["ordinaryUsageAllowed"])
      : null;

    return {
      agentId,
      provider,
      status: "ok",
      accountType: "subscription",
      planType,
      email,
      primary,
      secondary,
      credits,
      ordinaryUsageAllowed,
      checkedAt,
    };
  }

  if (account === null) {
    return {
      agentId,
      provider,
      status: "unauthenticated",
      accountType: "unknown",
      checkedAt,
    };
  }

  return {
    agentId,
    provider,
    status: "ok",
    accountType: "unknown",
    planType: asString(account["planType"]),
    email: asString(account["email"]),
    primary: null,
    secondary: null,
    credits: null,
    checkedAt,
  };
}

export interface CreateCodexQuotaProbeOptions {
  readonly timeoutMs?: number | undefined;
  readonly resolveCommand?: ((target: QuotaProbeTarget) => ReadonlyArray<string>) | undefined;
}

interface RpcResponse {
  readonly result?: unknown;
  readonly error?: { readonly code?: unknown; readonly message?: unknown } | undefined;
}

function isAuthErrorMessage(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes("unauth") ||
    lower.includes("not logged in") ||
    lower.includes("login required") ||
    lower.includes("auth")
  );
}

function errorSnapshot(
  target: QuotaProbeTarget,
  status: "error" | "unauthenticated",
  message: string,
): AgentQuotaSnapshot {
  return {
    agentId: target.agentId,
    provider: target.provider,
    status,
    accountType: "unknown",
    checkedAt: Date.now(),
    message,
  };
}

export function createCodexQuotaProbe(options?: CreateCodexQuotaProbeOptions): QuotaProbe {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const resolveCommand =
    options?.resolveCommand ??
    ((target: QuotaProbeTarget) => resolveCodexAppServerCommand(target.command));

  return {
    id: "codex",
    matches: isCodexTarget,
    probe: async (target, signal): Promise<AgentQuotaSnapshot> => {
      if (signal?.aborted) {
        return errorSnapshot(target, "error", "Quota probe aborted.");
      }

      const fullCommand = resolveCommand(target);
      const bin = fullCommand[0];
      if (bin === undefined || bin === "") {
        return errorSnapshot(target, "error", "Missing Codex executable.");
      }
      const args = fullCommand.slice(1);

      let child: ReturnType<typeof spawn> | null = null;
      try {
        const responses = await new Promise<{
          readonly account: RpcResponse | null;
          readonly rateLimits: RpcResponse | null;
          readonly stderr: string;
        }>((resolve, reject) => {
          const env = { ...process.env, ...target.env };
          // Windows 上 npm 装的 codex / codex-acp 是 .cmd 垫片,要经 cmd.exe 起(见 launchSpec)
          const launch = launchSpec(bin, args, { env });
          const proc = spawn(launch.command, [...launch.args], {
            ...(launch.shell === true ? { shell: true } : {}),
            stdio: ["pipe", "pipe", "pipe"],
            env,
            windowsHide: true,
          });
          child = proc;

          let settled = false;
          let stdoutBuffer = "";
          let stderr = "";
          let accountResp: RpcResponse | null = null;
          let rateLimitsResp: RpcResponse | null = null;

          const finish = (fn: () => void) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
            fn();
          };

          const onAbort = () => {
            finish(() => reject(new Error("Quota probe aborted.")));
          };

          const timer = setTimeout(() => {
            finish(() => reject(new Error(`Codex quota probe timed out after ${timeoutMs}ms.`)));
          }, timeoutMs);

          signal?.addEventListener("abort", onAbort, { once: true });

          proc.on("error", (err) => {
            finish(() => reject(err));
          });

          proc.stderr?.on("data", (chunk: Buffer | string) => {
            if (stderr.length < 4096) {
              stderr += typeof chunk === "string" ? chunk : chunk.toString("utf8");
            }
          });

          proc.stdout?.on("data", (chunk: Buffer | string) => {
            stdoutBuffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
            let newlineIdx = stdoutBuffer.indexOf("\n");
            while (newlineIdx !== -1) {
              const line = stdoutBuffer.slice(0, newlineIdx).trim();
              stdoutBuffer = stdoutBuffer.slice(newlineIdx + 1);
              if (line !== "") {
                try {
                  const parsed: unknown = JSON.parse(line);
                  if (isRecord(parsed) && "id" in parsed) {
                    const id = parsed["id"];
                    const rpcResp: RpcResponse = {
                      result: parsed["result"],
                      error: isRecord(parsed["error"]) ? parsed["error"] : undefined,
                    };
                    if (id === 2) accountResp = rpcResp;
                    if (id === 3) rateLimitsResp = rpcResp;
                    if (accountResp !== null && rateLimitsResp !== null) {
                      const finalAccount = accountResp;
                      const finalRateLimits = rateLimitsResp;
                      finish(() =>
                        resolve({
                          account: finalAccount,
                          rateLimits: finalRateLimits,
                          stderr,
                        }),
                      );
                      return;
                    }
                  }
                } catch {
                  // Ignore non-JSON stdout lines if any appear.
                }
              }
              newlineIdx = stdoutBuffer.indexOf("\n");
            }
          });

          proc.on("exit", (code, exitSignal) => {
            finish(() => {
              if (accountResp !== null && rateLimitsResp !== null) {
                resolve({ account: accountResp, rateLimits: rateLimitsResp, stderr });
                return;
              }
              const detail = stderr.trim();
              const reason =
                detail !== ""
                  ? detail
                  : `Codex app-server exited before responding (code=${String(code)}, signal=${String(exitSignal)}).`;
              reject(new Error(reason));
            });
          });

          const messages = [
            {
              jsonrpc: "2.0",
              id: 1,
              method: "initialize",
              params: { clientInfo: { name: "zulv", version: "0.1.0" } },
            },
            { jsonrpc: "2.0", method: "initialized", params: {} },
            { jsonrpc: "2.0", id: 2, method: "account/read", params: {} },
            {
              jsonrpc: "2.0",
              id: 3,
              method: "account/rateLimits/read",
              params: { excludeResetCreditDetails: true },
            },
          ];
          const payload = `${messages.map((m) => JSON.stringify(m)).join("\n")}\n`;
          proc.stdin?.write(payload);
        });

        const accountError = responses.account?.error;
        if (accountError !== undefined) {
          const msg = asString(accountError.message) ?? "Failed to read Codex account.";
          return errorSnapshot(target, isAuthErrorMessage(msg) ? "unauthenticated" : "error", msg);
        }

        const parsedFromAccountOnly = parseCodexQuota(
          target.agentId,
          target.provider,
          responses.account?.result,
          null,
          Date.now(),
        );
        if (
          parsedFromAccountOnly.status === "unauthenticated" ||
          parsedFromAccountOnly.accountType === "apiKey"
        ) {
          return parsedFromAccountOnly;
        }

        const rateLimitsError = responses.rateLimits?.error;
        if (rateLimitsError !== undefined) {
          const msg = asString(rateLimitsError.message) ?? "Failed to read Codex rate limits.";
          return errorSnapshot(target, isAuthErrorMessage(msg) ? "unauthenticated" : "error", msg);
        }

        return parseCodexQuota(
          target.agentId,
          target.provider,
          responses.account?.result,
          responses.rateLimits?.result,
          Date.now(),
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return errorSnapshot(target, "error", message);
      } finally {
        if (child !== null) {
          const proc: ReturnType<typeof spawn> = child;
          try {
            proc.stdin?.end();
          } catch {
            // ignore
          }
          // app-server 不会自己退出:Windows 上经 cmd.exe 起的要连子孙一起结束,否则每查一次留一个
          killChildTree(proc);
        }
      }
    },
  };
}

export const codexQuotaProbe: QuotaProbe = createCodexQuotaProbe();
