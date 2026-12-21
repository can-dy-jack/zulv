import { readFileSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { PlanEntryInfo } from "@zulv/provider-core/server/adapter";

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** 认作"计划模式"的原生模式 id,按优先级(Kiro 两个都有,用 plan;Factory Droid 叫 spec)。 */
export const PLAN_MODE_IDS: ReadonlyArray<string> = ["plan", "spec"];

export const planModeIdOf = (ids: ReadonlyArray<string>): string | undefined =>
  PLAN_MODE_IDS.find((id) => ids.includes(id));

interface Choice {
  readonly value?: unknown;
  readonly options?: ReadonlyArray<Choice>;
}

/** `session/new` 等响应里和模式有关的部分(配置项 + 旧写法的 `modes`)。 */
export interface ModeSetup {
  readonly configOptions?: ReadonlyArray<{
    readonly id?: string;
    readonly category?: string | null;
    readonly type?: string;
    readonly currentValue?: unknown;
    readonly options?: ReadonlyArray<Choice>;
  }> | null;
  readonly modes?: {
    readonly currentModeId?: string;
    readonly availableModes?: ReadonlyArray<{ readonly id?: string }>;
  } | null;
}

/** 一组互斥的模式:`configId` 有值是配置项(`session/set_config_option`),否则是旧写法(`session/set_mode`)。 */
export interface ModeAxis {
  readonly configId: string | undefined;
  readonly ids: ReadonlyArray<string>;
  readonly current: string | null;
}

export interface ModeAxes {
  /** 权限所在的那一组:`category: "mode"` 的配置项,没有就是旧写法的 `modes`。 */
  readonly mode: ModeAxis | null;
  /**
   * 和权限分开的计划轴:Codex 的 `collaboration_mode`,或者配置项里的模式没有计划档、旧写法的 `modes` 里有
   * (DeepSeek Harness:权限在 `sandbox`,计划在 `modes`)。计划和权限在同一组时为 null。
   */
  readonly plan: ModeAxis | null;
  /** 计划档的 id(在 `plan` 轴上;没有 `plan` 轴就在 `mode` 轴上);agent 没有计划模式是 null。 */
  readonly planId: string | null;
}

const valuesOf = (options: ReadonlyArray<Choice> | undefined): string[] =>
  (options ?? []).flatMap((entry) =>
    typeof entry.value === "string"
      ? [entry.value]
      : (entry.options ?? []).flatMap((choice) =>
          typeof choice.value === "string" ? [choice.value] : [],
        ),
  );

const optionAxis = (setup: ModeSetup, category: string): ModeAxis | null => {
  const option = setup.configOptions?.find(
    (entry) =>
      entry.category === category &&
      entry.type === "select" &&
      typeof entry.id === "string" &&
      entry.id !== "",
  );
  if (option === undefined) return null;
  return {
    configId: option.id,
    ids: valuesOf(option.options),
    current: typeof option.currentValue === "string" ? option.currentValue : null,
  };
};

const legacyAxis = (setup: ModeSetup): ModeAxis | null => {
  const modes = setup.modes;
  if (modes?.availableModes == null) return null;
  return {
    configId: undefined,
    ids: modes.availableModes.flatMap((mode) => (typeof mode.id === "string" ? [mode.id] : [])),
    current: modes.currentModeId ?? null,
  };
};

/** 读出权限轴和计划轴(见 `ModeAxes`)。 */
export function modeAxesOf(setup: ModeSetup): ModeAxes {
  const option = optionAxis(setup, "mode");
  const legacy = legacyAxis(setup);
  const mode = option ?? legacy;
  const collaboration = optionAxis(setup, "collaboration_mode");
  const separate = collaboration !== null && planModeIdOf(collaboration.ids) === "plan";
  if (separate) return { mode, plan: collaboration, planId: "plan" };
  const shared = mode === null ? undefined : planModeIdOf(mode.ids);
  if (shared !== undefined) return { mode, plan: null, planId: shared };
  const fromLegacy = option !== null && legacy !== null ? planModeIdOf(legacy.ids) : undefined;
  if (fromLegacy !== undefined) return { mode, plan: legacy, planId: fromLegacy };
  return { mode, plan: null, planId: null };
}

/** 把某一组的当前值改成 `value`(agent 没回完整的新配置时,自己记下切过去了)。 */
export function withAxisCurrent(setup: ModeSetup, axis: ModeAxis, value: string): ModeSetup {
  if (axis.configId === undefined)
    return setup.modes == null
      ? setup
      : { ...setup, modes: { ...setup.modes, currentModeId: value } };
  return {
    ...setup,
    configOptions: (setup.configOptions ?? []).map((option) =>
      option.id === axis.configId ? { ...option, currentValue: value } : option,
    ),
  };
}

/**
 * agent 发来 `current_mode_update`:旧写法的当前模式变了。同时有 mode 配置项、而且这个 id 是它的取值时
 * (Claude 两种写法都给),配置项的当前值也跟着变。
 */
export function withCurrentMode(setup: ModeSetup, modeId: string): ModeSetup {
  return {
    ...setup,
    ...(setup.modes == null ? {} : { modes: { ...setup.modes, currentModeId: modeId } }),
    ...(setup.configOptions == null
      ? {}
      : {
          configOptions: setup.configOptions.map((option) =>
            option.category === "mode" && valuesOf(option.options).includes(modeId)
              ? { ...option, currentValue: modeId }
              : option,
          ),
        }),
  };
}

/** 一组模式里不是计划档的第一个(会话开始时就在计划里,退出计划时回到哪儿)。 */
export const firstNonPlan = (axis: ModeAxis): string | null =>
  axis.ids.find((id) => !PLAN_MODE_IDS.includes(id)) ?? null;

const PRIORITIES = new Set(["high", "medium", "low"]);
const STATUSES = new Set(["pending", "in_progress", "completed"]);

/** ACP `plan` 更新的 `entries` → 待办清单;不认识的优先级当 medium,状态当 pending,没有内容的跳过。 */
export function parsePlanEntries(raw: unknown): PlanEntryInfo[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry): PlanEntryInfo[] => {
    if (!isRecord(entry) || typeof entry["content"] !== "string") return [];
    const content = entry["content"].trim();
    if (content === "") return [];
    const priority = entry["priority"];
    const status = entry["status"];
    return [
      {
        content,
        priority:
          typeof priority === "string" && PRIORITIES.has(priority)
            ? (priority as PlanEntryInfo["priority"])
            : "medium",
        status:
          typeof status === "string" && STATUSES.has(status)
            ? (status as PlanEntryInfo["status"])
            : "pending",
      },
    ];
  });
}

const STEP_STATUSES: ReadonlyMap<unknown, PlanEntryInfo["status"]> = new Map<
  unknown,
  PlanEntryInfo["status"]
>([
  ["pending", "pending"],
  ["in_progress", "in_progress"],
  ["done", "completed"],
  ["completed", "completed"],
]);

/**
 * Antigravity 的待办清单不是 ACP 的 `plan`,而是工具 `update_steps`(参数 `steps[] = { title, status }`,
 * 状态 pending / in_progress / done,每次是整份清单)→ 待办清单;不是这个工具或参数不对返回 undefined。
 */
export function stepsPlanOf(
  name: string | undefined,
  rawInput: unknown,
): PlanEntryInfo[] | undefined {
  if (name !== "update_steps" || !isRecord(rawInput) || !Array.isArray(rawInput["steps"]))
    return undefined;
  return rawInput["steps"].flatMap((step): PlanEntryInfo[] => {
    if (!isRecord(step) || typeof step["title"] !== "string") return [];
    const content = step["title"].trim();
    if (content === "") return [];
    return [
      { content, priority: "medium", status: STEP_STATUSES.get(step["status"]) ?? "pending" },
    ];
  });
}

/** 计划文件最大多少字节(再大就不读)。 */
const MAX_PLAN_FILE_BYTES = 1024 * 1024;

/** 读 agent 给的计划文件:只读绝对路径的 Markdown 普通文件,太大或读不了就算了。 */
export function readPlanFile(path: string): string | null {
  if (!isAbsolute(path) || !/\.(md|markdown)$/i.test(path)) return null;
  try {
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > MAX_PLAN_FILE_BYTES) return null;
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

const PLAN_FILE_KEYS = ["planFilePath", "plan_path", "planPath", "plan_file", "planFile"];

/**
 * 退出计划模式的工具调用(ACP kind `switch_mode`)带的计划正文:参数里的 `plan`(Claude),
 * 参数指向的计划文件(Gemini 的 `plan_path`、Claude 的 `planFilePath`),再不行用工具调用内容里的文字。
 */
export function proposedPlanOf(
  call: { readonly rawInput?: unknown; readonly content?: unknown },
  read: (path: string) => string | null = readPlanFile,
): string | undefined {
  const input = isRecord(call.rawInput) ? call.rawInput : {};
  const inline = input["plan"];
  if (typeof inline === "string" && inline.trim() !== "") return inline.trim();
  for (const key of PLAN_FILE_KEYS) {
    const path = input[key];
    if (typeof path !== "string") continue;
    const text = read(path)?.trim();
    if (text) return text;
  }
  const blocks = Array.isArray(call.content) ? call.content : [];
  const text = blocks
    .map((block) => {
      if (!isRecord(block)) return "";
      const inner = isRecord(block["content"]) ? block["content"] : block;
      return inner["type"] === "text" && typeof inner["text"] === "string" ? inner["text"] : "";
    })
    .join("\n\n")
    .trim();
  return text === "" ? undefined : text;
}

/**
 * Antigravity 计划模式交上来的计划:它不调退出计划模式的工具,而是把计划写成要用户审阅的 Artifact
 * (`write_file` / `edit_file` 的参数带 `ArtifactMetadata.RequestFeedback: true`,文件在
 * `~/.gemini/antigravity-cli/brain/<会话>/implementation_plan.md`)后结束回合。整份写的取参数里的 `Content`;
 * 局部改的(`Target` / `Replacement`)等工具完成后读 `Path` 指的文件。
 */
export function feedbackArtifactOf(
  call: { readonly rawInput?: unknown; readonly status?: string },
  read: (path: string) => string | null = readPlanFile,
): string | undefined {
  const input = isRecord(call.rawInput) ? call.rawInput : null;
  const meta =
    input !== null && isRecord(input["ArtifactMetadata"]) ? input["ArtifactMetadata"] : null;
  if (input === null || meta?.["RequestFeedback"] !== true) return undefined;
  const content = input["Content"];
  if (typeof content === "string") return content.trim() || undefined;
  const path = input["Path"];
  if (call.status !== "completed" || typeof path !== "string") return undefined;
  return read(path)?.trim() || undefined;
}
