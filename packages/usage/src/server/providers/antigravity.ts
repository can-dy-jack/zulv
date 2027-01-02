import { execCommand } from "@zulv/provider-core/server/exec";
import os from "node:os";
import path from "node:path";
import type { AgentQuotaSnapshot, QuotaWindow, QuotaWindowId } from "../../types.ts";
import type { QuotaProbe, QuotaProbeTarget } from "../probe.ts";

// 新版 Antigravity CLI(`antigravity` / `agy` 1.5.x+)提供轻量的 `usage --json` 子命令,
// 不建会话、不耗额度、不碰凭据文件,直接返回各模型组(Gemini、Claude/GPT)的 5 小时与每周剩余比例和重置时间。
// 旧版 `agy-acp-server` / `agy_acp_server.par` 没有这个子命令,按"不支持"处理。
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_OUTPUT_CHARS = 256 * 1024;
const FIVE_HOUR_MINS = 5 * 60;
const DAILY_MINS = 24 * 60;
const WEEKLY_MINS = 7 * 24 * 60;

const KNOWN_BUCKET_IDS: Readonly<Record<string, QuotaWindowId>> = {
  "gemini-5h": "antigravityGeminiRolling",
  "gemini-weekly": "antigravityGeminiWeekly",
  "3p-5h": "antigravityThirdPartyRolling",
  "3p-weekly": "antigravityThirdPartyWeekly",
};

const WINDOW_ORDER: Readonly<Record<QuotaWindowId, number>> = {
  antigravityGeminiRolling: 0,
  antigravityGeminiWeekly: 1,
  antigravityThirdPartyRolling: 2,
  antigravityThirdPartyWeekly: 3,
  goRolling: 10,
  goWeekly: 11,
  goMonthly: 12,
  monthly: 13,
  budget: 14,
  onDemand: 15,
  copilotPremium: 16,
  copilotChat: 17,
  copilotCompletions: 18,
  clineFiveHour: 19,
  clineWeekly: 20,
  clineMonthly: 21,
  kimiFiveHour: 22,
  kimiWeekly: 23,
  kimiMonthTotal: 24,
  kimiMonthCode: 25,
  minimaxFiveHour: 26,
  minimaxWeekly: 27,
  glmFiveHour: 28,
  glmWeekly: 29,
  glmMonthly: 30,
  qoderPlan: 31,
  qoderAddon: 32,
  factoryFiveHour: 33,
  factoryWeekly: 34,
  factoryMonthly: 35,
  factoryCoreFiveHour: 36,
  factoryCoreWeekly: 37,
  factoryCoreMonthly: 38,
  claudeFiveHour: 39,
  claudeWeekly: 40,
  claudeModelWeekly: 41,
  claudeExtraUsage: 42,
  ompPassFiveHour: 43,
  ompPassWeekly: 44,
  ompPassMedia: 45,
};

function baseNameLower(filePath: string): string {
  return path.posix.basename(filePath.replace(/\\/g, "/")).toLowerCase();
}

function isLegacyAcpBinary(bin: string | undefined): boolean {
  if (bin === undefined || bin === "") return false;
  const name = baseNameLower(bin);
  return name === "agy-acp-server" || name === "agy_acp_server.par";
}

function isAntigravityCliBinary(bin: string | undefined): boolean {
  if (bin === undefined || bin === "") return false;
  const name = baseNameLower(bin);
  return (
    name === "antigravity" || name === "antigravity.exe" || name === "agy" || name === "agy.exe"
  );
}

function isAntigravityTarget(target: QuotaProbeTarget): boolean {
  return (
    target.provider === "antigravity" ||
    isAntigravityCliBinary(target.command[0]) ||
    isLegacyAcpBinary(target.command[0])
  );
}

/** Antigravity 的启动命令(`antigravity acp ...` / `agy acp ...` 或绝对路径)换成可执行文件本身。 */
export function resolveAntigravityCli(command: ReadonlyArray<string>): string {
  const first = command[0];
  return isAntigravityCliBinary(first) && first !== undefined ? first : "antigravity";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const asNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const asString = (value: unknown): string | null => (typeof value === "string" ? value : null);

const clampPercent = (value: number): number =>
  Math.round(Math.min(100, Math.max(0, value)) * 10) / 10;

function parseResetSeconds(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw > 1e12 ? Math.floor(raw / 1000) : Math.floor(raw);
  }
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

function parseWindowDurationMins(raw: unknown): number | null {
  if (typeof raw !== "string") return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "5h" || normalized === "rolling") return FIVE_HOUR_MINS;
  if (normalized === "daily" || normalized === "1d" || normalized === "24h") return DAILY_MINS;
  if (normalized === "weekly" || normalized === "7d") return WEEKLY_MINS;
  const match = /^(\d+)\s*([hdm])$/.exec(normalized);
  if (match === null) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  if (match[2] === "h") return amount * 60;
  if (match[2] === "d") return amount * DAILY_MINS;
  return amount;
}

function cleanBucketName(name: string | null): string | null {
  if (name === null) return null;
  const trimmed = name.replace(/\s+remaining$/i, "").trim();
  return trimmed === "" ? null : trimmed;
}

/** 分组说明里的模型清单:`Models within this group: Gemini Neon, Gemini Carbon, …`;认不出是空的。 */
export function groupModelsOf(description: string | null): string[] {
  const match =
    description === null ? null : /models within this group:\s*(.+)$/i.exec(description);
  if (match === null) return [];
  return match[1]!
    .replace(/\.\s*$/, "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
}

function parseBucket(
  raw: unknown,
  groupName: string | null,
  models: ReadonlyArray<string>,
): QuotaWindow | null {
  if (!isRecord(raw)) return null;
  const remaining = asNumber(raw["remaining_fraction"]);
  if (remaining === null) return null;
  const clampedRemaining = Math.min(1, Math.max(0, remaining));
  const usedPercent = clampPercent((1 - clampedRemaining) * 100);
  const bucketId = asString(raw["id"])?.trim().toLowerCase() ?? "";
  const id = KNOWN_BUCKET_IDS[bucketId];
  const duration = parseWindowDurationMins(raw["window"]);
  const resetsAt = parseResetSeconds(raw["reset_time"]);
  const bucketLabel = cleanBucketName(asString(raw["name"]));
  const fallbackLabel =
    id === undefined
      ? [groupName?.trim() || null, bucketLabel].filter(Boolean).join(" · ") || null
      : null;

  return {
    ...(id === undefined ? {} : { id }),
    usedPercent,
    windowDurationMins: duration,
    resetsAt,
    ...(fallbackLabel === null ? {} : { label: fallbackLabel }),
    ...(clampedRemaining <= 0 ? { limited: true } : {}),
    ...(models.length === 0 ? {} : { models }),
  };
}

function isAuthMessage(text: string): boolean {
  return /please sign in|not signed in|not logged in|unauthori[sz]ed|unauthenticated|login required|sign in to view/i.test(
    text,
  );
}

function isApiKeyMessage(text: string): boolean {
  return /api key|gemini_api_key/i.test(text);
}

/** `antigravity usage --json` 的 JSON 响应换成额度快照。 */
export function parseAntigravityQuota(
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

  const command = isRecord(response["command"]) ? response["command"] : null;
  const data = command !== null && isRecord(command["data"]) ? command["data"] : null;
  const groups = data !== null && Array.isArray(data["groups"]) ? data["groups"] : null;
  const statusText = asString(response["status"]);
  const responseText = asString(response["response"]) ?? asString(response["error"]) ?? "";

  if (groups === null) {
    if (isAuthMessage(responseText)) {
      return { ...base, status: "unauthenticated", accountType: "unknown" };
    }
    if (isApiKeyMessage(responseText)) {
      return { ...base, status: "ok", accountType: "apiKey" };
    }
    const message =
      responseText.trim() !== ""
        ? responseText.trim().split("\n")[0]!.slice(0, 300)
        : statusText !== null && statusText.toUpperCase() !== "SUCCESS"
          ? `Antigravity usage returned status ${statusText}.`
          : "Unexpected usage response.";
    return { ...base, status: "error", accountType: "unknown", message };
  }

  const collected: Array<{
    readonly window: QuotaWindow;
    readonly order: number;
    readonly index: number;
  }> = [];
  let index = 0;
  for (const group of groups) {
    if (!isRecord(group)) continue;
    const groupName = asString(group["name"]);
    const models = groupModelsOf(asString(group["description"]));
    const buckets = Array.isArray(group["buckets"]) ? group["buckets"] : [];
    // 同一分组内把短窗口(5h)排在长窗口(weekly)前面,和其他 Provider 的展示顺序一致
    const groupWindows: QuotaWindow[] = [];
    for (const bucket of buckets) {
      const parsed = parseBucket(bucket, groupName, models);
      if (parsed !== null) groupWindows.push(parsed);
    }
    groupWindows.sort(
      (a, b) => (a.windowDurationMins ?? Infinity) - (b.windowDurationMins ?? Infinity),
    );
    for (const window of groupWindows) {
      collected.push({
        window,
        order: window.id !== undefined ? (WINDOW_ORDER[window.id] ?? 100) : 100,
        index,
      });
      index += 1;
    }
  }

  collected.sort((a, b) => a.order - b.order || a.index - b.index);
  const windows = collected.map((entry) => entry.window);

  if (windows.length === 0) {
    const description = asString(data?.["description"]) ?? responseText;
    if (isApiKeyMessage(description)) {
      return { ...base, status: "ok", accountType: "apiKey" };
    }
    return {
      ...base,
      status: "ok",
      accountType: "unknown",
      primary: null,
      secondary: null,
    };
  }

  const [primary = null, secondary = null, ...extra] = windows;
  return {
    ...base,
    status: "ok",
    accountType: "subscription",
    primary,
    secondary,
    ...(extra.length === 0 ? {} : { extra }),
  };
}

interface RunResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number | null;
}

function run(
  bin: string,
  args: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    // Windows 上 npm 装的命令是 .cmd 垫片:execCommand 经 cmd.exe 起,超时时连子孙一起结束
    const child = execCommand(
      bin,
      args,
      {
        cwd: os.tmpdir(),
        env,
        timeout: timeoutMs,
        maxBuffer: MAX_OUTPUT_CHARS,
        ...(signal === undefined ? {} : { signal }),
      },
      (error, stdout, stderr) => {
        if (error === null) return resolve({ stdout, stderr, code: 0 });
        const failure = error as NodeJS.ErrnoException & { killed?: boolean };
        if (failure.code === "ENOENT" || failure.killed === true || signal?.aborted === true)
          return reject(
            failure.killed === true
              ? new Error(`Antigravity usage probe timed out after ${timeoutMs}ms.`)
              : error,
          );
        resolve({ stdout, stderr, code: typeof failure.code === "number" ? failure.code : 1 });
      },
    );
    child.stdin?.end();
  });
}

function parseJsonOutput(stdout: string): unknown {
  const trimmed = stdout.trim();
  if (trimmed === "") return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    // 偶发前导日志时取最后一行 JSON 对象
    const lines = trimmed.split("\n");
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i]?.trim() ?? "";
      if (!line.startsWith("{")) continue;
      try {
        return JSON.parse(line);
      } catch {
        continue;
      }
    }
    return undefined;
  }
}

function firstLine(text: string): string {
  const line = text
    .split("\n")
    .map((item) => item.trim())
    .find((item) => item !== "");
  return line === undefined ? "" : line.slice(0, 300);
}

export interface CreateAntigravityQuotaProbeOptions {
  readonly timeoutMs?: number | undefined;
  readonly resolveCommand?: ((target: QuotaProbeTarget) => string) | undefined;
}

export function createAntigravityQuotaProbe(
  options?: CreateAntigravityQuotaProbeOptions,
): QuotaProbe {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const resolveCommand =
    options?.resolveCommand ??
    ((target: QuotaProbeTarget) => resolveAntigravityCli(target.command));

  return {
    id: "antigravity",
    matches: isAntigravityTarget,
    probe: async (target, signal) => {
      const fields = { agentId: target.agentId, provider: target.provider };
      if (isLegacyAcpBinary(target.command[0])) {
        return {
          ...fields,
          status: "unsupported",
          accountType: "unknown",
          checkedAt: Date.now(),
          message:
            "This legacy agy-acp-server version does not support usage queries; upgrade Antigravity to the CLI build.",
        };
      }
      try {
        const result = await run(
          resolveCommand(target),
          ["usage", "--json"],
          { ...process.env, ...target.env, NO_COLOR: "1" },
          timeoutMs,
          signal,
        );
        const parsed = parseJsonOutput(result.stdout);
        if (parsed !== undefined) {
          return parseAntigravityQuota(target.agentId, target.provider, parsed, Date.now());
        }
        const combined = `${result.stderr}\n${result.stdout}`;
        const detail = firstLine(combined);
        if (isAuthMessage(combined)) {
          return {
            ...fields,
            status: "unauthenticated",
            accountType: "unknown",
            checkedAt: Date.now(),
          };
        }
        if (isApiKeyMessage(combined)) {
          return {
            ...fields,
            status: "ok",
            accountType: "apiKey",
            checkedAt: Date.now(),
          };
        }
        if (
          /unknown (?:command|subcommand|flag)|unrecognized|not a (?:known|valid)/i.test(combined)
        ) {
          return {
            ...fields,
            status: "unsupported",
            accountType: "unknown",
            checkedAt: Date.now(),
            message: "This Antigravity version does not support `usage --json`.",
          };
        }
        return {
          ...fields,
          status: "error",
          accountType: "unknown",
          checkedAt: Date.now(),
          message: detail === "" ? `antigravity exited with code ${String(result.code)}.` : detail,
        };
      } catch (error) {
        return {
          ...fields,
          status: "error",
          accountType: "unknown",
          checkedAt: Date.now(),
          message: error instanceof Error ? error.message : String(error),
        };
      }
    },
  };
}

export const antigravityQuotaProbe: QuotaProbe = createAntigravityQuotaProbe();
