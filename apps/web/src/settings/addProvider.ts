import type { AcpRegistryAgent, AgentEnv, AgentList } from "@zulv/contracts";
import { brandKeyOf, type BrandAgent } from "../icons/providerBrand.ts";

/** 实例 ID 的格式(和服务端 `AGENT_ID_PATTERN` 一致):字母开头,字母数字和 `-`、`_`,最长 64。 */
export const AGENT_ID_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
const MAX_ID = 64;

export type IdProblem = "required" | "format" | "taken";

/** 名字转成能放进 ID 里的片段;全是非字母数字(例如纯中文)就是空串。 */
export function slugOf(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/**
 * 已被占用的 ID:列表里显示着的实例,加上别的内置预设的默认 ID(只有它自己的预设能启用那一个)。
 * `base` 是正在添加的预设,没有就是本地命令。
 */
export function takenIds(list: AgentList, base: string | null): Set<string> {
  return new Set(
    list.agents
      .filter((agent) => agent.listed || (agent.builtin && agent.id !== base))
      .map((agent) => agent.id),
  );
}

/** Registry agent id 转成能放进实例 ID 的前缀(字母开头,小写字母数字和下划线)。 */
export function registryBase(registryId: string): string {
  const slug = slugOf(registryId);
  return /^[a-z]/.test(slug) ? slug : `acp_${slug}`;
}

/**
 * 按名字推 ID:名字空着或就是预设的默认名,优先用预设自己的 ID(启用默认槽);
 * 否则 `预设_名字`,被占用就加 `_2`、`_3`…
 */
export function deriveAgentId(
  base: string,
  label: string,
  defaultName: string,
  taken: ReadonlySet<string>,
): string {
  const text = label.trim();
  const slug = text === "" || text === defaultName ? "" : slugOf(text);
  const stem = slug === "" ? base : `${base}_${slug}`.slice(0, MAX_ID);
  if (!taken.has(stem)) return stem;
  for (let n = 2; ; n += 1) {
    const suffix = `_${n}`;
    const candidate = `${stem.slice(0, MAX_ID - suffix.length)}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

export function validateAgentId(id: string, taken: ReadonlySet<string>): IdProblem | null {
  if (id === "") return "required";
  if (!AGENT_ID_PATTERN.test(id)) return "format";
  return taken.has(id) ? "taken" : null;
}

export interface EnvRow {
  readonly key: number;
  readonly name: string;
  readonly value: string;
}

let nextKey = 1;
export const newEnvRow = (name = "", value = ""): EnvRow => ({ key: nextKey++, name, value });

export const envRows = (env: AgentEnv): EnvRow[] =>
  Object.entries(env).map(([name, value]) => newEnvRow(name, value));

export const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** 行转成环境变量;空名字的行丢掉。名字不合法或重复返回对应的问题。 */
export function envFromRows(
  rows: ReadonlyArray<EnvRow>,
): { readonly env: AgentEnv; readonly problem: null } | { readonly problem: "name" | "duplicate" } {
  const env: Record<string, string> = {};
  for (const row of rows) {
    const name = row.name.trim();
    if (name === "") continue;
    if (!ENV_NAME_PATTERN.test(name)) return { problem: "name" };
    if (name in env) return { problem: "duplicate" };
    env[name] = row.value;
  }
  return { env, problem: null };
}

/** Registry 预览图标的上限;超过的用 `+N` 展示。 */
export const REGISTRY_PREVIEW_COUNT = 5;

/** 还没拿到 Registry 索引(加载中或离线)时的兜底展示图标:知名度高且不在内置预设里。 */
export const REGISTRY_PREVIEW_FALLBACK: ReadonlyArray<BrandAgent> = [
  { id: "gemini", name: "Gemini CLI", command: [] },
  { id: "copilot", name: "GitHub Copilot", command: [] },
  { id: "qwen", name: "Qwen Code", command: [] },
  { id: "cline", name: "Cline", command: [] },
  { id: "codebuddy", name: "CodeBuddy", command: [] },
];

const PREFERRED_REGISTRY_BRANDS: ReadonlyArray<string> = [
  "gemini",
  "copilot",
  "qwen",
  "cline",
  "codebuddy",
  "cursor",
  "kilo",
  "goose",
  "auggie",
  "amp",
  "junie",
];

export interface RegistryPreview {
  readonly icons: ReadonlyArray<BrandAgent>;
  readonly total: number;
  readonly overflow: number;
}

/** 从 Registry 列表里挑带已知品牌图标的代表项(按品牌去重,优先挑知名的),用于入口卡图标串。 */
export function pickRegistryPreview(
  agents: ReadonlyArray<Pick<AcpRegistryAgent, "id" | "name">>,
  total = agents.length,
  max = REGISTRY_PREVIEW_COUNT,
): RegistryPreview {
  const withBrand = agents.flatMap((agent) => {
    const brandAgent: BrandAgent = { id: agent.id, name: agent.name, command: [] };
    const key = brandKeyOf(brandAgent);
    return key === null ? [] : [{ agent: brandAgent, key }];
  });
  const rank = (key: string) => {
    const idx = PREFERRED_REGISTRY_BRANDS.indexOf(key);
    return idx === -1 ? PREFERRED_REGISTRY_BRANDS.length : idx;
  };
  withBrand.sort((a, b) => rank(a.key) - rank(b.key));
  const icons: BrandAgent[] = [];
  const seen = new Set<string>();
  for (const entry of withBrand) {
    if (icons.length >= max) break;
    if (seen.has(entry.key)) continue;
    seen.add(entry.key);
    icons.push(entry.agent);
  }
  const count = Math.max(total, agents.length);
  return {
    icons,
    total: count,
    overflow: Math.max(0, count - icons.length),
  };
}
