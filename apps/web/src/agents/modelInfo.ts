import type {
  AgentInfo,
  AgentList,
  AgentModel,
  ModelPricingTier,
  ThinkingLevel,
} from "@zulv/contracts";

/** 上下文、输出这类 token 数:`200K`、`1M`(和语言无关,各语言都这么写)。 */
export function formatTokens(value: number): string {
  const trim = (n: number): string => String(n >= 100 ? Math.round(n) : Math.round(n * 10) / 10);
  if (value >= 1_000_000) return `${trim(value / 1_000_000)}M`;
  if (value >= 1000) return `${trim(value / 1000)}K`;
  return String(value);
}

/** agent 让用户选上下文大小(两种以上)时的各档,升序;否则是空列表。 */
export const selectableContextWindows = (model: AgentModel | undefined): number[] => {
  const sizes = model?.capabilities?.contextWindows ?? [];
  return sizes.length >= 2 ? [...sizes] : [];
};

/** 这条线程选的上下文大小在当前模型里还能选就留着,否则当作没选(和思考强度同一规则)。 */
export function effectiveContextWindow(
  model: AgentModel | undefined,
  size: number | null,
): number | null {
  if (size === null) return null;
  return selectableContextWindows(model).includes(size) ? size : null;
}

/** 标签上的上下文大小:可选时写范围(`200K–1M`),否则是那一个数;不知道是 null。 */
export function contextSizeLabel(model: AgentModel | undefined): string | null {
  const sizes = selectableContextWindows(model);
  if (sizes.length >= 2) return `${formatTokens(sizes[0]!)}–${formatTokens(sizes.at(-1)!)}`;
  const size = model?.capabilities?.contextWindow;
  return size === undefined ? null : formatTokens(size);
}

/** agent 让用户选的速度档(两档以上,第一档是标准速度,例如 Codex 的 Standard / Fast / Ultrafast);否则是空列表。 */
export const selectableSpeeds = (model: AgentModel | undefined): ThinkingLevel[] => {
  const speeds = model?.capabilities?.speeds ?? [];
  return speeds.length >= 2 ? [...speeds] : [];
};

/** 这条线程选的速度档在当前模型里还有就留着,否则当作没选(和上下文大小同一规则)。 */
export function effectiveSpeed(model: AgentModel | undefined, speed: string | null): string | null {
  if (speed === null) return null;
  return selectableSpeeds(model).some((entry) => entry.id === speed) ? speed : null;
}

/** 触发器上要标出来的速度:选了比标准(第一档)更快的那档才标(更耗额度,不能忘了它开着)。 */
export function fasterSpeedLabel(
  model: AgentModel | undefined,
  speed: string | null,
): string | null {
  const speeds = selectableSpeeds(model);
  const active = effectiveSpeed(model, speed);
  if (active === null || active === speeds[0]?.id) return null;
  const entry = speeds.find((item) => item.id === active);
  return entry?.name ?? entry?.id ?? null;
}

/** 这个模型能开 Ultracode(Claude Code 的"自行编排子任务"开关):只有学到确定能开才算。 */
export const supportsUltracode = (model: AgentModel | undefined): boolean =>
  model?.capabilities?.ultracode === true;

/** 线程开着 Ultracode、并且当前模型还能开才算开着(换到不支持的模型就当没开)。 */
export const effectiveUltracode = (model: AgentModel | undefined, on: boolean): boolean =>
  on && supportsUltracode(model);

/** 三态:知道有、知道没有、不知道。 */
export type Tri = "yes" | "no" | "unknown";

export function supportsImageInput(model: AgentModel | undefined): Tri {
  const input = model?.capabilities?.input;
  return input === undefined ? "unknown" : input.includes("image") ? "yes" : "no";
}

/**
 * 确定不收图片:只有 agent 自己上报了输入模态且不含图片才算(模型库的估算不算,免得它错了就把用户挡住);
 * 和服务端 `imageInputOf` 的规则一致。
 */
export const imagesBlocked = (model: AgentModel | undefined): boolean =>
  supportsImageInput(model) === "no" && model?.estimatedFields?.includes("input") !== true;

export function supportsImageOutput(model: AgentModel | undefined): Tri {
  const output = model?.capabilities?.output;
  return output === undefined ? "unknown" : output.includes("image") ? "yes" : "no";
}

/** 这一档是不是"关":Qoder 用 `none` 报不思考,和 `off` 同一档。 */
const isOffLevel = (id: string | undefined): boolean => id === "off" || id === "none";

/** 能选的思考强度:只有"关"(或不知道)就没得选,返回空列表。 */
export function selectableThinkingLevels(model: AgentModel | undefined): ThinkingLevel[] {
  const levels = model?.capabilities?.thinkingLevels ?? [];
  return levels.length === 1 && isOffLevel(levels[0]?.id) ? [] : [...levels];
}

/** 思考强度的支持情况:有可选的档、确定没有,或不知道。 */
export function thinkingSupport(model: AgentModel | undefined): "levels" | "none" | "unknown" {
  const levels = model?.capabilities?.thinkingLevels;
  if (levels === undefined) return model?.capabilities?.reasoning === false ? "none" : "unknown";
  return selectableThinkingLevels(model).length > 0 ? "levels" : "none";
}

const LEVEL_KEYS = {
  off: "thinking.level.off",
  none: "thinking.level.off",
  minimal: "thinking.level.minimal",
  low: "thinking.level.low",
  medium: "thinking.level.medium",
  high: "thinking.level.high",
  xhigh: "thinking.level.xhigh",
  max: "thinking.level.max",
  default: "thinking.level.default",
} as const;

/** 认识的档位有翻译;不认识的用 agent 给的名字,再不行用 id。 */
export function thinkingLevelLabel(
  level: ThinkingLevel,
  t: (key: (typeof LEVEL_KEYS)[keyof typeof LEVEL_KEYS]) => string,
): string {
  const key = (LEVEL_KEYS as Record<string, (typeof LEVEL_KEYS)[keyof typeof LEVEL_KEYS]>)[
    level.id
  ];
  return key === undefined ? (level.name ?? level.id) : t(key);
}

/** 选择器里选中的那个模型;选的是 agent 默认(`modelId` 为 null)时用它报告的默认模型。 */
export function selectedModel(
  agents: AgentList | null,
  selection: { readonly agentId: string; readonly modelId: string | null } | null,
): AgentModel | undefined {
  if (agents === null || selection === null) return undefined;
  const agent: AgentInfo | undefined = agents.agents.find((a) => a.id === selection.agentId);
  if (agent === undefined) return undefined;
  return selection.modelId === null
    ? agent.defaultModel
    : (agent.models.find((model) => model.id === selection.modelId) ??
        (agent.defaultModel?.id === selection.modelId ? agent.defaultModel : undefined));
}

/** 价格数字格式化:`0.5` → `$0.5`,`4` → `$4`,`0.05` → `$0.05`(去掉多余尾零)。 */
export function formatUsd(usd: number): string {
  const fixed = usd >= 10 ? Number(usd.toFixed(2)) : Number(usd.toFixed(4));
  return `$${fixed}`;
}

/** 消耗倍率格式化:`1` → `1x`,`1.3` → `1.3x`,`0.05` → `0.05x`(去掉多余尾零)。 */
export function formatMultiplier(value: number): string {
  const fixed = Number(value.toFixed(2));
  return `${fixed}x`;
}

const TIER_SYMBOLS: Readonly<Record<ModelPricingTier, string>> = {
  low: "$",
  medium: "$$",
  high: "$$$",
};

/** 列表行内用的紧凑档位符号:`$` / `$$` / `$$$`。 */
export const pricingTierSymbol = (tier: ModelPricingTier): string => TIER_SYMBOLS[tier];

/** 列表行内用的价格微标:免费或已有套餐额度档位时不再重复画;倍率型(如 Kiro)显示 `0.25x` / `1.3x`,美元型显示 `$` / `$$` / `$$$`。 */
export function pricingRowTag(
  model: AgentModel | undefined,
): { readonly label: string; readonly tier: ModelPricingTier | undefined } | null {
  if (
    model === undefined ||
    model.free === true ||
    model.allowance !== undefined ||
    model.pricing === undefined
  )
    return null;
  if (model.pricing.multiplier !== undefined) {
    return { label: formatMultiplier(model.pricing.multiplier), tier: model.pricing.tier };
  }
  if (model.pricing.tier !== undefined) {
    return { label: pricingTierSymbol(model.pricing.tier), tier: model.pricing.tier };
  }
  return null;
}

/**
 * 紧凑单行单价摘要(给思考强度栏和 Fusion 弹窗底部用):
 * 例如 `$4 / $20 / 1M` 或 `1.3x Credit`;没有精确单价时退回档位符号,完全不知道是 null。
 */
export function compactPricingRates(model: AgentModel | undefined): string | null {
  const pricing = model?.pricing;
  if (pricing === undefined) return null;
  if (pricing.input !== undefined && pricing.output !== undefined) {
    return `${formatUsd(pricing.input)} / ${formatUsd(pricing.output)} / 1M`;
  }
  if (pricing.multiplier !== undefined) {
    const label = formatMultiplier(pricing.multiplier);
    return pricing.multiplierUnit === undefined ? label : `${label} ${pricing.multiplierUnit}`;
  }
  return pricing.tier === undefined ? null : pricingTierSymbol(pricing.tier);
}

/** 这条线程选的强度在当前模型里还能用就留着,否则当作没选(别把一个模型不认的档发出去)。 */
export function effectiveThinkingLevel(
  model: AgentModel | undefined,
  level: string | null,
): string | null {
  if (level === null) return null;
  return selectableThinkingLevels(model).some((entry) => entry.id === level) ? level : null;
}

/** 服务端推断的分组 key → 界面文案的 i18n key;不在表里的(agent 自己报的分组名)原样显示。 */
const GROUP_LABEL_KEYS = {
  "grok:auto": "model.groupGrokAuto",
  "grok:official": "model.groupGrokOfficial",
  "grok:third-party": "model.groupGrokThirdParty",
} as const;

/** 分组标题的显示文案:认识的 key 翻译,不认识的(agent 自己报的组名、已翻译的"其他")原样返回。 */
export function modelGroupLabel(
  group: string,
  t: (key: (typeof GROUP_LABEL_KEYS)[keyof typeof GROUP_LABEL_KEYS]) => string,
): string {
  const key = (
    GROUP_LABEL_KEYS as Record<string, (typeof GROUP_LABEL_KEYS)[keyof typeof GROUP_LABEL_KEYS]>
  )[group];
  return key === undefined ? group : t(key);
}
