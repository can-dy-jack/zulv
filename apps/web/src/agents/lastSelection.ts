import {
  DEFAULT_RUNTIME_MODE,
  RUNTIME_MODES,
  type AgentList,
  type RuntimeMode,
} from "@zulv/contracts";
import { pickInitialAgent } from "./agentChoice.ts";
import { effectiveContextWindow, effectiveThinkingLevel, selectedModel } from "./modelInfo.ts";
import type { PickerSelection } from "./providerPicker.ts";

/**
 * 新对话默认用的 Provider、模型、思考强度和上下文大小:记住用户上次的选择。
 * 模型按 Provider 记(换回某个 Provider 时回到它上次用的模型),强度和上下文大小按 (Provider, 模型) 记。
 */
export interface RememberedSelection {
  /** 上次选的 Provider。 */
  readonly agentId: string | null;
  /** Provider → 上次用的模型;null 是"该 Provider 的默认模型"。 */
  readonly models: Readonly<Record<string, string | null>>;
  /** `selectionKey` → 思考强度 id。 */
  readonly levels: Readonly<Record<string, string>>;
  /** `selectionKey` → 上下文大小(token 数)。 */
  readonly contexts: Readonly<Record<string, number>>;
  /** 上次选的权限模式(和 Provider 无关)。 */
  readonly runtimeMode: RuntimeMode | null;
}

export const EMPTY_SELECTION: RememberedSelection = {
  agentId: null,
  models: {},
  levels: {},
  contexts: {},
  runtimeMode: null,
};

export const SELECTION_KEY = "zulv.agent.selection";
/** 只记了 Provider 的旧版本。 */
const LEGACY_AGENT_KEY = "zulv.agent.last";

const selectionKey = ({ agentId, modelId }: PickerSelection): string =>
  JSON.stringify([agentId, modelId]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const pickEntries = <T>(
  value: unknown,
  accept: (entry: unknown) => entry is T,
): Record<string, T> =>
  isRecord(value)
    ? Object.fromEntries(
        Object.entries(value).filter((pair): pair is [string, T] => accept(pair[1])),
      )
    : {};

/** 解析存过的内容;坏数据按没记过算,字段各自校验。 */
export function parseRemembered(value: unknown): RememberedSelection {
  if (!isRecord(value)) return EMPTY_SELECTION;
  return {
    agentId: typeof value["agentId"] === "string" ? value["agentId"] : null,
    models: pickEntries(
      value["models"],
      (entry): entry is string | null => entry === null || typeof entry === "string",
    ),
    levels: pickEntries(value["levels"], (entry): entry is string => typeof entry === "string"),
    contexts: pickEntries(
      value["contexts"],
      (entry): entry is number => typeof entry === "number" && Number.isFinite(entry),
    ),
    runtimeMode: RUNTIME_MODES.find((mode) => mode === value["runtimeMode"]) ?? null,
  };
}

export function rememberRuntimeMode(
  remembered: RememberedSelection,
  runtimeMode: RuntimeMode,
): RememberedSelection {
  return { ...remembered, runtimeMode };
}

/** 选了 Provider / 模型。强度和上下文大小留着:换回来时还是上次的。 */
export function rememberPick(
  remembered: RememberedSelection,
  { agentId, modelId }: PickerSelection,
): RememberedSelection {
  return { ...remembered, agentId, models: { ...remembered.models, [agentId]: modelId } };
}

export function rememberLevel(
  remembered: RememberedSelection,
  selection: PickerSelection,
  level: string,
): RememberedSelection {
  return { ...remembered, levels: { ...remembered.levels, [selectionKey(selection)]: level } };
}

/** `size` 为 null:回到 agent 的默认大小。 */
export function rememberContext(
  remembered: RememberedSelection,
  selection: PickerSelection,
  size: number | null,
): RememberedSelection {
  const { [selectionKey(selection)]: _dropped, ...rest } = remembered.contexts;
  return {
    ...remembered,
    contexts: size === null ? rest : { ...rest, [selectionKey(selection)]: size },
  };
}

export interface ResolvedSelection {
  readonly agentId: string;
  readonly modelId: string | null;
  readonly thinkingLevel: string | null;
  readonly contextWindow: number | null;
  readonly runtimeMode: RuntimeMode;
}

/**
 * 把记住的选择对到当前的 Provider 列表上:Provider 不能用就回到服务端默认;模型被去掉了回到
 * 该 Provider 的默认;强度和上下文大小当前模型不再提供就不发出去(别把一个模型不认的值发出去)。
 */
export function resolveRemembered(
  list: AgentList,
  remembered: RememberedSelection,
): ResolvedSelection {
  const agentId = pickInitialAgent(list, remembered.agentId);
  const agent = list.agents.find((candidate) => candidate.id === agentId);
  const savedModel = remembered.models[agentId] ?? null;
  const modelId =
    savedModel !== null && agent?.models.some((model) => model.id === savedModel) === true
      ? savedModel
      : null;
  const selection = { agentId, modelId };
  const model = selectedModel(list, selection);
  return {
    agentId,
    modelId,
    thinkingLevel: effectiveThinkingLevel(
      model,
      remembered.levels[selectionKey(selection)] ?? null,
    ),
    contextWindow: effectiveContextWindow(
      model,
      remembered.contexts[selectionKey(selection)] ?? null,
    ),
    runtimeMode: remembered.runtimeMode ?? DEFAULT_RUNTIME_MODE,
  };
}

type Env = { readonly storage: Pick<Storage, "getItem" | "setItem"> };

const browserEnv = (): Env | null => {
  try {
    return { storage: localStorage };
  } catch {
    return null;
  }
};

export function readRemembered(env: Env | null = browserEnv()): RememberedSelection {
  if (env === null) return EMPTY_SELECTION;
  try {
    const stored = env.storage.getItem(SELECTION_KEY);
    if (stored !== null) return parseRemembered(JSON.parse(stored));
    const legacy = env.storage.getItem(LEGACY_AGENT_KEY);
    return legacy === null ? EMPTY_SELECTION : { ...EMPTY_SELECTION, agentId: legacy };
  } catch {
    return EMPTY_SELECTION;
  }
}

export function writeRemembered(
  remembered: RememberedSelection,
  env: Env | null = browserEnv(),
): void {
  try {
    env?.storage.setItem(SELECTION_KEY, JSON.stringify(remembered));
  } catch {
    // 存不下就算了:下次回到默认
  }
}

/** 在已存的基础上改一下再存回去(对话里改 Provider、模型、强度时用,不经过新对话页的状态)。 */
export function updateRemembered(
  update: (remembered: RememberedSelection) => RememberedSelection,
): void {
  writeRemembered(update(readRemembered()));
}
