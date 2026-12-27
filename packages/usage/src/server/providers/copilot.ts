import { launchSpec } from "@zulv/provider-core/server/launch";
import { killChildTree } from "@zulv/provider-core/server/processGroup";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import type { AgentQuotaSnapshot, QuotaWindow } from "../../types.ts";
import type { QuotaProbe, QuotaProbeTarget } from "../probe.ts";

// GitHub Copilot 没有可编程的额度接口:CLI 里没有 usage 子命令(余额只在交互模式的 `/usage` 里显示),
// ACP 侧也没有额度方法,账号级那几个数字是它自己现问 GitHub 拿的。这里走同一个只读接口
// `GET /copilot_internal/user`:借 gh 的登录态(GH_TOKEN / GITHUB_TOKEN 也认),不读密钥文件、
// 不开会话,秒级返回每月额度池。注意 `quota_reset_at` 常是 0,重置时间要读 `quota_reset_date`。
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_OUTPUT_CHARS = 256 * 1024;
const USAGE_URL = "https://github.com/settings/copilot";

/**
 * 三个额度池的顺序:旧计费的 premium requests 在前,新计费的 AI credits(`chat`)次之,
 * IDE 的补全额度最后。前两个里有值的进主要窗口,剩下的进 `extra`。
 */
const QUOTA_POOLS = [
  { key: "premium_interactions", id: "copilotPremium" },
  { key: "chat", id: "copilotChat" },
  { key: "completions", id: "copilotCompletions" },
] as const;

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
  if (typeof value === "string" && value.trim() !== "") value = Number(value);
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

const clampPercent = (value: number): number =>
  Math.round(Math.min(100, Math.max(0, value)) * 10) / 10;

/** 参数里带 `@github/copilot` 的就算(Registry 是 npx 分发,可能由 npx / node / bun 启动)。 */
function launchesCopilotPackage(arg: string): boolean {
  const normalized = arg.replace(/\\/g, "/").toLowerCase();
  const index = normalized.indexOf("@github/copilot");
  if (index === -1) return false;
  // 后面只能是版本号(@1.0.122)或子路径,`@github/copilot-chat` 是另一个包
  const tail = normalized.slice(index + "@github/copilot".length);
  return tail === "" || tail.startsWith("@") || tail.startsWith("/");
}

export function isCopilotTarget(target: QuotaProbeTarget): boolean {
  if (target.provider === "github-copilot-cli" || target.provider === "copilot") return true;
  const [first, ...rest] = target.command;
  if (first === undefined || first === "") return false;
  const name = baseNameLower(first);
  // zulv 装的那份是 `<tools>/registry-github-copilot-cli/<版本>/node_modules/.bin/copilot`
  if (name === "copilot" || name === "copilot.exe" || name === "copilot.js") return true;
  if (
    name === "npx" ||
    name === "npx.cmd" ||
    name === "node" ||
    name === "node.exe" ||
    name === "bun" ||
    name === "bun.exe"
  ) {
    return rest.some(launchesCopilotPackage);
  }
  return false;
}

/** `quota_reset_date_utc`(或 `quota_reset_date`)换成 Unix 秒;晚于这个时间是每月重置的时间点。 */
function resetEpochOf(response: Record<string, unknown>): number | null {
  const text = asString(response["quota_reset_date_utc"]) ?? asString(response["quota_reset_date"]);
  if (text === null) return null;
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
}

/** 套餐名:免费额度池的 sku 比 `copilot_plan`(individual / business / enterprise)更好认。 */
function planTypeOf(response: Record<string, unknown>): string | null {
  const sku = asString(response["access_type_sku"])?.trim().toLowerCase() ?? "";
  if (sku.includes("free")) return "free";
  return asString(response["copilot_plan"]) ?? asString(response["access_type_sku"]);
}

/** 一个额度池换成窗口;没有可用数字(无上限、或这一档没开)时是 null,不占位置。 */
function parsePool(
  id: QuotaWindow["id"],
  raw: Record<string, unknown>,
  resetsAt: number | null,
): QuotaWindow | null {
  if (raw["unlimited"] === true) return null;
  const entitlement = asNumber(raw["entitlement"]);
  const remaining = asNumber(raw["remaining"]);
  if (raw["has_quota"] === false && (entitlement ?? 0) <= 0) return null;

  const used =
    asNumber(raw["credits_used"]) ??
    (entitlement === null || remaining === null ? null : entitlement - remaining);
  const limit = entitlement !== null && entitlement > 0 ? entitlement : null;
  const remainingPercent = asNumber(raw["percent_remaining"]);
  const usedPercent =
    limit !== null && used !== null
      ? clampPercent((used / limit) * 100)
      : remainingPercent !== null
        ? clampPercent(100 - remainingPercent)
        : 0;

  return {
    ...(id === undefined ? {} : { id }),
    usedPercent,
    windowDurationMins: null,
    resetsAt,
    ...(used === null ? {} : { used }),
    ...(limit === null ? {} : { limit }),
    ...(remaining !== null && remaining <= 0 ? { limited: true } : {}),
  };
}

/** `copilot_internal/user` 的响应换成额度快照(`quota_snapshots` 里是 chat / completions / premium_interactions)。 */
export function parseCopilotQuota(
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
      message: "Unexpected Copilot usage response.",
    };
  }

  const planType = planTypeOf(response);
  const snapshots = isRecord(response["quota_snapshots"]) ? response["quota_snapshots"] : null;
  const resetsAt = resetEpochOf(response);
  const windows: QuotaWindow[] = [];
  if (snapshots !== null) {
    for (const pool of QUOTA_POOLS) {
      const raw = snapshots[pool.key];
      if (!isRecord(raw)) continue;
      const window = parsePool(pool.id, raw, resetsAt);
      if (window !== null) windows.push(window);
    }
  }

  if (windows.length === 0) {
    return {
      ...base,
      status: "unsupported",
      accountType: "unknown",
      ...(planType === null ? {} : { planType }),
      message: "GitHub did not report plan usage for this account.",
    };
  }

  const [primary = null, secondary = null, ...extra] = windows;
  const login = asString(response["login"]);
  return {
    ...base,
    status: "ok",
    accountType: "subscription",
    ...(planType === null ? {} : { planType }),
    primary,
    secondary,
    ...(extra.length === 0 ? {} : { extra }),
    workspace: { name: login, url: USAGE_URL },
  };
}

interface GhResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function errorSnapshot(
  target: QuotaProbeTarget,
  status: "error" | "unauthenticated" | "unsupported",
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

/** gh 的各种失败换成状态:没登录、没有 Copilot、其余原样带原因。 */
function failureOf(target: QuotaProbeTarget, result: GhResult): AgentQuotaSnapshot {
  const text = `${result.stderr}\n${result.stdout}`.trim();
  const lower = text.toLowerCase();
  if (
    lower.includes("gh auth login") ||
    lower.includes("gh_token") ||
    lower.includes("bad credentials") ||
    lower.includes("requires authentication") ||
    lower.includes("http 401") ||
    lower.includes("not logged in")
  ) {
    return errorSnapshot(
      target,
      "unauthenticated",
      "GitHub CLI is not signed in. Run `gh auth login` on the server.",
    );
  }
  if (lower.includes("http 404") || lower.includes("not found")) {
    return errorSnapshot(
      target,
      "unsupported",
      "This GitHub account has no Copilot plan to report usage for.",
    );
  }
  const detail = text === "" ? `gh exited with code ${String(result.code)}.` : text;
  return errorSnapshot(target, "error", detail.slice(0, 512));
}

function firstLine(text: string): string {
  const line = text.split("\n").find((item) => item.trim() !== "");
  return line === undefined ? "" : line.trim();
}

export interface CreateCopilotQuotaProbeOptions {
  readonly timeoutMs?: number | undefined;
  /** 换成别的命令(测试用);默认 `gh api /copilot_internal/user`。 */
  readonly command?: ReadonlyArray<string> | undefined;
}

/** 起一次 `gh api`(cwd 放在系统临时目录,不碰用户的项目),拿到结果就结束进程。 */
function runGh(
  command: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<GhResult> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) return reject(new Error("Quota probe aborted."));
    const [bin, ...args] = command;
    if (bin === undefined || bin === "") return reject(new Error("Missing GitHub CLI executable."));
    const launch = launchSpec(bin, args, { env });
    const child = spawn(launch.command, [...launch.args], {
      ...(launch.shell === true ? { shell: true } : {}),
      cwd: os.tmpdir(),
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let settled = false;
    let stdout = "";
    let stderr = "";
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
      () => finish(() => reject(new Error(`Copilot quota probe timed out after ${timeoutMs}ms.`))),
      timeoutMs,
    );
    signal?.addEventListener("abort", onAbort, { once: true });

    child.on("error", (error: NodeJS.ErrnoException) => {
      const message =
        error.code === "ENOENT"
          ? "GitHub CLI (gh) was not found. Install gh and run `gh auth login` on the server."
          : error.message;
      finish(() => reject(new Error(message)));
    });
    child.stdout?.on("data", (chunk: Buffer | string) => {
      if (stdout.length < MAX_OUTPUT_CHARS) {
        stdout += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      }
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      if (stderr.length < MAX_OUTPUT_CHARS) {
        stderr += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      }
    });
    child.on("exit", (code) => {
      finish(() => resolve({ code, stdout, stderr }));
    });
  });
}

export function createCopilotQuotaProbe(options?: CreateCopilotQuotaProbeOptions): QuotaProbe {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const command = options?.command ?? ["gh", "api", "/copilot_internal/user"];

  return {
    id: "copilot",
    matches: isCopilotTarget,
    probe: async (target, signal): Promise<AgentQuotaSnapshot> => {
      if (signal?.aborted === true) {
        return errorSnapshot(target, "error", "Quota probe aborted.");
      }
      // gh 认 GH_TOKEN / GITHUB_TOKEN,实例自己的环境变量叠在上面(私有部署的自定义地址也走 GH_HOST)
      const env = {
        ...process.env,
        ...target.env,
        GH_PROMPT_DISABLED: "1",
        GH_NO_UPDATE_NOTIFIER: "1",
      };
      let result: GhResult;
      try {
        result = await runGh(command, env, timeoutMs, signal);
      } catch (error) {
        return errorSnapshot(
          target,
          "error",
          error instanceof Error ? error.message : String(error),
        );
      }
      if (result.code !== 0) return failureOf(target, result);
      let parsed: unknown;
      try {
        parsed = JSON.parse(result.stdout);
      } catch {
        const detail = firstLine(result.stdout) === "" ? result.stderr : result.stdout;
        return errorSnapshot(
          target,
          "error",
          `Unexpected Copilot usage response: ${firstLine(detail)}`.trim(),
        );
      }
      return parseCopilotQuota(target.agentId, target.provider, parsed, Date.now());
    },
  };
}

export const copilotQuotaProbe: QuotaProbe = createCopilotQuotaProbe();
