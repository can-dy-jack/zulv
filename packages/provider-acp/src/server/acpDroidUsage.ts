import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AdapterEvent } from "@zulv/provider-core/server/adapter";

// Factory Droid 在 ACP 上不报用量,但会把每个会话的累计写在
// `~/.factory/sessions/<按目录分的子目录>/<会话>.settings.json`(1.42.0 实测):
// `inclusiveTokenUsage` 是含子 agent 的累计,`tokenUsage` 只有主会话;`byModel` 按实际模型拆分,
// `inputTokens` 不含缓存,`thinkingTokens` 是 `outputTokens` 的子集(按模型倍率反推点数对得上),
// `factoryCredits` 是 Factory Standard Credits。`session/prompt` 的响应到达时已经写好;
// `session/fork` 出来的会话从 0 算起;终端里接着聊的回合也累计在同一个文件里。

type TurnTokens = Extract<AdapterEvent, { type: "turn.usage" }>["parts"][number]["tokens"];

export interface DroidModelUsage {
  readonly tokens: TurnTokens;
  readonly credits: number;
}

export type DroidUsage = ReadonlyMap<string, DroidModelUsage>;

/** droid 放会话记录的目录;`FACTORY_HOME_OVERRIDE` 是 `.factory` 的上一级。 */
export function droidSessionsDir(env: Readonly<Record<string, string | undefined>>): string {
  const home = env.FACTORY_HOME_OVERRIDE || env.HOME || homedir();
  return join(home, ".factory", "sessions");
}

/** 子目录名按工作目录编码,规则是 droid 内部的,所以按会话 id 找。 */
export function findDroidSettings(sessionsDir: string, sessionId: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(sessionId)) return null;
  const name = `${sessionId}.settings.json`;
  try {
    const top = join(sessionsDir, name);
    if (existsSync(top)) return top;
    for (const entry of readdirSync(sessionsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const path = join(sessionsDir, entry.name, name);
      if (existsSync(path)) return path;
    }
  } catch {
    return null;
  }
  return null;
}

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const count = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

const modelUsage = (entry: Record<string, unknown>): DroidModelUsage => {
  const output = count(entry["outputTokens"]);
  return {
    tokens: {
      input: count(entry["inputTokens"]),
      cacheRead: count(entry["cacheReadTokens"]),
      cacheWrite: count(entry["cacheCreationTokens"]),
      output,
      reasoning: Math.min(count(entry["thinkingTokens"]), output),
    },
    credits: count(entry["factoryCredits"]),
  };
};

/** 会话设置文件里按模型的累计;还没有用量(或格式不认识)是 null。 */
export function parseDroidUsage(data: unknown): DroidUsage | null {
  const settings = record(data);
  const usage = record(settings?.["inclusiveTokenUsage"]) ?? record(settings?.["tokenUsage"]);
  if (usage === null) return null;
  const byModel = Object.entries(record(usage["byModel"]) ?? {});
  if (byModel.length === 0) {
    const model = typeof settings?.["model"] === "string" ? settings["model"] : "";
    return new Map([[model, modelUsage(usage)]]);
  }
  const rows = new Map<string, DroidModelUsage>();
  for (const [model, value] of byModel) {
    const entry = record(value);
    if (entry !== null) rows.set(model, modelUsage(entry));
  }
  return rows;
}

/** `after` 比 `before` 多出来的部分;没花 token 也没花点数的模型不列。 */
export function droidUsageDelta(before: DroidUsage, after: DroidUsage): DroidUsage {
  const delta = new Map<string, DroidModelUsage>();
  for (const [model, now] of after) {
    const then = before.get(model);
    const less = (key: keyof TurnTokens) => Math.max(0, now.tokens[key] - (then?.tokens[key] ?? 0));
    const tokens: TurnTokens = {
      input: less("input"),
      cacheRead: less("cacheRead"),
      cacheWrite: less("cacheWrite"),
      output: less("output"),
      reasoning: less("reasoning"),
    };
    const credits = Math.max(0, now.credits - (then?.credits ?? 0));
    if (credits > 0 || Object.values(tokens).some((value) => value > 0))
      delta.set(model, { tokens, credits });
  }
  return delta;
}

export interface DroidUsageTracker {
  /** 上次 `take`(或开会话)之后多出来的用量;读不到是 null。 */
  take(): DroidUsage | null;
}

/**
 * `fresh`:这个会话是刚新建或刚复制出来的,累计从 0 算起。接回的会话以打开时文件里的值为起点,
 * 所以 zulv 关着会话期间(在终端里聊)的回合不算进来;打开时读不到就先只记起点,免得把历史记成一个回合。
 */
export function createDroidUsageTracker(
  sessionsDir: string,
  sessionId: string,
  fresh: boolean,
): DroidUsageTracker {
  let path: string | null = null;
  const read = (): DroidUsage | null => {
    path ??= findDroidSettings(sessionsDir, sessionId);
    if (path === null) return null;
    try {
      return parseDroidUsage(JSON.parse(readFileSync(path, "utf8")) as unknown);
    } catch {
      return null;
    }
  };
  let baseline: DroidUsage | null = read() ?? (fresh ? new Map() : null);
  return {
    take() {
      const current = read();
      if (current === null) return null;
      if (baseline === null) {
        // 打开时还没记录:现在读到的是历史,只记起点
        baseline = current;
        return null;
      }
      const delta = droidUsageDelta(baseline, current);
      baseline = current;
      return delta;
    },
  };
}
