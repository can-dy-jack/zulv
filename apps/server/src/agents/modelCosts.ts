import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { execCommand } from "@zulv/provider-core/server/exec";
import { launchSpec } from "@zulv/provider-core/server/launch";
import { killChildTree } from "@zulv/provider-core/server/processGroup";
import type { ModelPricing, ModelPricingTier } from "@zulv/contracts";
import { isAgentNamed, type GroupSubject } from "./modelGroups/rule.ts";

// 有的 agent 的模型清单(ACP)不带价格,但它自己的命令行或 RPC 能说清"这个账号下哪些模型免费 / 什么价位"。
// 读取模型时顺带问一次,免费的打上 `free`,有档位、单价或倍率的记到 `pricing`。问不出来就不打(宁可不标,也别误标)。
//
// Devin:`devin models list --format json` 的每个变体带 `cost_tier` 和 `cost_summary`(按当前账号套餐动态算)。
// opencode(2.x):`opencode api model.list` 给每个模型带 `cost[]`(每百万 token 美元,按上下文分档);
//   只认托管的 Zen / Go(`opencode`、`opencode-go`)里全 0 的模型为免费;付费模型取基础档单价。
// omp:`omp --mode rpc --no-session` 发一次 `get_available_models`,返回全部模型的 `cost`(每百万 token 美元)。
// Kiro:`kiro-cli chat --list-models --format json` 返回每个模型的 `rate_multiplier` 和 `rate_unit`(积分倍率)。

const TIMEOUT_MS = 20_000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

export interface ModelCostInfo {
  readonly free: ReadonlySet<string>;
  readonly pricing: ReadonlyMap<string, ModelPricing>;
}

export type ModelCostsProbe = (
  command: string,
  env: NodeJS.ProcessEnv,
) => Promise<ModelCostInfo | null>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const nonNeg = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;

const posNum = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;

/** Provider 没有自带档位文字时,按每百万 token 输入/输出美元单价推断高中低档。 */
export const deriveUsdPriceTier = (input: number, output: number): ModelPricingTier =>
  input >= 3 || output >= 15 ? "high" : input >= 0.5 || output >= 2.5 ? "medium" : "low";

export const deriveMultiplierTier = (multiplier: number): ModelPricingTier =>
  multiplier > 1 ? "high" : multiplier > 0.3 ? "medium" : "low";

const DEVIN_TIER_MAP: Readonly<Record<string, ModelPricingTier>> = {
  "Low cost": "low",
  "Med cost": "medium",
  "High cost": "high",
};

const RATE_INPUT = /^\$(\d+(?:\.\d+)?)\s*\/\s*1M\s+Input$/i;
const RATE_CACHE_READ = /^\$(\d+(?:\.\d+)?)\s*\/\s*1M\s+Cached\s+input$/i;
const RATE_OUTPUT = /^\$(\d+(?:\.\d+)?)\s*\/\s*1M\s+Output$/i;
const RATE_SIDEKICK_FREE = /^Sidekick:\s*Free$/i;
const RATE_SIDEKICK_INPUT = /^\$(\d+(?:\.\d+)?)\s*\/\s*1M\s+Sidekick\s+input$/i;
const RATE_SIDEKICK_CACHE_READ = /^\$(\d+(?:\.\d+)?)\s*\/\s*1M\s+Sidekick\s+cached\s+input$/i;
const RATE_SIDEKICK_OUTPUT = /^\$(\d+(?:\.\d+)?)\s*\/\s*1M\s+Sidekick\s+output$/i;

const parseRate = (segment: string, pattern: RegExp): number | undefined => {
  const match = pattern.exec(segment);
  if (match === null) return undefined;
  const num = Number(match[1]);
  return Number.isFinite(num) && num >= 0 ? num : undefined;
};

/** 解析 Devin 变体的 `cost_tier` 和 `cost_summary`;什么有效信息都没有就返回 undefined。 */
export function parseDevinCostSummary(
  summary: unknown,
  costTier?: unknown,
): ModelPricing | undefined {
  const tier = typeof costTier === "string" ? DEVIN_TIER_MAP[costTier] : undefined;
  let input: number | undefined;
  let cacheRead: number | undefined;
  let output: number | undefined;
  let sidekickFree = false;
  let sidekickInput: number | undefined;
  let sidekickCacheRead: number | undefined;
  let sidekickOutput: number | undefined;

  if (typeof summary === "string" && summary.trim() !== "") {
    for (const raw of summary.split("·")) {
      const part = raw.trim();
      if (part === "") continue;
      if (RATE_SIDEKICK_FREE.test(part)) {
        sidekickFree = true;
        continue;
      }
      input ??= parseRate(part, RATE_INPUT);
      cacheRead ??= parseRate(part, RATE_CACHE_READ);
      output ??= parseRate(part, RATE_OUTPUT);
      sidekickInput ??= parseRate(part, RATE_SIDEKICK_INPUT);
      sidekickCacheRead ??= parseRate(part, RATE_SIDEKICK_CACHE_READ);
      sidekickOutput ??= parseRate(part, RATE_SIDEKICK_OUTPUT);
    }
  }

  const sidekick =
    sidekickInput !== undefined && sidekickOutput !== undefined
      ? {
          input: sidekickInput,
          ...(sidekickCacheRead === undefined ? {} : { cacheRead: sidekickCacheRead }),
          output: sidekickOutput,
        }
      : undefined;

  const entry: ModelPricing = {
    ...(tier === undefined ? {} : { tier }),
    ...(input === undefined ? {} : { input }),
    ...(cacheRead === undefined ? {} : { cacheRead }),
    ...(output === undefined ? {} : { output }),
    ...(sidekickFree ? { sidekickFree: true } : {}),
    ...(sidekick === undefined ? {} : { sidekick }),
  };

  return Object.keys(entry).length === 0 ? undefined : entry;
}

/** `devin models list --format json` → 免费模型集合与价格表;不是预期的形状就是 null。 */
export function parseDevinModelCosts(raw: string): ModelCostInfo | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const families = isRecord(parsed) ? parsed["families"] : undefined;
  if (!Array.isArray(families)) return null;
  const free = new Set<string>();
  const pricing = new Map<string, ModelPricing>();
  for (const family of families) {
    const variants = isRecord(family) ? family["variants"] : undefined;
    if (!Array.isArray(variants)) continue;
    for (const variant of variants) {
      if (!isRecord(variant) || typeof variant["model_uid"] !== "string") continue;
      const uid = variant["model_uid"];
      if (variant["cost_tier"] === "Free") free.add(uid);
      const entry = parseDevinCostSummary(variant["cost_summary"], variant["cost_tier"]);
      if (entry !== undefined) pricing.set(uid, entry);
    }
  }
  return { free, pricing };
}

/** `devin models list --format json` → 免费模型的 id(`model_uid`);不是预期的形状就是 null。 */
export function parseDevinFreeModels(raw: string): ReadonlySet<string> | null {
  return parseDevinModelCosts(raw)?.free ?? null;
}

const OPENCODE_HOSTED = new Set(["opencode", "opencode-go"]);

const isZeroCost = (cost: unknown): boolean => {
  if (!isRecord(cost)) return false;
  const cache = cost["cache"];
  return (
    cost["input"] === 0 &&
    cost["output"] === 0 &&
    (cache === undefined ||
      (isRecord(cache) && (cache["read"] ?? 0) === 0 && (cache["write"] ?? 0) === 0))
  );
};

function opencodePricingOf(costs: ReadonlyArray<unknown>): ModelPricing | undefined {
  const base = costs.find((entry) => isRecord(entry) && entry["tier"] === undefined) ?? costs[0];
  if (!isRecord(base)) return undefined;
  const input = nonNeg(base["input"]);
  const output = nonNeg(base["output"]);
  if (input === undefined || output === undefined || (input === 0 && output === 0))
    return undefined;
  const cache = isRecord(base["cache"]) ? base["cache"] : undefined;
  const cacheRead = posNum(cache?.["read"]);
  const cacheWrite = posNum(cache?.["write"]);
  return {
    tier: deriveUsdPriceTier(input, output),
    input,
    ...(cacheRead === undefined ? {} : { cacheRead }),
    ...(cacheWrite === undefined ? {} : { cacheWrite }),
    output,
  };
}

/**
 * `opencode api model.list` → 免费模型集合与付费模型基础单价(ACP id 为 `<providerID>/<模型 id>`);
 * 不是预期的形状、或清单还是空的就是 null。
 */
export function parseOpencodeModelCosts(raw: string): ModelCostInfo | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const models = isRecord(parsed) ? parsed["data"] : undefined;
  if (!Array.isArray(models) || models.length === 0) return null;
  const free = new Set<string>();
  const pricing = new Map<string, ModelPricing>();
  for (const model of models) {
    if (!isRecord(model)) continue;
    const provider = model["providerID"];
    const cost = model["cost"];
    if (typeof provider !== "string" || !Array.isArray(cost) || cost.length === 0) continue;
    const ids = [model["id"], model["modelID"]].filter(
      (id): id is string => typeof id === "string" && id !== "",
    );
    if (ids.length === 0) continue;
    if (OPENCODE_HOSTED.has(provider) && cost.every(isZeroCost)) {
      for (const id of ids) free.add(`${provider}/${id}`);
      continue;
    }
    const price = opencodePricingOf(cost);
    if (price !== undefined) {
      for (const id of ids) pricing.set(`${provider}/${id}`, price);
    }
  }
  return { free, pricing };
}

/** `opencode api model.list` → 免费模型在 ACP 清单里的 id(`<providerID>/<模型 id>`)。 */
export function parseOpencodeFreeModels(raw: string): ReadonlySet<string> | null {
  return parseOpencodeModelCosts(raw)?.free ?? null;
}

/** `omp --mode rpc` 的 `get_available_models` 响应 → ACP id(`<provider>/<id>`)到美元单价。 */
export function parseOmpModelCosts(raw: string): ModelCostInfo | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const data = isRecord(parsed) ? parsed["data"] : undefined;
  const list = isRecord(data) ? data["models"] : isRecord(parsed) ? parsed["models"] : undefined;
  if (!Array.isArray(list)) return null;
  const pricing = new Map<string, ModelPricing>();
  for (const entry of list) {
    if (!isRecord(entry)) continue;
    const provider = entry["provider"];
    const id = entry["id"];
    const cost = entry["cost"];
    if (typeof provider !== "string" || typeof id !== "string" || !isRecord(cost)) continue;
    const input = nonNeg(cost["input"]);
    const output = nonNeg(cost["output"]);
    if (input === undefined || output === undefined || (input === 0 && output === 0)) continue;
    const cacheRead = posNum(cost["cacheRead"]);
    const cacheWrite = posNum(cost["cacheWrite"]);
    pricing.set(`${provider}/${id}`, {
      tier: deriveUsdPriceTier(input, output),
      input,
      ...(cacheRead === undefined ? {} : { cacheRead }),
      ...(cacheWrite === undefined ? {} : { cacheWrite }),
      output,
    });
  }
  return { free: new Set(), pricing };
}

/** `kiro-cli chat --list-models --format json` → 模型 id 到积分倍率。 */
export function parseKiroModelCosts(raw: string): ModelCostInfo | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const models = isRecord(parsed) ? parsed["models"] : undefined;
  if (!Array.isArray(models)) return null;
  const pricing = new Map<string, ModelPricing>();
  for (const entry of models) {
    if (!isRecord(entry)) continue;
    const id = entry["model_id"];
    const multiplier = posNum(entry["rate_multiplier"]);
    if (typeof id !== "string" || id === "" || multiplier === undefined) continue;
    const unit =
      typeof entry["rate_unit"] === "string" && entry["rate_unit"].trim() !== ""
        ? entry["rate_unit"].trim()
        : undefined;
    pricing.set(id, {
      tier: deriveMultiplierTier(multiplier),
      multiplier,
      ...(unit === undefined ? {} : { multiplierUnit: unit }),
    });
  }
  return { free: new Set(), pricing };
}

const runJson = <T>(
  command: string,
  args: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv,
  parse: (raw: string) => T | null,
): Promise<T | null> =>
  new Promise((resolve) => {
    execCommand(
      command,
      args,
      {
        cwd: tmpdir(),
        env: { ...env, NO_COLOR: "1" },
        timeout: TIMEOUT_MS,
        maxBuffer: MAX_OUTPUT_BYTES,
      },
      (error, stdout) => resolve(error === null ? parse(stdout) : null),
    );
  });

const runDevinModels: ModelCostsProbe = (command, env) =>
  // in-process:不顺带拉起后台守护进程
  runJson(
    command,
    ["models", "list", "--format", "json", "--process-model", "in-process"],
    env,
    parseDevinModelCosts,
  );

const OPENCODE_ATTEMPTS = 3;
const OPENCODE_RETRY_MS = 1500;

const runOpencodeModels: ModelCostsProbe = async (command, env) => {
  for (let attempt = 1; ; attempt++) {
    const info = await runJson(command, ["api", "model.list"], env, parseOpencodeModelCosts);
    if (info !== null || attempt >= OPENCODE_ATTEMPTS) return info;
    await new Promise((resolve) => setTimeout(resolve, OPENCODE_RETRY_MS));
  }
};

const runOmpModels: ModelCostsProbe = (command, env) =>
  new Promise((resolve) => {
    const launch = launchSpec(command, ["--mode", "rpc", "--no-session"], { env });
    const child = spawn(launch.command, [...launch.args], {
      ...(launch.shell === true ? { shell: true } : {}),
      cwd: tmpdir(),
      env: { ...env, NO_COLOR: "1" },
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    let settled = false;
    let buffer = "";
    const finish = (result: ModelCostInfo | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // omp 的 rpc 模式不会自己退出:Windows 上经 cmd.exe 起的要连子孙一起结束
      killChildTree(child);
      resolve(result);
    };
    const timer = setTimeout(() => finish(null), TIMEOUT_MS);
    child.on("error", () => finish(null));
    child.on("close", () => finish(null));
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      if (buffer.length > MAX_OUTPUT_BYTES) {
        finish(null);
        return;
      }
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed === "" || !trimmed.includes("get_available_models")) continue;
        const parsed = parseOmpModelCosts(trimmed);
        if (parsed !== null) {
          finish(parsed);
          return;
        }
      }
    });
    child.stdin.write(`${JSON.stringify({ id: "1", type: "get_available_models" })}\n`);
  });

const runKiroModels: ModelCostsProbe = (command, env) =>
  runJson(command, ["chat", "--list-models", "--format", "json"], env, parseKiroModelCosts);

/** 这个 agent 问免费模型和价格的办法;没有就是 undefined(清单里不标)。 */
export function modelCostsProbeOf(agent: GroupSubject): ModelCostsProbe | undefined {
  if (isAgentNamed(agent, "devin")) return runDevinModels;
  if (isAgentNamed(agent, "opencode")) return runOpencodeModels;
  if (isAgentNamed(agent, "omp")) return runOmpModels;
  if (isAgentNamed(agent, "kiro") || isAgentNamed(agent, "kiro-cli")) return runKiroModels;
  return undefined;
}
