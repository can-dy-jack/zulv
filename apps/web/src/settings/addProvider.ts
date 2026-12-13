import type {
  AcpRegistryAgent,
  AgentEnv,
  AgentIsolationInfo,
  AgentList,
  AgentProfile,
} from "@zulv/contracts";
import { brandKeyOf, type BrandAgent } from "../icons/providerBrand.ts";

/** 实例 ID 的格式(和服务端 `AGENT_ID_PATTERN` 一致):字母开头,字母数字和 `-`、`_`,最长 64。 */
export const AGENT_ID_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
const MAX_ID = 64;

export type IdProblem = "required" | "format" | "taken";
export type ProfileProblem = "pathRequired" | "pathAbsolute";

const WINDOWS_DRIVE = /^[A-Za-z]:[\\/]/;

/** 为向导推算默认的账号目录隔离配置:支持自动隔离的额外实例默认独立账号并共享配置,其余默认不隔离。 */
export function defaultProfileFor(options: {
  readonly isolation: AgentIsolationInfo | undefined;
  readonly isExtraInstance: boolean;
}): AgentProfile {
  const { isolation, isExtraInstance } = options;
  if (isolation?.supported === true && isExtraInstance) {
    return {
      mode: "managed",
      ...(isolation.canShareConfig ? { shareConfig: true } : {}),
    };
  }
  return { mode: "default" };
}

/** 校验 `AgentProfile` 的用户输入(主要是 `custom` 目录路径)。 */
export function validateProfile(profile: AgentProfile): ProfileProblem | null {
  if (profile.mode !== "custom") return null;
  const raw = profile.path?.trim() ?? "";
  if (raw === "") return "pathRequired";
  const ok =
    raw === "~" ||
    raw.startsWith("~/") ||
    raw.startsWith("~\\") ||
    raw.startsWith("/") ||
    WINDOWS_DRIVE.test(raw);
  return ok ? null : "pathAbsolute";
}

/** 比较两份 `AgentProfile` 是否有实质变化(控制详情页保存按钮可用态)。 */
export function profileEquals(a: AgentProfile | undefined, b: AgentProfile | undefined): boolean {
  const modeA = a?.mode ?? "default";
  const modeB = b?.mode ?? "default";
  if (modeA !== modeB) return false;
  if (modeA === "default") return true;
  if (modeA === "custom" && (a?.path?.trim() ?? "") !== (b?.path?.trim() ?? "")) return false;
  return Boolean(a?.shareConfig) === Boolean(b?.shareConfig);
}

/** 与服务端 `INSTANCE_COLORS` 一致的自动辨识色顺序(高对比度优先)。 */
export const INSTANCE_COLOR_ORDER: ReadonlyArray<string> = [
  "#3d8bff",
  "#3fb36b",
  "#f0913a",
  "#8b6cf0",
  "#ec5f9a",
  "#2fc4a8",
  "#d9a516",
  "#ee5d5d",
];

/** 为新添加的额外实例推算下一个未用过的颜色(避免和已有同品牌实例撞色)。 */
export function pickNextInstanceColor(existingColors: ReadonlyArray<string | undefined>): string {
  const used = new Set<string>();
  for (const color of existingColors) {
    if (color !== undefined && color !== "") used.add(color.toLowerCase());
  }
  // 如果已有首份实例还没颜色,服务端会给它配第一个颜色,所以先占位
  const uncoloredCount = existingColors.filter((c) => c === undefined || c === "").length;
  for (let i = 0; i < uncoloredCount; i += 1) {
    const reserved =
      INSTANCE_COLOR_ORDER.find((c) => !used.has(c)) ??
      INSTANCE_COLOR_ORDER[used.size % INSTANCE_COLOR_ORDER.length]!;
    used.add(reserved);
  }
  return (
    INSTANCE_COLOR_ORDER.find((color) => !used.has(color)) ??
    INSTANCE_COLOR_ORDER[used.size % INSTANCE_COLOR_ORDER.length]!
  );
}

/** 为额外实例建议一个不重名的默认名称(例如 `Codex 2`、`Codex 3`)。 */
export function suggestedExtraName(
  defaultName: string,
  existingNames: ReadonlyArray<string>,
): string {
  const base = defaultName.trim();
  if (base === "") return "";
  const taken = new Set(existingNames.map((name) => name.trim().toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; ; n += 1) {
    const candidate = `${base} ${n}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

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

export interface RegistryPreview {
  readonly icons: ReadonlyArray<BrandAgent>;
  /** 已验证的个数。 */
  readonly total: number;
  /** 索引里的全部个数(含未验证和暂不支持的)。 */
  readonly all: number;
  readonly overflow: number;
}

/** 入口卡右侧的图标串:取已验证、能装的条目(服务端已排在前面),按品牌去重,不够品牌图标的也照列(显示首字母)。 */
export function pickRegistryPreview(
  agents: ReadonlyArray<Pick<AcpRegistryAgent, "id" | "name" | "verified" | "supported">>,
  all = agents.length,
  max = REGISTRY_PREVIEW_COUNT,
): RegistryPreview {
  const verified = agents.filter((agent) => agent.verified !== false && agent.supported !== false);
  const icons: BrandAgent[] = [];
  const seen = new Set<string>();
  for (const agent of verified) {
    if (icons.length >= max) break;
    const brandAgent: BrandAgent = { id: agent.id, name: agent.name, command: [] };
    const key = brandKeyOf(brandAgent) ?? `id:${agent.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    icons.push(brandAgent);
  }
  return {
    icons,
    total: verified.length,
    all: Math.max(all, agents.length),
    overflow: Math.max(0, verified.length - icons.length),
  };
}
