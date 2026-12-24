import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { RuntimeMode } from "@zulv/provider-core/server/adapter";

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * 权限模式 → agent 自己的 session mode(只认几个约定俗成、含义明确的 id;认不出就不碰,权限请求仍由客户端策略处理)。
 * approval-required 对应 Claude 的 `default`、Mistral Vibe 的 `ask`;
 * auto-accept-edits 对应 `acceptEdits` / `accept-edits`;
 * smart-approve 对应 Mistral Vibe 的 `smart-approve`( agent 自己的分类器审批,zulv 没有分类器,收到了请求照常问);
 * full-access 对应 `bypassPermissions` / `full-access` / `danger-full-access` / `yolo` / `auto-approve`。
 * DeepSeek Harness 的沙箱档位、Qoder CLI 的权限档有自己下面的签名表(实测 probe 验证过触发语义)。
 */
const NATIVE_MODES: Record<RuntimeMode, ReadonlyArray<string>> = {
  "approval-required": ["default", "ask"],
  "auto-accept-edits": ["acceptEdits", "accept-edits"],
  "smart-approve": ["smart-approve"],
  "full-access": ["bypassPermissions", "full-access", "danger-full-access", "yolo", "auto-approve"],
};

/**
 * codex-acp 的档位(有 `agent-full-access` 的就是它,和 DeepSeek Harness 的同名档位区分开):`read-only` 改文件、
 * 联网都要用户批准,`workspace-write` 工作区里随便改、越界和联网才问,`agent-full-access` 什么都不问。
 * 它默认的 `agent`(Auto review,由 guardian 模型代替用户审批)不对应任何一档。
 */
const CODEX_SIGNATURE = "agent-full-access";
const CODEX_MODES: Record<RuntimeMode, string> = {
  "approval-required": "read-only",
  "auto-accept-edits": "workspace-write",
  // codex 没有分类器审批档,smart-approve 退到它最严格的 read-only(客户端策略照常问)
  "smart-approve": "read-only",
  "full-access": "agent-full-access",
};

/**
 * Factory Droid 的档位(有 `auto-high` 的就是它,0.233.0 实测):`normal` 只自动批读操作,
 * `auto-low` 自动批文件编辑和低风险操作,`auto-medium` 自动批中等风险操作(agent 侧按风险分级放行,
 * 就是分类器审批,发过来的已是它认为高风险的),`auto-high` 全部自动批。`spec` 是计划档,不映射权限模式。
 */
const FACTORY_SIGNATURE = "auto-high";
const FACTORY_MODES: Record<RuntimeMode, string> = {
  "approval-required": "normal",
  "auto-accept-edits": "auto-low",
  "smart-approve": "auto-medium",
  "full-access": "auto-high",
};

/** 对方声明的模式是不是 Factory Droid 那一套(以 `auto-high` 作签名)。 */
export function isFactoryModeSet(available: ReadonlyArray<string>): boolean {
  return available.includes(FACTORY_SIGNATURE);
}

/**
 * DeepSeek Harness(deepseek-acp)的沙箱档位,0.14.0 实测 probe 验证过触发语义:
 * `read-only` 下**每次写入都变成升级审批请求**(发 `session/request_permission`),
 * `workspace-write`(部署默认）下工作区与系统临时目录内的写入**静默放行、一个请求都不发**,
 * 只有越界才请求单次授权,`danger-full-access` 不设边界。请求只带 toolCallId 和允许/拒绝两个一次性选项,
 * 没有 kind / paths,客户端策略拿不到路径只能照常问。
 * 实测结论:不映射的话 zulv 的"受监督"对工作区内编辑形同虚设(沙箱静默放行、请求根本不到 zulv),
 * 所以受监督映到 `read-only`。签名要同时有 `workspace-write` 和 `danger-full-access` 且没有 codex 的
 * `agent-full-access`——codex 也有前两个同名档位,靠这个区分。
 */
const DEEPSEEK_MODES: Record<RuntimeMode, string> = {
  "approval-required": "read-only",
  "auto-accept-edits": "workspace-write",
  // dsh 没有分类器审批档,smart-approve 退到最严格的 read-only(客户端策略照常问)
  "smart-approve": "read-only",
  "full-access": "danger-full-access",
};

/** 对方声明的模式是不是 DeepSeek Harness 那一套沙箱档位。 */
export function isDeepseekModeSet(available: ReadonlyArray<string>): boolean {
  return (
    available.includes("workspace-write") &&
    available.includes("danger-full-access") &&
    !available.includes(CODEX_SIGNATURE)
  );
}

/**
 * Qoder CLI 的权限档(1.1.86 实测):`default` 逐次请求审批,`acceptEdits` 自动批编辑,
 * `auto` 由 agent 侧的安全分类器审批(就是 smart-approve),`yolo` 完全放行,
 * `dontAsk` 是拒绝而不是询问,不对应任何 zulv 权限档。以 `dontAsk` 和 `auto` 同时出现当签名
 * (别的 agent 的通用 `auto` 不能当 smart-approve)。
 */
const QODER_SIGNATURE = "dontAsk";
const QODER_MODES: Record<RuntimeMode, string> = {
  "approval-required": "default",
  "auto-accept-edits": "acceptEdits",
  "smart-approve": "auto",
  "full-access": "yolo",
};

/** 对方声明的模式是不是 Qoder CLI 那一套权限档。 */
export function isQoderModeSet(available: ReadonlyArray<string>): boolean {
  return available.includes(QODER_SIGNATURE) && available.includes("auto");
}

/** agent 提供的模式里对应这个权限模式的那个;没有就是 undefined。 */
export function nativeModeId(
  mode: RuntimeMode,
  available: ReadonlyArray<string>,
): string | undefined {
  if (available.includes(CODEX_SIGNATURE) && available.includes(CODEX_MODES[mode]))
    return CODEX_MODES[mode];
  if (isFactoryModeSet(available) && available.includes(FACTORY_MODES[mode]))
    return FACTORY_MODES[mode];
  if (isDeepseekModeSet(available) && available.includes(DEEPSEEK_MODES[mode]))
    return DEEPSEEK_MODES[mode];
  if (isQoderModeSet(available) && available.includes(QODER_MODES[mode])) return QODER_MODES[mode];
  return NATIVE_MODES[mode].find((id) => available.includes(id));
}

/**
 * 原生模式 → 对应的权限模式(agent 自己切过去时同步线程的设置);对应不上(如 Claude 的 `auto`)就是 undefined。
 * 传了 agent 提供的全部模式时,codex-acp 和 Factory Droid 的档位也认。
 */
export function runtimeModeOfNative(
  modeId: string,
  available: ReadonlyArray<string> = [],
): RuntimeMode | undefined {
  const modes = Object.keys(NATIVE_MODES) as RuntimeMode[];
  if (available.includes(CODEX_SIGNATURE)) {
    const codex = modes.find((mode) => CODEX_MODES[mode] === modeId);
    if (codex !== undefined) return codex;
  }
  if (isFactoryModeSet(available)) {
    const factory = modes.find((mode) => FACTORY_MODES[mode] === modeId);
    if (factory !== undefined) return factory;
  }
  if (isDeepseekModeSet(available)) {
    const deepseek = modes.find((mode) => DEEPSEEK_MODES[mode] === modeId);
    if (deepseek !== undefined) return deepseek;
  }
  if (isQoderModeSet(available)) {
    const qoder = modes.find((mode) => QODER_MODES[mode] === modeId);
    if (qoder !== undefined) return qoder;
  }
  return modes.find((mode) => NATIVE_MODES[mode].includes(modeId));
}

export interface PermissionOption {
  readonly optionId: string;
  readonly kind: string;
}

export interface PermissionRequestInfo {
  /** ACP 的工具类型(edit / delete / move / execute / …)。 */
  readonly kind: string | undefined;
  /** 这次调用要改动的路径;不知道就是空。 */
  readonly paths: ReadonlyArray<string>;
  readonly options: ReadonlyArray<PermissionOption>;
}

const MUTATIONS = new Set(["edit", "delete", "move"]);

/** 一次性批准优先;只有"总是批准"可选时也用它(agent 没给别的)。 */
function allowOption(options: ReadonlyArray<PermissionOption>): PermissionOption | undefined {
  return (
    options.find((option) => option.kind === "allow_once") ??
    options.find((option) => option.kind === "allow_always")
  );
}

/** 先取最近的、存在的上级目录的真实路径,再接上不存在的尾巴:新建文件和符号链接指向目录外都能判断。 */
function canonical(path: string): string {
  let head = path;
  let tail = "";
  while (!existsSync(head)) {
    const parent = dirname(head);
    if (parent === head) return path;
    tail = tail === "" ? head.slice(parent.length + 1) : join(head.slice(parent.length + 1), tail);
    head = parent;
  }
  try {
    const real = realpathSync(head);
    return tail === "" ? real : join(real, tail);
  } catch {
    return path;
  }
}

/** 路径在线程的目录里(相对路径按 `cwd` 算;符号链接指到目录外不算)。 */
export function isWithin(cwd: string, path: string): boolean {
  const target = canonical(resolve(cwd, path));
  const relation = relative(canonical(resolve(cwd)), target);
  return relation === "" || (!relation.startsWith("..") && !isAbsolute(relation));
}

/**
 * 客户端对权限请求的处理:返回要自动选的 optionId,或 null(问用户)。
 * - approval-required:一律问。
 * - auto-accept-edits:改文件(edit / delete / move)且所有改动的路径都在线程目录里才批准;路径不明也问。
 * - smart-approve:一律问。分类器在 agent 侧,能自动放行的调用根本不会发请求过来,zulv 收到的已经是
 *   agent 认为有风险的;agent 没有这个原生档(换 agent 等情况)时回退行为也一样安全。
 * - full-access:有批准选项就批准。
 * 切换模式的请求(kind `switch_mode`,如 Claude 退出计划模式的"Ready to code?")一律问用户:
 * 批准它就是批准整份计划,不能替用户做主。
 */
export function autoPermissionOption(
  mode: RuntimeMode,
  request: PermissionRequestInfo,
  cwd: string,
): string | null {
  if (request.kind === "switch_mode") return null;
  const allow = allowOption(request.options);
  if (allow === undefined) return null;
  switch (mode) {
    case "approval-required":
    case "smart-approve":
      return null;
    case "full-access":
      return allow.optionId;
    case "auto-accept-edits":
      return request.kind !== undefined &&
        MUTATIONS.has(request.kind) &&
        request.paths.length > 0 &&
        request.paths.every((path) => isWithin(cwd, path))
        ? allow.optionId
        : null;
  }
}

/** 工具调用涉及的路径:`locations`、diff 内容、常见的参数字段。 */
export function permissionPaths(toolCall: {
  readonly locations?: unknown;
  readonly content?: unknown;
  readonly rawInput?: unknown;
}): string[] {
  const paths = new Set<string>();
  for (const location of Array.isArray(toolCall.locations) ? toolCall.locations : [])
    if (isRecord(location) && typeof location["path"] === "string") paths.add(location["path"]);
  for (const entry of Array.isArray(toolCall.content) ? toolCall.content : [])
    if (isRecord(entry) && entry["type"] === "diff" && typeof entry["path"] === "string")
      paths.add(entry["path"]);
  if (isRecord(toolCall.rawInput))
    for (const key of ["file_path", "filePath", "path"]) {
      const value = toolCall.rawInput[key];
      if (typeof value === "string") paths.add(value);
    }
  return [...paths];
}
