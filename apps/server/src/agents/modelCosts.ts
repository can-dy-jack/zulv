import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { isAgentNamed, type GroupSubject } from "./modelGroups/rule.ts";

// 有的 agent 的模型清单(ACP)不带价格,但它自己的命令行能说清"这个账号下哪些模型是免费的"。
// 读取模型时顺带问一次,清单里免费的打上 `free`。问不出来就不打(宁可不标,也别在免费版账号上误标)。
//
// Devin:`devin models list --format json` 的每个变体带 `cost_tier`,"Free" 就是这个账号下免费
// (Devin 的文档:选择器里的价格和可用性按你的套餐算,所以这是账号相关的,不是写死的模型表:
// Pro / Max / Teams 上 SWE-2、SWE-2.1、SWE-2 Flash 的非 Priority / Ultrafast 档免费,
// 免费版和试用版不是,试用期的优惠到期也会跟着变)。
//
// opencode(2.x):`opencode api model.list` 问它的后台服务,每个模型带 `cost`(每百万 token 美元,
// 可能按上下文分几档)。只认 opencode 自己托管的 Zen / Go(`opencode`、`opencode-go`)里每档输入、
// 输出、缓存都是 0 的:比按名字里的 `-free` 准(Big Pickle、`*-contributor` 这类不带 free 字样的
// 也是 0 价);别的 Provider 不认,因为本地模型和没写价格的自定义 Provider 价格也是 0。
// 服务刚起来时清单可能还是空的(插件没就绪),空清单当作问不出来,隔一会儿再问。

const TIMEOUT_MS = 20_000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

export type FreeModelsProbe = (
  command: string,
  env: NodeJS.ProcessEnv,
) => Promise<ReadonlySet<string> | null>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `devin models list --format json` → 免费模型的 id(`model_uid`);不是预期的形状就是 null。 */
export function parseDevinFreeModels(raw: string): ReadonlySet<string> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const families = isRecord(parsed) ? parsed["families"] : undefined;
  if (!Array.isArray(families)) return null;
  const free = new Set<string>();
  for (const family of families) {
    const variants = isRecord(family) ? family["variants"] : undefined;
    if (!Array.isArray(variants)) continue;
    for (const variant of variants)
      if (
        isRecord(variant) &&
        variant["cost_tier"] === "Free" &&
        typeof variant["model_uid"] === "string"
      )
        free.add(variant["model_uid"]);
  }
  return free;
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

const runJson = (
  command: string,
  args: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv,
  parse: (raw: string) => ReadonlySet<string> | null,
): Promise<ReadonlySet<string> | null> =>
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

const runDevinModels: FreeModelsProbe = (command, env) =>
  // in-process:不顺带拉起后台守护进程
  runJson(
    command,
    ["models", "list", "--format", "json", "--process-model", "in-process"],
    env,
    parseDevinFreeModels,
  );

const OPENCODE_ATTEMPTS = 3;
const OPENCODE_RETRY_MS = 1500;

const runOpencodeModels: FreeModelsProbe = async (command, env) => {
  for (let attempt = 1; ; attempt++) {
    const free = await runJson(command, ["api", "model.list"], env, parseOpencodeFreeModels);
    if (free !== null || attempt >= OPENCODE_ATTEMPTS) return free;
    await new Promise((resolve) => setTimeout(resolve, OPENCODE_RETRY_MS));
  }
};

/** 这个 agent 问免费模型的办法;没有就是 undefined(清单里不标免费)。 */
export function freeModelsProbeOf(agent: GroupSubject): FreeModelsProbe | undefined {
  if (isAgentNamed(agent, "devin")) return runDevinModels;
  if (isAgentNamed(agent, "opencode")) return runOpencodeModels;
  return undefined;
}
