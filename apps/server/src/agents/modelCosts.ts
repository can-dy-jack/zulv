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

const runDevinModels: FreeModelsProbe = (command, env) =>
  new Promise((resolve) => {
    execFile(
      command,
      // in-process:不顺带拉起后台守护进程
      ["models", "list", "--format", "json", "--process-model", "in-process"],
      {
        cwd: tmpdir(),
        env: { ...env, NO_COLOR: "1" },
        timeout: TIMEOUT_MS,
        maxBuffer: MAX_OUTPUT_BYTES,
        windowsHide: true,
      },
      (error, stdout) => resolve(error === null ? parseDevinFreeModels(stdout) : null),
    );
  });

/** 这个 agent 问免费模型的办法;没有就是 undefined(清单里不标免费)。 */
export function freeModelsProbeOf(agent: GroupSubject): FreeModelsProbe | undefined {
  return isAgentNamed(agent, "devin") ? runDevinModels : undefined;
}
