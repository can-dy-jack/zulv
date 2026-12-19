import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { AgentQuotaSnapshot, QuotaCredits, QuotaWindow } from "../../types.ts";
import type { QuotaProbe, QuotaProbeTarget } from "../probe.ts";
import type { SpawnQuotaPty } from "./devin.ts";

// Factory(droid)没有程序化的用量命令:`droid` 只有交互界面里的 `/limits`(设置 → 用量同一份数据),
// 后端的 `GET api.factory.ai/api/billing/limits` 要登录令牌,而令牌存在 droid 自己加密的凭据库里
// (AES-GCM,密钥在系统钥匙串,几小时就过期、续期还会轮换 refresh token),不该由我们碰。
// 所以这里在伪终端里起 droid 的 TUI,就绪后输入 `/limits`,读渲染出的 Standard 面板:
// 5 小时 / 每周 / 每月三个百分比窗口、重置倒计时、Extra Usage 余额。
// 属于"重"探测:界面不自动查,由用户手动触发,结果缓存 5 分钟;`/limits` 是本地命令,不发消息、不耗额度。
//
// 启动 TUI 有几道坎,探测只允许按 Esc、绝不按回车(回车会同意弹窗里的默认项):
// - 目录信任弹窗:不信任的目录里 droid 会问"Trust this folder",回车会把目录写进用户的 trustedFolders。
//   `--settings`、`FACTORY_HOME_OVERRIDE` 都绕不过,所以探测在一个固定的空目录里跑,第一次遇到弹窗就按 Esc
//   退出并提示用户在那个目录里信任一次。
// - "安装 VSCode 扩展"弹窗(默认选项是安装):按 Esc 跳过。
// - 未登录时 droid 会拉起浏览器登录,所以先用 `droid doctor --auth --json` 查登录态,没登录就不启动 TUI。
const HEAVY_CACHE_MS = 5 * 60_000;
const DEFAULT_TIMEOUT_MS = 40_000;
const DOCTOR_TIMEOUT_MS = 3_000;
const DOCTOR_KILL_MS = 15_000;
const READY_QUIET_MS = 900;
const SETTLE_MS = 400;
const TAB_TIMEOUT_MS = 3_000;
const MAX_OUTPUT_CHARS = 512 * 1024;
const COLS = 120;
const ROWS = 45;
const DAY_MINS = 24 * 60;
const USAGE_URL = "https://app.factory.ai/settings/usage";
const PROBE_DIR_NAME = "zulv-droid-usage";

function baseNameLower(filePath: string): string {
  return path.posix.basename(filePath.replace(/\\/g, "/")).toLowerCase();
}

function isDroidBinary(first: string | undefined): boolean {
  if (first === undefined || first === "") return false;
  const name = baseNameLower(first);
  return name === "droid" || name === "droid.exe" || name === "droid.cmd";
}

/** npx / node / bun 启动器把 droid 包当参数传(Registry 分发是 `npx droid@<版本> exec --output-format acp-daemon`)。 */
function launchesDroidPackage(arg: string): boolean {
  const normalized = arg.replace(/\\/g, "/").toLowerCase();
  if (normalized === "droid" || normalized.startsWith("droid@")) return true;
  return (
    /(^|\/)node_modules\/droid\//.test(normalized) ||
    /(^|\/)registry-factory-droid\//.test(normalized)
  );
}

export function isFactoryTarget(target: QuotaProbeTarget): boolean {
  if (target.provider === "factory-droid") return true;
  const [first, ...rest] = target.command;
  if (first === undefined || first === "") return false;
  if (isDroidBinary(first)) return true;
  const name = baseNameLower(first);
  const launchers = ["npx", "npx.cmd", "node", "node.exe", "bun", "bun.exe", "bunx"];
  return launchers.includes(name) && rest.some(launchesDroidPackage);
}

/** Factory 的启动命令换成 droid 可执行文件本身;npx 之类的启动器退回 PATH 上的 `droid`。 */
export function resolveFactoryCli(command: ReadonlyArray<string>): string {
  const first = command[0];
  return isDroidBinary(first) && first !== undefined ? first : "droid";
}

const clean = (raw: string): string => stripVTControlCharacters(raw).replace(/\r/g, "");

const clampPercent = (value: number): number =>
  Math.round(Math.min(100, Math.max(0, value)) * 10) / 10;

interface BucketRow {
  readonly usedPercent: number;
  /** 面板只写"N days"或"Xh Ymin"(天数向下取整),所以只是估算;窗口没开始计时是 null。 */
  readonly resetMins: number | null;
}

export interface FactoryLimitsBuckets {
  readonly fiveHour: BucketRow | null;
  readonly weekly: BucketRow | null;
  readonly monthly: BucketRow | null;
}

export interface FactoryLimitsReport extends FactoryLimitsBuckets {
  readonly kind: "ok" | "noData" | "error";
  readonly droidCore: FactoryLimitsBuckets | null;
  /** Extra Usage 预付余额(美元);面板没写是 null。 */
  readonly extraBalanceUsd: number | null;
}

function resetMinsOf(rest: string): number | null {
  const days = /↻\s*(\d+)\s*days?\b/i.exec(rest);
  if (days?.[1] !== undefined) return Number(days[1]) * DAY_MINS;
  const hm = /↻\s*(?:(\d+)\s*h\s*)?(\d+)\s*min\b/i.exec(rest);
  if (hm?.[2] === undefined) return null;
  return Number(hm[1] ?? 0) * 60 + Number(hm[2]);
}

/**
 * 面板里的一行(重绘会重复出现,取最后一次):
 * - 旧版 droid(0.x): `5-hour   35%        ↻ 2h 5min`(已用百分比)
 * - 新版 droid(1.x): `5-hour   99% left   ↻ 4h 56min`(剩余百分比,需要 100 - N 换算成已用)
 */
function bucketRow(text: string, label: string): BucketRow | null {
  const pattern = new RegExp(String.raw`^[ \t│]*${label}[ \t]+(\d+(?:\.\d+)?)%(.*)$`, "gm");
  const last = [...text.matchAll(pattern)].at(-1);
  if (last?.[1] === undefined) return null;
  const percent = Number(last[1]);
  const rest = last[2] ?? "";
  const isRemaining = /^\s*(?:left|remaining)\b/i.test(rest);
  return {
    usedPercent: isRemaining ? clampPercent(100 - percent) : percent,
    resetMins: resetMinsOf(rest),
  };
}

function parseBuckets(text: string): FactoryLimitsBuckets {
  return {
    fiveHour: bucketRow(text, "5-hour"),
    weekly: bucketRow(text, "Weekly"),
    monthly: bucketRow(text, "Monthly"),
  };
}

const hasAnyBucket = (buckets: FactoryLimitsBuckets | null): boolean =>
  buckets !== null &&
  (buckets.fiveHour !== null || buckets.weekly !== null || buckets.monthly !== null);

const EMPTY_BUCKETS: FactoryLimitsBuckets = { fiveHour: null, weekly: null, monthly: null };

const PANEL_HEADER = /Usage & Limits|Rate limits/;

/** 从 droid TUI `/limits` 渲染出的文字里提取 Standard 和 Droid Core 用量;完全认不出来返回 null。 */
export function parseFactoryLimits(raw: string): FactoryLimitsReport | null {
  const full = clean(raw);
  const parts = full.split(PANEL_HEADER);
  const frames = parts.length > 1 ? parts.slice(1) : [full];
  let standard: FactoryLimitsBuckets | null = null;
  let droidCore: FactoryLimitsBuckets | null = null;
  let extraBalanceUsd: number | null = null;

  for (const frame of frames) {
    const balance = [...frame.matchAll(/\(\$\s*([\d,]+(?:\.\d+)?)\s*(?:remaining|left)\)/gi)].at(
      -1,
    )?.[1];
    if (balance !== undefined) {
      const parsedBalance = Number(balance.replace(/,/g, ""));
      if (Number.isFinite(parsedBalance)) extraBalanceUsd = parsedBalance;
    }
    if (/◉\s*Extra Usage/i.test(frame)) continue;
    if (/◉\s*Droid Core/i.test(frame)) {
      const parsed = parseBuckets(frame);
      if (hasAnyBucket(parsed)) droidCore = parsed;
      continue;
    }
    const parsed = parseBuckets(frame);
    if (hasAnyBucket(parsed)) standard = parsed;
  }

  if (hasAnyBucket(standard) || hasAnyBucket(droidCore)) {
    const main = standard ?? EMPTY_BUCKETS;
    return {
      kind: "ok",
      ...main,
      droidCore: hasAnyBucket(droidCore) ? droidCore : null,
      extraBalanceUsd,
    };
  }
  const empty = { ...EMPTY_BUCKETS, droidCore: null, extraBalanceUsd: null } as const;
  if (/Unable to fetch credit limits/i.test(full)) return { kind: "error", ...empty };
  const lastFrame = frames.at(-1) ?? full;
  if (/No usage data available/i.test(lastFrame)) return { kind: "noData", ...empty };
  return null;
}

function windowOf(
  row: BucketRow,
  id: NonNullable<QuotaWindow["id"]>,
  durationMins: number,
  now: number,
): QuotaWindow {
  return {
    id,
    usedPercent: clampPercent(row.usedPercent),
    windowDurationMins: durationMins,
    resetsAt: row.resetMins === null ? null : Math.floor((now + row.resetMins * 60_000) / 1000),
  };
}

/** 读到的 Factory 用量转换成统一快照:5 小时放主窗口、每周放次窗口、每月放 extra。 */
export function factoryQuotaFromReport(
  agentId: string,
  provider: string,
  report: FactoryLimitsReport,
  now: number,
): AgentQuotaSnapshot {
  const base = { agentId, provider, checkedAt: now, accountType: "unknown" } as const;
  if (report.kind === "error") {
    return { ...base, status: "error", message: "Droid failed to load its usage limits." };
  }
  if (report.kind === "noData") {
    return {
      ...base,
      status: "unsupported",
      message: "Factory reports no rate-limit usage data for this account.",
    };
  }
  const windows: QuotaWindow[] = [];
  if (report.fiveHour !== null)
    windows.push(windowOf(report.fiveHour, "factoryFiveHour", 5 * 60, now));
  if (report.weekly !== null)
    windows.push(windowOf(report.weekly, "factoryWeekly", 7 * DAY_MINS, now));
  if (report.monthly !== null)
    windows.push(windowOf(report.monthly, "factoryMonthly", 30 * DAY_MINS, now));
  if (report.droidCore !== null) {
    if (report.droidCore.fiveHour !== null)
      windows.push(windowOf(report.droidCore.fiveHour, "factoryCoreFiveHour", 5 * 60, now));
    if (report.droidCore.weekly !== null)
      windows.push(windowOf(report.droidCore.weekly, "factoryCoreWeekly", 7 * DAY_MINS, now));
    if (report.droidCore.monthly !== null)
      windows.push(windowOf(report.droidCore.monthly, "factoryCoreMonthly", 30 * DAY_MINS, now));
  }
  const [primary = null, secondary = null, ...extra] = windows;
  const credits: QuotaCredits | null =
    report.extraBalanceUsd === null
      ? null
      : {
          hasCredits: report.extraBalanceUsd > 0,
          unlimited: false,
          balance: `$${report.extraBalanceUsd.toFixed(2)}`,
          kind: "money",
        };
  return {
    ...base,
    accountType: "subscription",
    status: "ok",
    primary,
    secondary,
    ...(extra.length === 0 ? {} : { extra }),
    workspace: { name: null, url: USAGE_URL },
    ...(credits === null ? {} : { credits }),
  };
}

const TRUST_PROMPT = /Trust this folder\?/i;
const IDE_PROMPT = /Would you like to install the Factory VSCode extension/i;
const CONFIRM_PROMPT = /Press Y\/N|Enter to confirm/i;
const LOGIN_SCREEN =
  /complete authentication in your browser|Initiating authentication|Authenticate to access Factory/i;
const READY_HINT = /\? for help/;

/** 面板已经画完:有标题和至少一个窗口行,或者 droid 直接回了"取不到额度"这类消息。 */
const panelReady = (text: string): boolean =>
  (PANEL_HEADER.test(text) && /(?:5-hour|Weekly|Monthly)\s+\d+(?:\.\d+)?%/.test(text)) ||
  /Unable to fetch credit limits|No usage data available/i.test(text);

const coreTabReady = (text: string): boolean =>
  /◉\s*Droid Core/i.test(text) &&
  (/(?:5-hour|Weekly|Monthly)\s+\d+(?:\.\d+)?%/.test(text) ||
    /No usage data available/i.test(text));

type Blocked = "trust" | "prompt" | "login";

interface DriveOptions {
  readonly spawnPty: SpawnQuotaPty;
  readonly bin: string;
  readonly env: Record<string, string>;
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly quietMs: number;
  readonly signal: AbortSignal | undefined;
}

interface DriveResult {
  readonly output: string;
  readonly timedOut: boolean;
  readonly sent: boolean;
  /** 启动时卡在了哪种需要用户处理的界面(这时一个键都没有按下去,只发了 Esc)。 */
  readonly blocked: Blocked | null;
}

function driveFactoryTui({
  spawnPty,
  bin,
  env,
  cwd,
  timeoutMs,
  quietMs,
  signal,
}: DriveOptions): Promise<DriveResult> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) return reject(new Error("Quota probe aborted."));
    const pty = spawnPty(bin, [], { cwd, env, cols: COLS, rows: ROWS });
    let out = "";
    let phase: "starting" | "sent" | "tabbing" | "done" = "starting";
    let sentAt = 0;
    let tabAt = 0;
    // 拦路界面只在 mark 之后的新输出里找:按 Esc 跳过弹窗后,旧弹窗的残影不再算数
    let mark = 0;
    let ideDismissed = false;
    let settling = false;
    let quiet: ReturnType<typeof setTimeout> | null = null;
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    const later = (fn: () => void, ms: number) => timers.push(setTimeout(fn, ms));

    const finish = (fn: () => void) => {
      if (phase === "done") return;
      phase = "done";
      for (const timer of timers) clearTimeout(timer);
      if (quiet !== null) clearTimeout(quiet);
      signal?.removeEventListener("abort", onAbort);
      try {
        pty.write("\u001b");
        pty.write("\u0003");
      } catch {
        // 已经退出
      }
      pty.kill();
      fn();
    };
    const done = (blocked: Blocked | null, timedOut: boolean) => {
      const sent = phase === "sent" || phase === "tabbing";
      finish(() => resolve({ output: out, timedOut, sent, blocked }));
    };
    const onAbort = () => finish(() => reject(new Error("Quota probe aborted.")));
    signal?.addEventListener("abort", onAbort, { once: true });

    const sendLimits = () => {
      phase = "sent";
      sentAt = out.length;
      pty.write("/limits");
      later(() => pty.write("\r"), 500);
    };

    const evaluate = () => {
      if (phase !== "starting") return;
      const fresh = clean(out.slice(mark));
      if (LOGIN_SCREEN.test(fresh)) return done("login", false);
      if (TRUST_PROMPT.test(fresh)) return done("trust", false);
      if (IDE_PROMPT.test(fresh) && !ideDismissed) {
        ideDismissed = true;
        pty.write("\u001b");
        mark = out.length;
        return;
      }
      if (CONFIRM_PROMPT.test(fresh)) return done("prompt", false);
      // 没见到就绪标志就不发:宁可超时,也不在可能还有弹窗的界面上敲回车
      if (READY_HINT.test(clean(out.slice(-8000)))) sendLimits();
    };

    pty.onData((data) => {
      if (phase === "done") return;
      out += data;
      if (out.length > MAX_OUTPUT_CHARS) {
        const cut = out.length - MAX_OUTPUT_CHARS;
        sentAt = Math.max(0, sentAt - cut);
        tabAt = Math.max(0, tabAt - cut);
        mark = Math.max(0, mark - cut);
        out = out.slice(-MAX_OUTPUT_CHARS);
      }
      if (phase === "starting") {
        if (quiet !== null) clearTimeout(quiet);
        quiet = setTimeout(evaluate, quietMs);
      } else if (phase === "sent" && !settling && panelReady(clean(out.slice(sentAt)))) {
        const sentText = clean(out.slice(sentAt));
        const hasCoreTab = /◉\s*Standard/i.test(sentText) && /Droid Core/i.test(sentText);
        settling = true;
        if (hasCoreTab) {
          later(() => {
            if (phase !== "sent") return;
            phase = "tabbing";
            settling = false;
            tabAt = out.length;
            pty.write("\t");
            later(() => done(null, false), TAB_TIMEOUT_MS);
          }, SETTLE_MS);
        } else {
          later(() => done(null, false), SETTLE_MS);
        }
      } else if (phase === "tabbing" && !settling && coreTabReady(clean(out.slice(tabAt)))) {
        settling = true;
        later(() => done(null, false), SETTLE_MS);
      }
    });
    pty.onExit(() => done(null, false));
    later(() => done(null, true), timeoutMs);
  });
}

export interface FactoryAuthStatus {
  readonly state: "in" | "out" | "unknown";
}

/** 解析 `droid doctor --auth --json` 的输出:看 `auth.verify` 这一项(没登录是 warn / fail,文案带 not logged in)。 */
export function parseFactoryDoctor(stdout: string): FactoryAuthStatus {
  const start = stdout.indexOf("{");
  const end = stdout.lastIndexOf("}");
  if (start < 0 || end <= start) return { state: "unknown" };
  try {
    const parsed = JSON.parse(stdout.slice(start, end + 1)) as unknown;
    const results =
      typeof parsed === "object" && parsed !== null
        ? (parsed as { results?: unknown }).results
        : undefined;
    if (!Array.isArray(results)) return { state: "unknown" };
    for (const item of results) {
      if (typeof item !== "object" || item === null) continue;
      const record = item as Record<string, unknown>;
      if (record["id"] !== "auth.verify") continue;
      if (record["status"] === "pass") return { state: "in" };
      const detail = typeof record["detail"] === "string" ? record["detail"] : "";
      return /not logged in|no usable credentials/i.test(detail)
        ? { state: "out" }
        : { state: "unknown" };
    }
  } catch {
    // 不是 JSON
  }
  return { state: "unknown" };
}

function checkAuth(bin: string, env: NodeJS.ProcessEnv): Promise<FactoryAuthStatus> {
  return new Promise((resolve) => {
    execFile(
      bin,
      ["doctor", "--auth", "--json", "--timeout", String(DOCTOR_TIMEOUT_MS)],
      {
        cwd: os.tmpdir(),
        env,
        timeout: DOCTOR_KILL_MS,
        windowsHide: true,
        maxBuffer: 256 * 1024,
      },
      (_error, stdout) => resolve(parseFactoryDoctor(stdout)),
    );
  });
}

export interface CreateFactoryQuotaProbeOptions {
  /** 伪终端由调用方给(服务端用 node-pty;这个包不依赖原生模块)。 */
  readonly spawnPty: SpawnQuotaPty;
  readonly timeoutMs?: number | undefined;
  /** 启动 droid 的目录;默认临时目录下一个固定的空目录(要在里面信任一次)。 */
  readonly cwd?: string | undefined;
  /** 屏幕安静多久算画完一帧;测试里调小。 */
  readonly quietMs?: number | undefined;
  readonly resolveCommand?: ((target: QuotaProbeTarget) => string) | undefined;
  /** 测试注入;默认跑 `droid doctor --auth --json`。 */
  readonly checkAuth?:
    | ((bin: string, env: NodeJS.ProcessEnv) => Promise<FactoryAuthStatus>)
    | undefined;
}

export function createFactoryQuotaProbe(options: CreateFactoryQuotaProbeOptions): QuotaProbe {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const cwd = options.cwd ?? path.join(os.tmpdir(), PROBE_DIR_NAME);
  const resolveCommand =
    options.resolveCommand ?? ((target: QuotaProbeTarget) => resolveFactoryCli(target.command));
  const authOf = options.checkAuth ?? checkAuth;
  return {
    id: "factory",
    matches: isFactoryTarget,
    heavy: { method: "terminalScreen", cacheMs: HEAVY_CACHE_MS },
    probe: async (target, signal) => {
      const fields = { agentId: target.agentId, provider: target.provider };
      const fail = (status: "error" | "unsupported" | "unauthenticated", message?: string) =>
        ({
          ...fields,
          status,
          accountType: "unknown",
          checkedAt: Date.now(),
          ...(message === undefined ? {} : { message }),
        }) satisfies AgentQuotaSnapshot;
      try {
        const bin = resolveCommand(target);
        const env: Record<string, string> = {};
        for (const [key, value] of Object.entries({ ...process.env, ...target.env }))
          if (value !== undefined) env[key] = value;
        env["TERM"] = "xterm-256color";
        // 探测期间别让 droid 自己更新(会换掉用户正在用的程序)
        env["DROID_DISABLE_AUTO_UPDATE"] = "true";
        env["FACTORY_DROID_AUTO_UPDATE_ENABLED"] = "false";

        // 用 API Key 登录的不用查登录态;否则没登录就不启动 TUI(它会拉起浏览器)
        if ((env["FACTORY_API_KEY"] ?? "").trim() === "") {
          if ((await authOf(bin, env)).state === "out") return fail("unauthenticated");
        }

        await mkdir(cwd, { recursive: true });
        const result = await driveFactoryTui({
          spawnPty: options.spawnPty,
          bin,
          env,
          cwd,
          timeoutMs,
          quietMs: options.quietMs ?? READY_QUIET_MS,
          signal,
        });
        if (result.blocked === "login") return fail("unauthenticated");
        if (result.blocked === "trust") {
          return fail(
            "error",
            `Droid is asking to trust "${cwd}". Run \`droid\` once in that folder, choose "Trust this folder", then fetch again.`,
          );
        }
        if (result.blocked === "prompt") {
          return fail(
            "error",
            "Droid is waiting on a confirmation prompt, so its usage could not be read.",
          );
        }

        const report = parseFactoryLimits(result.output);
        if (report === null) {
          return result.timedOut
            ? fail("error", `Droid did not show its usage within ${timeoutMs}ms.`)
            : fail(
                "unsupported",
                "Could not read Droid's /limits panel; its layout may have changed.",
              );
        }
        return factoryQuotaFromReport(target.agentId, target.provider, report, Date.now());
      } catch (error) {
        return fail("error", error instanceof Error ? error.message : String(error));
      }
    },
  };
}
