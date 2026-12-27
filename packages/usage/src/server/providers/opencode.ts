import { execCommand } from "@zulv/provider-core/server/exec";
import os from "node:os";
import path from "node:path";
import type { AgentQuotaSnapshot, QuotaBudgetInfo, QuotaWindow } from "../../types.ts";
import type { QuotaProbe, QuotaProbeTarget } from "../probe.ts";

// opencode 2.x 的后台服务有一个实验性接口 `GET /api/experimental/usage/limits`,用 opencode 自己存的登录
// 凭据回答:Go 订阅的 5 小时 / 每周 / 每月三个窗口,和 Console 工作区的月度美元预算。`opencode api <operationId>`
// 替我们连后台服务(必要时拉起),所以这里不碰任何密钥。opencode 1.x 没有这个子命令,按"不支持"处理。
const OPERATION = "experimental.usage.limits";
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_OUTPUT_CHARS = 256 * 1024;
const ROLLING_MINS = 5 * 60;
const WEEKLY_MINS = 7 * 24 * 60;

function baseNameLower(filePath: string): string {
  return path.posix.basename(filePath.replace(/\\/g, "/")).toLowerCase();
}

function isOpencodeBinary(bin: string | undefined): boolean {
  if (bin === undefined || bin === "") return false;
  const name = baseNameLower(bin);
  return name === "opencode" || name === "opencode.exe";
}

function isOpencodeTarget(target: QuotaProbeTarget): boolean {
  return target.provider === "opencode" || isOpencodeBinary(target.command[0]);
}

/** opencode 的启动命令(`opencode acp` 或绝对路径)换成可执行文件本身。 */
export function resolveOpencodeCli(command: ReadonlyArray<string>): string {
  const first = command[0];
  return isOpencodeBinary(first) && first !== undefined ? first : "opencode";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const asNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const asString = (value: unknown): string | null => (typeof value === "string" ? value : null);
const asBoolean = (value: unknown): boolean | null => (typeof value === "boolean" ? value : null);
const clampPercent = (value: number): number =>
  Math.round(Math.min(100, Math.max(0, value)) * 10) / 10;
/** opencode 给的是毫秒,界面按 Unix 秒。 */
const toSeconds = (ms: number | null): number | null =>
  ms === null ? null : Math.floor(ms / 1000);

function parseMeter(
  raw: unknown,
  id: NonNullable<QuotaWindow["id"]>,
  windowDurationMins: number | null,
): QuotaWindow | null {
  if (!isRecord(raw)) return null;
  const percent = asNumber(raw["percent"]);
  if (percent === null) return null;
  const limited = asBoolean(raw["limited"]);
  return {
    id,
    usedPercent: clampPercent(limited === true ? Math.max(percent, 100) : percent),
    windowDurationMins,
    resetsAt: toSeconds(asNumber(raw["resetsAt"])),
    ...(limited === null ? {} : { limited }),
  };
}

function parseBudget(raw: unknown): QuotaWindow | null {
  if (!isRecord(raw)) return null;
  const limit = asNumber(raw["limit"]);
  const spent = asNumber(raw["spent"]);
  if (limit === null || spent === null) return null;
  const scope = raw["scope"] === "each" ? "each" : "combined";
  const per = raw["per"] === "model" ? "model" : "set";
  const models = (Array.isArray(raw["models"]) ? raw["models"] : []).flatMap(
    (model): QuotaBudgetInfo["models"][number][] => {
      if (!isRecord(model)) return [];
      const name = asString(model["name"]) ?? asString(model["modelID"]);
      return name === null ? [] : [{ name, spent: asNumber(model["spent"]) }];
    },
  );
  const vendors = (Array.isArray(raw["vendors"]) ? raw["vendors"] : []).filter(
    (vendor): vendor is string => typeof vendor === "string",
  );
  const budget: QuotaBudgetInfo = {
    scope,
    per,
    coverage: raw["coverage"] === "models" ? "models" : "all",
    shared: asBoolean(raw["shared"]) === true,
    picked: asBoolean(raw["picked"]) === true,
    vendors,
    inputPriceAtLeast: asNumber(raw["inputPriceAtLeast"]),
    models,
  };
  return {
    id: "budget",
    // 上限是 0 就是"一分都不让花":按用满算
    usedPercent: clampPercent(limit > 0 ? (spent / limit) * 100 : 100),
    windowDurationMins: null,
    resetsAt: toSeconds(asNumber(raw["resetsAt"])),
    used: spent,
    limit,
    unit: "usd",
    ...(limit > 0 && spent >= limit ? { limited: true } : {}),
    budget,
  };
}

/** `opencode api experimental.usage.limits` 的响应(`{ location, data }`)换成额度快照。 */
export function parseOpencodeQuota(
  agentId: string,
  provider: string,
  response: unknown,
  checkedAt: number,
): AgentQuotaSnapshot {
  const base = { agentId, provider, checkedAt };
  // 出错时接口回 `{ _tag: "ServiceUnavailableError", message }` 这样的 JSON(例如连不上 Go 的用量服务)
  if (isRecord(response) && typeof response["_tag"] === "string") {
    if (/unauthori[sz]ed/i.test(response["_tag"]))
      return { ...base, status: "unauthenticated", accountType: "unknown" };
    const message = asString(response["message"]);
    return {
      ...base,
      status: "error",
      accountType: "unknown",
      message: message === null || message === "" ? response["_tag"] : message.slice(0, 300),
    };
  }
  const data = isRecord(response) ? response["data"] : undefined;
  // 接口说明:没登录 Console 工作区时 data 是 null
  if (data === null) return { ...base, status: "unauthenticated", accountType: "unknown" };
  if (!isRecord(data)) {
    return {
      ...base,
      status: "error",
      accountType: "unknown",
      message: "Unexpected usage response.",
    };
  }

  const go = isRecord(data["go"]) ? data["go"] : null;
  const rolling = go === null ? null : parseMeter(go["rolling"], "goRolling", ROLLING_MINS);
  const weekly = go === null ? null : parseMeter(go["weekly"], "goWeekly", WEEKLY_MINS);
  // 月度窗口跟着账单周期走,没有固定时长
  const monthly = go === null ? null : parseMeter(go["monthly"], "goMonthly", null);
  const budgets = (Array.isArray(data["budgets"]) ? data["budgets"] : []).flatMap((entry) => {
    const budget = parseBudget(entry);
    return budget === null ? [] : [budget];
  });

  const workspace = isRecord(data["workspace"]) ? data["workspace"] : null;
  const usageUrl = workspace === null ? null : asString(workspace["usageURL"]);

  return {
    ...base,
    status: "ok",
    accountType: go === null ? "unknown" : "subscription",
    ...(go === null ? {} : { planType: "Go" }),
    primary: rolling,
    secondary: weekly,
    extra: [...(monthly === null ? [] : [monthly]), ...budgets],
    ...(usageUrl === null
      ? {}
      : {
          workspace: {
            name: workspace === null ? null : asString(workspace["name"]),
            url: usageUrl,
          },
        }),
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
              ? new Error(`opencode usage probe timed out after ${timeoutMs}ms.`)
              : error,
          );
        resolve({ stdout, stderr, code: typeof failure.code === "number" ? failure.code : 1 });
      },
    );
    child.stdin?.end();
  });
}

function firstLine(text: string): string {
  const line = text
    .split("\n")
    .map((item) => item.trim())
    .find((item) => item !== "");
  return line === undefined ? "" : line.slice(0, 300);
}

export interface CreateOpencodeQuotaProbeOptions {
  readonly timeoutMs?: number | undefined;
  readonly resolveCommand?: ((target: QuotaProbeTarget) => string) | undefined;
}

export function createOpencodeQuotaProbe(options?: CreateOpencodeQuotaProbeOptions): QuotaProbe {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const resolveCommand =
    options?.resolveCommand ?? ((target: QuotaProbeTarget) => resolveOpencodeCli(target.command));
  return {
    id: "opencode",
    matches: isOpencodeTarget,
    probe: async (target, signal) => {
      const fields = { agentId: target.agentId, provider: target.provider };
      try {
        const result = await run(
          resolveCommand(target),
          ["api", OPERATION],
          { ...process.env, ...target.env, NO_COLOR: "1" },
          timeoutMs,
          signal,
        );
        let parsed: unknown;
        try {
          parsed = JSON.parse(result.stdout);
        } catch {
          parsed = undefined;
        }
        if (parsed !== undefined)
          return parseOpencodeQuota(target.agentId, target.provider, parsed, Date.now());
        const detail = firstLine(`${result.stderr}\n${result.stdout}`);
        // 1.x 没有 `api` 子命令,2.x 之前的 2.x 也可能没有这个操作
        if (
          /operation not found|unknown (?:command|subcommand)|unrecognized|not a (?:known|valid)/i.test(
            `${result.stderr}\n${result.stdout}`,
          )
        )
          return {
            ...fields,
            status: "unsupported",
            accountType: "unknown",
            checkedAt: Date.now(),
            message: "This opencode version cannot report usage; opencode 2.x is required.",
          };
        return {
          ...fields,
          status: "error",
          accountType: "unknown",
          checkedAt: Date.now(),
          message: detail === "" ? `opencode exited with code ${String(result.code)}.` : detail,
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

export const opencodeQuotaProbe: QuotaProbe = createOpencodeQuotaProbe();
