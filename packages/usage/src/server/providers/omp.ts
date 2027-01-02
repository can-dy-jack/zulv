import { execCommand } from "@zulv/provider-core/server/exec";
import os from "node:os";
import path from "node:path";
import type { AgentQuotaSnapshot, QuotaWindow } from "../../types.ts";
import type { QuotaProbe, QuotaProbeTarget } from "../probe.ts";

// omp pass(provider id `stencil`)的额度:`omp usage --json` 用 omp 自己存的登录去问 Stencil Cloud 的
// `/v1/usage`,不调模型,我们不碰凭据。`--no-extensions` 不跑用户的扩展。只看 omp pass:omp 里登录的其他
// Provider 账号不在这里报(omp 仍会向它们各自的用量接口查一遍,`--provider` 只过滤输出)。
//
// omp 不认识的子命令会被当成提示词发给模型(实测 19.9.0 的 `omp help usage`),所以先查版本,
// 老于首个带 omp pass 用量的 19.8.0 就不执行 `usage`。
const MIN_VERSION = [19, 8, 0] as const;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_CHARS = 512 * 1024;
const PROVIDER = "stencil";

const WINDOWS: ReadonlyArray<{
  readonly windowId: string;
  readonly id: NonNullable<QuotaWindow["id"]>;
  readonly mins: number;
}> = [
  { windowId: "5h", id: "ompPassFiveHour", mins: 5 * 60 },
  { windowId: "7d", id: "ompPassWeekly", mins: 7 * 24 * 60 },
  // 只有单列媒体预算的套餐才有
  { windowId: "30d", id: "ompPassMedia", mins: 30 * 24 * 60 },
];

function isOmpBinary(bin: string | undefined): boolean {
  if (bin === undefined || bin === "") return false;
  const name = path.posix.basename(bin.replace(/\\/g, "/")).toLowerCase();
  return name === "omp" || name === "omp.exe" || name === "omp.cmd";
}

/** omp 的启动命令(`omp acp` 或绝对路径)换成可执行文件本身。 */
export function resolveOmpCli(command: ReadonlyArray<string>): string {
  const first = command[0];
  return isOmpBinary(first) && first !== undefined ? first : "omp";
}

/** `omp --version` 的输出(`omp/19.9.0`)够不够新;认不出版本号按不够处理。 */
export function supportsOmpUsage(versionOutput: string): boolean {
  const match = /(?:^|[\s/v])(\d+)\.(\d+)\.(\d+)/.exec(versionOutput);
  if (match === null) return false;
  for (let index = 0; index < MIN_VERSION.length; index += 1) {
    const part = Number(match[index + 1]);
    const min = MIN_VERSION[index]!;
    if (part !== min) return part > min;
  }
  return true;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const asString = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;
const asNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const ofStencil = (value: unknown): ReadonlyArray<Record<string, unknown>> =>
  (Array.isArray(value) ? value : []).filter(
    (item): item is Record<string, unknown> => isRecord(item) && item["provider"] === PROVIDER,
  );

function parseWindows(limits: unknown): ReadonlyArray<QuotaWindow> {
  const entries = (Array.isArray(limits) ? limits : []).filter(isRecord);
  return WINDOWS.flatMap(({ windowId, id, mins }): ReadonlyArray<QuotaWindow> => {
    const entry = entries.find(
      (item) => isRecord(item["window"]) && item["window"]["id"] === windowId,
    );
    if (entry === undefined || !isRecord(entry["amount"])) return [];
    const fraction = asNumber(entry["amount"]["usedFraction"]);
    if (fraction === null) return [];
    const resetsAt = isRecord(entry["window"]) ? asNumber(entry["window"]["resetsAt"]) : null;
    const limited = entry["status"] === "exhausted";
    const percent = limited ? 100 : Math.min(100, Math.max(0, fraction * 100));
    return [
      {
        id,
        usedPercent: Math.round(percent * 10) / 10,
        windowDurationMins: mins,
        // omp 给的是毫秒,界面按 Unix 秒
        resetsAt: resetsAt === null ? null : Math.floor(resetsAt / 1000),
        ...(limited ? { limited: true } : {}),
      },
    ];
  });
}

/** `omp usage --json --provider stencil` 的输出换成额度快照。 */
export function parseOmpQuota(
  agentId: string,
  provider: string,
  response: unknown,
  checkedAt: number,
): AgentQuotaSnapshot {
  const base = { agentId, provider, checkedAt };
  if (!isRecord(response) || !Array.isArray(response["reports"])) {
    return {
      ...base,
      status: "error",
      accountType: "unknown",
      message: "Unexpected usage response.",
    };
  }
  // omp 可以登录多个账号轮换用,这里只显示第一个
  const report = ofStencil(response["reports"])[0];
  if (report === undefined) {
    // 有登录但没拿到报告:omp 问 Stencil Cloud 失败了
    if (ofStencil(response["accountsWithoutUsage"]).length > 0) {
      return {
        ...base,
        status: "error",
        accountType: "unknown",
        message:
          "omp could not read usage for the omp pass sign-in. Run `omp usage --provider stencil` for details.",
      };
    }
    return {
      ...base,
      status: "unauthenticated",
      accountType: "unknown",
      message: "No omp pass sign-in. Run /login in omp and choose Stencil.",
    };
  }

  const metadata = isRecord(report["metadata"]) ? report["metadata"] : {};
  const email = asString(metadata["email"]);
  const identity = email === null ? {} : { email };
  if (metadata["planStatus"] === "none") {
    return {
      ...base,
      ...identity,
      status: "unsupported",
      accountType: "unknown",
      message: "This Stencil account has no omp pass.",
    };
  }

  const windows = parseWindows(report["limits"]);
  // omp 只在账号不计量时给 notes,这种账号没有窗口
  const unmetered = windows.length === 0 && Array.isArray(report["notes"]);
  const [primary, secondary, ...extra] = windows;
  return {
    ...base,
    ...identity,
    status: "ok",
    accountType: "subscription",
    planType: asString(metadata["subscriptionPlan"]) ?? "omp pass",
    primary: primary ?? null,
    secondary: secondary ?? null,
    extra,
    ...(unmetered ? { credits: { hasCredits: true, unlimited: true, balance: null } } : {}),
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
    const child = execCommand(
      bin,
      args,
      {
        // 临时目录:不加载用户项目的配置和 .env
        cwd: os.tmpdir(),
        env,
        timeout: timeoutMs,
        maxBuffer: MAX_OUTPUT_CHARS,
        ...(signal === undefined ? {} : { signal }),
      },
      (error, stdout, stderr) => {
        if (error === null) return resolve({ stdout, stderr, code: 0 });
        const failure = error as NodeJS.ErrnoException & { killed?: boolean };
        if (failure.killed === true)
          return reject(new Error(`omp usage probe timed out after ${timeoutMs}ms.`));
        if (failure.code === "ENOENT" || signal?.aborted === true) return reject(error);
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

export interface CreateOmpQuotaProbeOptions {
  readonly timeoutMs?: number | undefined;
  readonly resolveCommand?: ((target: QuotaProbeTarget) => string) | undefined;
}

export function createOmpQuotaProbe(options?: CreateOmpQuotaProbeOptions): QuotaProbe {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const resolveCommand =
    options?.resolveCommand ?? ((target: QuotaProbeTarget) => resolveOmpCli(target.command));
  return {
    id: "omp",
    matches: (target) => target.provider === "omp" || isOmpBinary(target.command[0]),
    probe: async (target, signal) => {
      const fields = { agentId: target.agentId, provider: target.provider };
      const failed = (message: string): AgentQuotaSnapshot => ({
        ...fields,
        status: "error",
        accountType: "unknown",
        checkedAt: Date.now(),
        message,
      });
      try {
        const bin = resolveCommand(target);
        const env = { ...process.env, ...target.env, NO_COLOR: "1" };
        const version = await run(bin, ["--version"], env, timeoutMs, signal);
        if (!supportsOmpUsage(version.stdout)) {
          return {
            ...fields,
            status: "unsupported",
            accountType: "unknown",
            checkedAt: Date.now(),
            message: "omp 19.8.0 or later is required to report omp pass usage.",
          };
        }
        const result = await run(
          bin,
          ["usage", "--json", "--provider", PROVIDER, "--no-extensions"],
          env,
          timeoutMs,
          signal,
        );
        let parsed: unknown;
        try {
          parsed = JSON.parse(result.stdout);
        } catch {
          const detail = firstLine(`${result.stderr}\n${result.stdout}`);
          return failed(detail === "" ? `omp exited with code ${String(result.code)}.` : detail);
        }
        return parseOmpQuota(target.agentId, target.provider, parsed, Date.now());
      } catch (error) {
        return failed(error instanceof Error ? error.message : String(error));
      }
    },
  };
}

export const ompQuotaProbe: QuotaProbe = createOmpQuotaProbe();
