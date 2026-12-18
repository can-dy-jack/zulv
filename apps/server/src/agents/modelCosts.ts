import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import type { ModelPricing, ModelPricingTier } from "@zulv/contracts";
import { isAgentNamed, type GroupSubject } from "./modelGroups/rule.ts";

// 有的 agent 的模型清单(ACP)不带价格,但它自己的命令行能说清"这个账号下哪些模型免费 / 什么价位"。
// 读取模型时顺带问一次,免费的打上 `free`,有档位或单价的记到 `pricing`。问不出来就不打(宁可不标,也别误标)。
//
// Devin:`devin models list --format json` 的每个变体带 `cost_tier` 和 `cost_summary`:
// - `cost_tier`: "Free" | "Low cost" | "Med cost" | "High cost"(按当前登录账号的套餐动态算:
//   Pro / Max / Teams 上 SWE-2、SWE-2.1、SWE-2 Flash 的非 Priority / Ultrafast 档免费,
//   免费版和试用版不是,试用期的优惠到期也会跟着变);
// - `cost_summary`: 每百万 token 的美元单价,Fusion 组合还会附带副模型是否免费或副模型单价。
//
// opencode(2.x):`opencode api model.list` 问它的后台服务,每个模型带 `cost`(每百万 token 美元,
// 可能按上下文分几档)。只认 opencode 自己托管的 Zen / Go(`opencode`、`opencode-go`)里每档输入、
// 输出、缓存都是 0 的:比按名字里的 `-free` 准(Big Pickle、`*-contributor` 这类不带 free 字样的
// 也是 0 价);别的 Provider 不认,因为本地模型和没写价格的自定义 Provider 价格也是 0。
// 服务刚起来时清单可能还是空的(插件没就绪),空清单当作问不出来,隔一会儿再问。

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

/**
 * `opencode api model.list` → 免费模型在 ACP 清单里的 id(`<providerID>/<模型 id>`);
 * 不是预期的形状、或清单还是空的就是 null。
 */
export function parseOpencodeFreeModels(raw: string): ReadonlySet<string> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const models = isRecord(parsed) ? parsed["data"] : undefined;
  if (!Array.isArray(models) || models.length === 0) return null;
  const free = new Set<string>();
  for (const model of models) {
    if (!isRecord(model)) continue;
    const provider = model["providerID"];
    const cost = model["cost"];
    if (
      typeof provider !== "string" ||
      !OPENCODE_HOSTED.has(provider) ||
      !Array.isArray(cost) ||
      cost.length === 0 ||
      !cost.every(isZeroCost)
    )
      continue;
    for (const id of [model["id"], model["modelID"]])
      if (typeof id === "string") free.add(`${provider}/${id}`);
  }
  return free;
}

const runJson = <T>(
  command: string,
  args: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv,
  parse: (raw: string) => T | null,
): Promise<T | null> =>
  new Promise((resolve) => {
    execFile(
      command,
      args,
      {
        cwd: tmpdir(),
        env: { ...env, NO_COLOR: "1" },
        timeout: TIMEOUT_MS,
        maxBuffer: MAX_OUTPUT_BYTES,
        windowsHide: true,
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
const EMPTY_PRICING: ReadonlyMap<string, ModelPricing> = new Map();

const runOpencodeModels: ModelCostsProbe = async (command, env) => {
  for (let attempt = 1; ; attempt++) {
    const free = await runJson(command, ["api", "model.list"], env, parseOpencodeFreeModels);
    if (free !== null) return { free, pricing: EMPTY_PRICING };
    if (attempt >= OPENCODE_ATTEMPTS) return null;
    await new Promise((resolve) => setTimeout(resolve, OPENCODE_RETRY_MS));
  }
};

/** 这个 agent 问免费模型和价格的办法;没有就是 undefined(清单里不标)。 */
export function modelCostsProbeOf(agent: GroupSubject): ModelCostsProbe | undefined {
  if (isAgentNamed(agent, "devin")) return runDevinModels;
  if (isAgentNamed(agent, "opencode")) return runOpencodeModels;
  return undefined;
}
