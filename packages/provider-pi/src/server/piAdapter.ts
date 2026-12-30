import { randomUUID } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { QUESTION_SUBMIT_OPTION } from "@zulv/contracts";
import {
  QUESTION_OPTIONS,
  type AdapterEvent,
  type AnswerInfo,
  type CompactionSupport,
  type Modality,
  type ModelCapabilitiesInfo,
  type ModelCatalog,
  type ModelInfo,
  type ModelPricingInfo,
  type PlanModeSupport,
  type ProviderAdapter,
  type ProviderInspection,
  type ProviderSession,
  type QuestionInfo,
  type SessionModelState,
  type SlashCommandInfo,
  type ThinkingLevelInfo,
  type ToolDetailInput,
} from "@zulv/provider-core/server/adapter";
import { PI_MCP_ENV, piMcpEnv } from "./mcpExtension.ts";
import { PiRpcConnection, type PiRecord, type PiSpawnOptions } from "./rpc.ts";

export interface PiAdapterOptions {
  /**
   * 返回要 spawn 的命令;cwd 是线程的工作目录,sessionId 要原样传给 `pi --session-id`。
   * `ephemeral`:一次性会话,不存会话文件、不开工具。`forkFrom`:给了就加 `--fork <它>`(把那个会话复制成 sessionId)。
   */
  readonly spawn: (
    cwd: string,
    sessionId: string,
    ephemeral: boolean,
    forkFrom?: string,
  ) => PiSpawnOptions;
  /** 读 pi 的版本(`pi --version`);读不出来就 null。pi 的 RPC 不报版本,所以由调用方提供。 */
  readonly readVersion?: (cwd: string) => Promise<string | null>;
  /**
   * 给会话接 MCP 用的扩展文件路径(`writePiMcpExtension`);不传就不接 MCP。
   * 只在会话真要接 MCP 时才调用(写文件)。
   */
  readonly mcpExtension?: () => string;
}

const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const num = (value: unknown): number | undefined => (typeof value === "number" ? value : undefined);
/** pi 的 `tokens`(整个会话累计,`input` 不含缓存);缺 `input` 或 `cacheRead` 就算不出命中率。 */
export function piCacheUsage(tokens: PiRecord | undefined) {
  const input = tokens?.["input"];
  const read = tokens?.["cacheRead"];
  const write = tokens?.["cacheWrite"];
  const ok = (value: unknown): value is number =>
    typeof value === "number" && Number.isFinite(value) && value >= 0;
  if (!ok(input) || !ok(read)) return undefined;
  return { input, read, ...(ok(write) ? { write } : {}) };
}
const rec = (value: unknown): PiRecord | undefined =>
  typeof value === "object" && value !== null ? (value as PiRecord) : undefined;

type TurnUsageTokens = Extract<AdapterEvent, { type: "turn.usage" }>["parts"][number]["tokens"];

/**
 * pi 的一份用量(`Usage`:助手消息、工具结果、压缩结果里都有):`input` 不含缓存,`reasoning` 是 `output` 的子集,
 * 和 zulv 的口径一致。缺 `input` / `output` 或有负数、非有限数就算没有(不当 0 记)。
 * `costUsd` 只取 provider 自己报的金额(`cost.totalFromProvider`),pi 按价目表估的不要。
 */
export function piUsage(
  value: unknown,
): { readonly tokens: TurnUsageTokens; readonly costUsd?: number } | undefined {
  const usage = rec(value);
  const ok = (value: unknown): value is number =>
    typeof value === "number" && Number.isFinite(value) && value >= 0;
  const input = usage?.["input"];
  const output = usage?.["output"];
  if (!ok(input) || !ok(output)) return undefined;
  const cacheRead = usage?.["cacheRead"];
  const cacheWrite = usage?.["cacheWrite"];
  const reasoning = usage?.["reasoning"];
  const cost = rec(usage?.["cost"]);
  const total = cost?.["total"];
  return {
    tokens: {
      input,
      cacheRead: ok(cacheRead) ? cacheRead : 0,
      cacheWrite: ok(cacheWrite) ? cacheWrite : 0,
      output,
      reasoning: ok(reasoning) ? Math.min(reasoning, output) : 0,
    },
    ...(cost?.["totalFromProvider"] === true && ok(total) ? { costUsd: total } : {}),
  };
}

/**
 * pi 助手消息(`message_end`)里这一次模型请求的用量(`piUsage`)。模型取消息自己带的 provider 加
 * provider 报的实际模型(`responseModel`,自动路由的 provider 会换成具体模型),没有再用请求的模型;
 * 一个回合里可以换模型、重试,所以按消息算。
 */
export function piMessageUsage(
  message: PiRecord | undefined,
):
  | { readonly model: string | null; readonly tokens: TurnUsageTokens; readonly costUsd?: number }
  | undefined {
  const usage = piUsage(message?.["usage"]);
  if (usage === undefined) return undefined;
  const provider = str(message?.["provider"]);
  const id = str(message?.["responseModel"])?.trim() || str(message?.["model"]);
  return {
    model: provider === undefined || id === undefined ? null : piModelId(provider, id),
    ...usage,
  };
}

const TOOL_KINDS: Record<string, string> = {
  read: "read",
  write: "edit",
  edit: "edit",
  bash: "execute",
  grep: "search",
  find: "search",
  ls: "search",
};

const MAX_TITLE_CHARS = 120;
const clip = (text: string) =>
  text.length > MAX_TITLE_CHARS ? `${text.slice(0, MAX_TITLE_CHARS)}…` : text;

const MAX_MODELS = 512;
const LIST_MODELS_TIMEOUT_MS = 20_000;
const INSPECT_TIMEOUT_MS = 15_000;
/** 压缩要让模型写一份摘要,可能要好几分钟。 */
const COMPACT_TIMEOUT_MS = 10 * 60_000;
/** 读命令列表只是锦上添花,别让开会话等太久。 */
const COMMANDS_TIMEOUT_MS = 5_000;
/** write 之前的文件超过这么大就不读(服务端对这么大的内容也不算 diff)。 */
const MAX_BEFORE_BYTES = 400_000;

/** pi 的模型要 provider 加 id 才唯一;对外统一成 `provider/id`(id 里可以再有斜杠,只按第一个斜杠拆)。 */
export const piModelId = (provider: string, id: string): string => `${provider}/${id}`;

export function splitPiModelId(model: string): { provider: string; modelId: string } | null {
  const slash = model.indexOf("/");
  return slash <= 0 || slash === model.length - 1
    ? null
    : { provider: model.slice(0, slash), modelId: model.slice(slash + 1) };
}

const piModelRef = (value: unknown): string | null => {
  const model = rec(value);
  const provider = str(model?.["provider"]);
  const id = str(model?.["id"]);
  return provider === undefined || id === undefined ? null : piModelId(provider, id);
};

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
const MODALITIES: ReadonlySet<string> = new Set(["text", "image", "audio", "video", "pdf"]);

/**
 * 模型支持的思考强度,规则同 pi-ai 的 `getSupportedThinkingLevels`:不是 reasoning 模型只有 off;
 * `thinkingLevelMap` 里为 null 的档不可选;xhigh / max 只有 map 明确给了字符串才可选。
 */
export function piThinkingLevels(model: unknown): ThinkingLevelInfo[] {
  const entry = rec(model);
  if (entry?.["reasoning"] !== true) return [{ id: "off" }];
  const map = rec(entry["thinkingLevelMap"]);
  return THINKING_LEVELS.filter((level) => {
    const mapped = map?.[level];
    if (mapped === null) return false;
    return level === "xhigh" || level === "max" ? mapped !== undefined : true;
  }).map((id) => ({ id }));
}

const positiveInt = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined;

function piCapabilities(model: unknown): ModelCapabilitiesInfo {
  const entry = rec(model);
  const contextWindow = positiveInt(entry?.["contextWindow"]);
  const maxOutput = positiveInt(entry?.["maxTokens"]);
  const input = Array.isArray(entry?.["input"])
    ? (entry["input"] as unknown[]).filter(
        (item): item is Modality => typeof item === "string" && MODALITIES.has(item),
      )
    : undefined;
  return {
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxOutput === undefined ? {} : { maxOutput }),
    ...(input === undefined || input.length === 0 ? {} : { input }),
    ...(typeof entry?.["reasoning"] === "boolean" ? { reasoning: entry["reasoning"] } : {}),
    ...(typeof entry?.["reasoning"] === "boolean"
      ? { thinkingLevels: piThinkingLevels(model) }
      : {}),
  };
}

const nonNeg = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;

const posNum = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;

const priceTierOf = (input: number, output: number): "low" | "medium" | "high" =>
  input >= 3 || output >= 15 ? "high" : input >= 0.5 || output >= 2.5 ? "medium" : "low";

function piPricing(model: unknown): ModelPricingInfo | undefined {
  const cost = rec(rec(model)?.["cost"]);
  if (cost === undefined) return undefined;
  const input = nonNeg(cost["input"]);
  const output = nonNeg(cost["output"]);
  if (input === undefined || output === undefined || (input === 0 && output === 0))
    return undefined;
  const cacheRead = posNum(cost["cacheRead"]);
  const cacheWrite = posNum(cost["cacheWrite"]);
  return {
    tier: priceTierOf(input, output),
    input,
    ...(cacheRead === undefined ? {} : { cacheRead }),
    ...(cacheWrite === undefined ? {} : { cacheWrite }),
    output,
  };
}

/** `get_available_models` 的响应转成模型列表;`get_state` 里的 model 是当前模型。 */
export function piModelCatalog(available: unknown, state: unknown): ModelCatalog {
  const seen = new Set<string>();
  const models: ModelInfo[] = [];
  const list = rec(available)?.["models"];
  for (const entry of Array.isArray(list) ? list : []) {
    const id = piModelRef(entry);
    if (id === null || seen.has(id)) continue;
    seen.add(id);
    const name = str(rec(entry)?.["name"])?.trim() || str(rec(entry)?.["id"]) || id;
    const capabilities = piCapabilities(entry);
    const pricing = piPricing(entry);
    models.push({
      id,
      name,
      ...(Object.keys(capabilities).length === 0 ? {} : { capabilities }),
      ...(pricing === undefined ? {} : { pricing }),
    });
    if (models.length === MAX_MODELS) break;
  }
  return { models, currentId: piModelRef(rec(state)?.["model"]) };
}

async function switchPiModel(connection: PiRpcConnection, model: string): Promise<void> {
  const target = splitPiModelId(model);
  if (target === null) throw new Error(`Unknown model: ${model}`);
  await connection.request({ type: "set_model", ...target });
}

/** 当前分支上可以从它分叉的用户消息(`get_fork_messages`)的 entry id,按先后;读不到(老版本、超时)是 null。 */
async function piForkMessages(connection: PiRpcConnection): Promise<string[] | null> {
  try {
    const list = rec(
      await connection.request({ type: "get_fork_messages" }, COMMANDS_TIMEOUT_MS),
    )?.["messages"];
    if (!Array.isArray(list)) return null;
    return list.flatMap((entry) => {
      const id = str(rec(entry)?.["entryId"]);
      return id === undefined ? [] : [id];
    });
  } catch {
    return null;
  }
}

/** pi 的 `fork`:从这条用户消息之前另起一个新会话;不认这个 entry、被扩展拦下都算没做到。 */
async function piFork(connection: PiRpcConnection, entryId: string): Promise<boolean> {
  try {
    return rec(await connection.request({ type: "fork", entryId }))?.["cancelled"] !== true;
  } catch {
    return false;
  }
}

export const piToolKind = (toolName: string): string => TOOL_KINDS[toolName] ?? "other";

/** 工具调用在时间线里的标题:bash 显示命令首行,读写类显示路径,其余只显示工具名。 */
export function piToolTitle(toolName: string, args: unknown): string {
  const input = rec(args);
  const command = str(input?.["command"]);
  if (toolName === "bash" && command !== undefined) return clip(`bash: ${command.split("\n")[0]}`);
  const path = str(input?.["path"]) ?? str(input?.["file_path"]);
  return path === undefined ? toolName : clip(`${toolName} ${path}`);
}

/**
 * 还在生成的工具参数(`toolcall_delta` 拼起来的半截 JSON)里已经写出来的 `path` / `command`,用来先把卡片标题
 * 定下来;字符串还没写完也取(取到的部分)。参数很长(写大文件)时只看开头,这两个字段都在前面。
 */
export function piPartialArgs(json: string): Record<string, string> {
  const head = json.slice(0, 4096);
  const out: Record<string, string> = {};
  for (const key of ["path", "file_path", "command"]) {
    const match = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)`).exec(head);
    if (match === null) continue;
    try {
      // 半截的转义(结尾单独一个反斜杠)先去掉再解
      out[key] = JSON.parse(`"${match[1]!.replace(/\\$/, "")}"`) as string;
    } catch {
      // \u 转义只写了一半:这次先不要
    }
  }
  return out;
}

/** 写之前文件的内容:原来没有是 null;读不了或太大(不画 diff)是 undefined。 */
export function readBeforeWrite(cwd: string, path: string): string | null | undefined {
  const absolute = path.startsWith("~/")
    ? join(homedir(), path.slice(2))
    : isAbsolute(path)
      ? path
      : join(cwd, path);
  try {
    const stat = statSync(absolute);
    return stat.isFile() && stat.size <= MAX_BEFORE_BYTES
      ? readFileSync(absolute, "utf8")
      : undefined;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : undefined;
  }
}

/** 消息内容(字符串,或内容块里的文字)拼成一段。 */
export function piContentText(content: unknown): string {
  if (typeof content === "string") return content;
  return (Array.isArray(content) ? content : [])
    .flatMap((block) => {
      const text = str(rec(block)?.["text"]);
      return rec(block)?.["type"] === "text" && text !== undefined ? [text] : [];
    })
    .join("\n");
}

/** pi 工具结果(`result` / `partialResult`)里的文字块。 */
function piResultTexts(result: unknown): string[] {
  const content = rec(result)?.["content"];
  return (Array.isArray(content) ? content : []).flatMap((block) => {
    const text = str(rec(block)?.["text"]);
    return rec(block)?.["type"] === "text" && text !== undefined ? [text] : [];
  });
}

/** pi 工具结果里的图片块(读图片文件、截图、生图扩展的输出);pi 的助手消息里没有图片,图片只会出现在这里。 */
export function piResultImages(
  result: unknown,
): Array<{ readonly mimeType: string; readonly data: string }> {
  const content = rec(result)?.["content"];
  return (Array.isArray(content) ? content : []).flatMap((block) => {
    const data = str(rec(block)?.["data"]);
    const mimeType = str(rec(block)?.["mimeType"]);
    return rec(block)?.["type"] === "image" && data !== undefined && mimeType !== undefined
      ? [{ mimeType, data }]
      : [];
  });
}

/**
 * pi 工具调用的详情:bash 的命令;edit 用 pi 在结果 `details.patch` 里给的整文件 unified diff(行号是真的),
 * 还没有结果(或老版本没给)时按参数算(oldText/newText 只是片段,新版的 `edits` 是多段);
 * write 按参数算,`before` 是写之前文件的内容(读到了才有;null = 原来没有这个文件);其余工具给参数的 JSON。
 * 输出是结果里的文字;读到的图片当前模型不收时补一句说明。
 */
export function piToolDetail(
  toolName: string,
  args: unknown,
  result: unknown,
  before?: string | null,
): ToolDetailInput | undefined {
  const input = rec(args);
  const path = str(input?.["path"]) ?? str(input?.["file_path"]) ?? "";
  const details = rec(rec(result)?.["details"]);
  const diffs: Array<ToolDetailInput["outputs"][number]> = [];
  const patch = str(details?.["patch"]);
  if (toolName === "edit" && patch?.includes("@@")) diffs.push({ type: "patch", path, patch });
  else if (toolName === "edit") {
    const edits = Array.isArray(input?.["edits"]) ? input["edits"] : [input];
    for (const edit of edits) {
      const oldText = str(rec(edit)?.["oldText"]);
      const newText = str(rec(edit)?.["newText"]);
      if (oldText !== undefined && newText !== undefined)
        diffs.push({ type: "diff", path, oldText, newText });
    }
  } else if (toolName === "write") {
    const content = str(input?.["content"]);
    // 原来的内容和写进去的一样:多半是写完才读到的,分不清,还按新文件画
    const oldText = typeof before === "string" && before !== content ? before : null;
    if (content !== undefined) diffs.push({ type: "diff", path, oldText, newText: content });
  }
  const unsupported = str(details?.["imageUnsupportedByModel"]);
  const command =
    toolName === "bash"
      ? str(input?.["command"])
      : diffs.length > 0 || input === undefined || Object.keys(input).length === 0
        ? undefined
        : JSON.stringify(input, null, 2);
  const outputs = [
    ...diffs,
    ...piResultTexts(result).map((text) => ({ type: "text" as const, text })),
    ...(unsupported === undefined
      ? []
      : [
          {
            type: "text" as const,
            text: `The image was not sent to the model: ${unsupported} does not accept images.`,
          },
        ]),
  ];
  if (command === undefined && outputs.length === 0) return undefined;
  return { ...(command === undefined ? {} : { input: command }), outputs };
}

/**
 * `get_commands` 的响应转成斜杠命令:扩展命令、提示词模板和技能(名字是 `skill:xxx`)都用 `/name` 调用。
 * pi 不说收不收参数(模板可以带 `$1`/`$@`),所以都当作收参数。
 */
export function piSlashCommands(data: unknown): SlashCommandInfo[] {
  const list = rec(data)?.["commands"];
  return (Array.isArray(list) ? list : []).flatMap((entry) => {
    const name = str(rec(entry)?.["name"])?.trim().replace(/^\/+/, "");
    if (!name) return [];
    const description = str(rec(entry)?.["description"])?.trim();
    const source = str(rec(entry)?.["source"]);
    const scope = str(rec(rec(entry)?.["sourceInfo"])?.["scope"]);
    return [
      {
        name,
        ...(description ? { description } : {}),
        input: {},
        ...(source === "extension" || source === "prompt" || source === "skill" ? { source } : {}),
        // `temporary`(命令行临时加的)不算用户级也不算项目级
        ...(scope === "user" || scope === "project" ? { scope } : {}),
      },
    ];
  });
}

/** 扩展弹窗翻成的提问请求。 */
export interface PiDialog {
  readonly title: string;
  readonly questions: ReadonlyArray<QuestionInfo>;
  /** 扩展给了超时:pi 自己等这么久(毫秒)就按默认值处理掉,不再等回答。 */
  readonly timeoutMs?: number;
  /** 用户的决定翻成 `extension_ui_response` 的内容(不含 type / id)。 */
  response(optionId: string, answers: ReadonlyArray<AnswerInfo> | undefined): PiRecord;
}

const DIALOG_KEY = "answer";
const CANCELLED = { cancelled: true } as const;

/**
 * 扩展 UI 请求里要等用户回答的弹窗(`select` / `confirm` / `input` / `editor`)翻成一题的提问请求:
 * 跳过 = 取消(扩展拿到 undefined,confirm 拿到 false)。pi 没有权限请求,"要不要执行这条命令"这类检查
 * 都是扩展用这些弹窗做的。不是弹窗(`notify` 等不用回答的)返回 undefined。
 */
export function piDialog(record: PiRecord): PiDialog | undefined {
  const method = str(record["method"]);
  const timeoutMs = positiveInt(record["timeout"]);
  const base = {
    title: str(record["title"])?.trim() || "Question",
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  };
  const answerOf = (optionId: string, answers: ReadonlyArray<AnswerInfo> | undefined) =>
    optionId !== QUESTION_SUBMIT_OPTION
      ? undefined
      : (answers?.find((answer) => answer.key === DIALOG_KEY) ?? { key: DIALOG_KEY, values: [] });
  const single = (options: QuestionInfo["options"], prompt: string | undefined): QuestionInfo => ({
    key: DIALOG_KEY,
    ...(prompt ? { prompt } : {}),
    kind: "single",
    options,
    allowOther: false,
    required: true,
  });
  switch (method) {
    case "select": {
      const labels = (Array.isArray(record["options"]) ? record["options"] : []).filter(
        (option): option is string => typeof option === "string",
      );
      return {
        ...base,
        // 选项可能重名:值用序号
        questions: [
          single(
            labels.map((label, index) => ({ value: String(index), label })),
            undefined,
          ),
        ],
        response(optionId, answers) {
          const picked = answerOf(optionId, answers)?.values[0];
          const label = picked === undefined ? undefined : labels[Number(picked)];
          return label === undefined ? CANCELLED : { value: label };
        },
      };
    }
    case "confirm":
      return {
        ...base,
        questions: [
          single(
            [
              { value: "yes", label: "Yes" },
              { value: "no", label: "No" },
            ],
            str(record["message"])?.trim(),
          ),
        ],
        response(optionId, answers) {
          const picked = answerOf(optionId, answers)?.values[0];
          return picked === undefined ? CANCELLED : { confirmed: picked === "yes" };
        },
      };
    case "input":
    case "editor": {
      const placeholder = method === "input" ? str(record["placeholder"])?.trim() : undefined;
      const prefill = method === "editor" ? str(record["prefill"]) : undefined;
      return {
        ...base,
        questions: [
          {
            key: DIALOG_KEY,
            ...(placeholder ? { prompt: placeholder } : {}),
            kind: "text",
            options: [],
            allowOther: true,
            ...(method === "editor" ? { multiline: true } : {}),
            ...(prefill ? { initialText: prefill } : {}),
          },
        ],
        response(optionId, answers) {
          const answer = answerOf(optionId, answers);
          return answer === undefined ? CANCELLED : { value: answer.other ?? "" };
        },
      };
    }
    default:
      return undefined;
  }
}

/**
 * pi 的 RPC 模式没有权限请求:工具由 pi 直接执行,权限模式管不到它。所以这里声明 `approvals: false`,
 * 界面据此如实告知用户,而不是摆出一个假的"可拒绝"。扩展自己弹的确认框走提问请求(`piDialog`)。
 */
export function createPiAdapter(options: PiAdapterOptions): ProviderAdapter {
  return {
    id: "pi",
    capabilities: { approvals: false, planMode: "none", branching: true },
    async openSession({
      threadId,
      cwd,
      resume,
      model,
      thinkingLevel,
      ephemeral,
      mcpServers,
      branch,
      extras: extrasOf,
    }) {
      // 会话额外的参数和环境变量(插件的技能、hook 扩展);一次性会话不带
      const extras = ephemeral === true ? undefined : await extrasOf?.();
      const from = ephemeral === true ? undefined : branch?.from;
      const before = ephemeral === true ? undefined : branch?.before;
      // 一次性会话不接 MCP;接回的会话每次重起进程都重新注册(注册不落盘)
      const mcp =
        ephemeral !== true && options.mcpExtension !== undefined && mcpServers !== undefined
          ? mcpServers({ stdio: true, http: true, sse: false })
          : [];
      const launch = (sessionId: string, forkFrom?: string) => {
        const spawned = options.spawn(cwd, sessionId, ephemeral === true, forkFrom);
        const base =
          extras === undefined
            ? spawned
            : {
                ...spawned,
                args: [...(spawned.args ?? []), ...(extras.args ?? [])],
                env: { ...spawned.env, ...extras.env },
              };
        return new PiRpcConnection(
          mcp.length === 0
            ? base
            : {
                ...base,
                args: [...(base.args ?? []), "-e", options.mcpExtension!()],
                env: { ...base.env, [PI_MCP_ENV]: piMcpEnv(mcp) },
              },
        );
      };
      // `pi --session-id` 存在就接回,不存在就用这个 id 新建:所以 id 一直用同一个。
      // 分支到新对话:`--fork` 把源会话复制成新线程自己的 id
      let connection = launch(
        from === undefined ? (resume ?? `zulv-${threadId}`) : `zulv-${threadId}`,
        from,
      );
      // 分支做不到(源会话不在了、锚点不认):换一个从没用过的 id 开新会话,不能落回原来那个(它记着要丢的回合)
      let fellBack = false;
      const fresh = async () => {
        fellBack = true;
        connection.close();
        connection = launch(`zulv-${threadId}-${randomUUID().slice(0, 8)}`);
        return connection.request({ type: "get_state" });
      };
      try {
        let state = await connection.request({ type: "get_state" }).catch((error: unknown) => {
          if (from === undefined) throw error;
          return fresh();
        });
        // 没让接回,这个 id 却已经有对话:是此前作废的会话(回退、兜底压缩后重置),不能接着用它
        const stale = rec(state)?.["messageCount"];
        if (resume === undefined && from === undefined && typeof stale === "number" && stale > 0)
          state = await fresh();
        // 截到锚点之前:pi 的 `fork` 从这条用户消息之前另起一个新会话,当前进程随之切过去
        if (before !== undefined && !fellBack && (resume !== undefined || from !== undefined))
          state = (await piFork(connection, before))
            ? await connection.request({ type: "get_state" })
            : await fresh();
        const messages = (state as { messageCount?: unknown } | null)?.messageCount;
        const sessionId = str(rec(state)?.["sessionId"]) ?? resume ?? `zulv-${threadId}`;
        // 分支出来的会话:messageCount 还算着开头的 system 消息,截到第一条之前也不是 0,要看还有没有用户消息
        const branched =
          !fellBack && (from !== undefined || (before !== undefined && resume !== undefined));
        const resumed = branched
          ? ((await piForkMessages(connection))?.length ?? 0) > 0
          : typeof messages === "number" && messages > 0;
        let current = piModelRef(rec(state)?.["model"]);
        if (model !== undefined && current !== model) {
          await switchPiModel(connection, model);
          current = model;
        }
        const session = new PiSession(
          connection,
          sessionId,
          resumed,
          current,
          str(rec(state)?.["thinkingLevel"]) ?? null,
          rec(state)?.["autoCompactionEnabled"] !== false,
          ephemeral !== true,
          cwd,
        );
        await session.refreshThinking(model !== undefined);
        if (ephemeral !== true) await session.refreshCommands();
        if (thinkingLevel !== undefined) await session.setThinkingLevel(thinkingLevel);
        // 接回的会话:先读一次用量
        if (session.resumed) void session.refreshStats();
        return session;
      } catch (error) {
        connection.close();
        throw error;
      }
    },
    async listModels({ cwd }) {
      // 会话文件在第一条消息之后才会写,所以这个一次性的 id 不会留下东西
      const connection = new PiRpcConnection(
        options.spawn(cwd, `zulv-models-${randomUUID()}`, false),
      );
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        connection.close();
      }, LIST_MODELS_TIMEOUT_MS);
      try {
        const [available, state] = await Promise.all([
          connection.request({ type: "get_available_models" }),
          connection.request({ type: "get_state" }),
        ]);
        return piModelCatalog(available, state);
      } catch (error) {
        throw timedOut
          ? new Error(`Listing models timed out after ${LIST_MODELS_TIMEOUT_MS}ms.`)
          : error;
      } finally {
        clearTimeout(timer);
        connection.close();
      }
    },
    async listCommands({ cwd }) {
      const connection = new PiRpcConnection(
        options.spawn(cwd, `zulv-commands-${randomUUID()}`, false),
      );
      try {
        return piSlashCommands(
          await connection.request({ type: "get_commands" }, COMMANDS_TIMEOUT_MS),
        );
      } finally {
        connection.close();
      }
    },
    // 只读模型清单:pi 没有一个模型可用就是没登录(没配 /login 或 API key)。这一步不开会话,后台检查也能用
    async inspect({ cwd }): Promise<ProviderInspection> {
      const connection = new PiRpcConnection(
        options.spawn(cwd, `zulv-inspect-${randomUUID()}`, false),
      );
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        connection.close();
      }, INSPECT_TIMEOUT_MS);
      try {
        const [available, version] = await Promise.all([
          connection.request({ type: "get_available_models" }),
          options.readVersion?.(cwd).catch(() => null) ?? null,
        ]);
        return piModelCatalog(available, null).models.length > 0
          ? { version, auth: "authenticated" }
          : {
              version,
              auth: "unauthenticated",
              message:
                "pi has no usable models. Run `pi` in a terminal and use /login, or configure an API key.",
            };
      } catch (error) {
        throw timedOut ? new Error(`Checking timed out after ${INSPECT_TIMEOUT_MS}ms.`) : error;
      } finally {
        clearTimeout(timer);
        connection.close();
      }
    },
  };
}

type Terminal = "completed" | "interrupted" | "failed";

/** 一个工具调用到目前为止知道的:参数生成中只有 `json`(半截),写完是 `args`。 */
interface ToolState {
  title: string;
  readonly kind: string;
  readonly name: string;
  args: unknown;
  result: unknown;
  json: string;
  /** write 读过原来的内容了;`before` 是读到的(null = 原来没有,undefined = 读不了)。 */
  beforeRead: boolean;
  before: string | null | undefined;
  parentId: string | undefined;
}

class PiSession implements ProviderSession {
  private eventListener: (event: AdapterEvent) => void = () => {};
  private closedListeners: Array<() => void> = [];
  private closedFired = false;
  private readonly exited: Promise<void>;
  private readonly connection: PiRpcConnection;

  private runId: string | null = null;
  private segment = 0;
  private stopRequested = false;
  /** 本回合是 `compact`(不接插话)。 */
  private compactTurn = false;
  /** 本回合见过 prompt 自己的那条用户消息;之后的用户消息是插话。 */
  private promptSeen = false;
  /** pi 接下了、还没送进回合的插话(按先后)。 */
  private pendingSteers: string[] = [];
  /** 当前 assistant 消息里 contentIndex → 本回合内唯一的 nativeKey。 */
  private blocks = new Map<number, string>();
  /** 当前 assistant 消息里 contentIndex → 正在生成参数的工具调用 id。 */
  private toolBlocks = new Map<number, string>();
  private readonly tools = new Map<string, ToolState>();
  private readonly cwd: string;
  private lastStop: { reason: string | undefined; error: string | undefined } = {
    reason: undefined,
    error: undefined,
  };

  readonly nativeSessionId: string;
  readonly resumed: boolean;
  private currentModel: string | null;
  private thinkingCurrent: string | null;
  private thinkingAvailable: ThinkingLevelInfo[] | null = null;
  private readonly autoCompaction: boolean;
  /** 本回合第几次压缩(nativeKey 用);`compacting` 是正在进行的那次。 */
  private compactions = 0;
  private compacting: { key: string; trigger: "manual" | "auto" } | null = null;
  private lastUsage: Extract<AdapterEvent, { type: "context.updated" }> | null = null;
  /** 本回合每个模型(`provider/id`,不知道是 ""):各次模型请求的用量之和。 */
  private turnUsage = new Map<
    string,
    { tokens: { -readonly [K in keyof TurnUsageTokens]: number }; costUsd: number | null }
  >();
  private slashCommands: SlashCommandInfo[] | null = null;
  /** 正在进行的一轮自动重试;`retries` 是本回合第几轮(nativeKey 用)。 */
  private retry: { key: string; maxAttempts: number; error: string } | null = null;
  private retries = 0;
  /** 本回合等用户回答的扩展弹窗,按 nativeKey(`ui:<pi 的请求 id>`)。 */
  private readonly dialogs = new Map<
    string,
    { id: string; dialog: PiDialog; timer: NodeJS.Timeout | undefined }
  >();
  /** 发 `turn.anchor`(一次性会话不发)。 */
  private readonly anchors: boolean;
  /** 本回合发 prompt 之前分支上有几条用户消息(读不到是 null);prompt 那条就是下一条。null = 本回合不用再找了。 */
  private promptsBefore: Promise<number | null> | null = null;

  constructor(
    connection: PiRpcConnection,
    sessionId: string,
    resumed: boolean,
    currentModel: string | null,
    thinkingLevel: string | null,
    autoCompaction = true,
    anchors = false,
    cwd = process.cwd(),
  ) {
    this.connection = connection;
    this.autoCompaction = autoCompaction;
    this.anchors = anchors;
    this.cwd = cwd;
    this.currentModel = currentModel;
    this.thinkingCurrent = thinkingLevel;
    this.nativeSessionId = sessionId;
    this.resumed = resumed;
    this.exited = new Promise((resolve) => {
      connection.onExit(() => {
        this.finishTurn("failed", "Agent process exited.");
        this.fireClosed();
        resolve();
      });
    });
    connection.onEvent((record) => this.handleEvent(record));
  }

  onEvent(listener: (event: AdapterEvent) => void): void {
    this.eventListener = listener;
    if (this.lastUsage !== null) listener(this.lastUsage);
  }

  pid(): number | null {
    return this.connection.pid;
  }

  onClosed(listener: () => void): void {
    if (this.closedFired) listener();
    else this.closedListeners.push(listener);
  }

  startTurn(input: {
    runId: string;
    text: string;
    images?: ReadonlyArray<{ readonly mimeType: string; readonly data: string }>;
  }): void {
    this.beginTurn(input.runId);
    const images = (input.images ?? []).map((image) => ({
      type: "image",
      data: image.data,
      mimeType: image.mimeType,
    }));
    // 紧挨着 prompt 发出去:pi 按顺序处理命令,读到的是 prompt 那条用户消息进会话之前的样子
    if (this.anchors)
      this.promptsBefore = piForkMessages(this.connection).then((list) => list?.length ?? null);
    this.connection
      .request({ type: "prompt", message: input.text, ...(images.length === 0 ? {} : { images }) })
      .then(
        (result) => {
          // 扩展命令(或输入处理器)当场处理掉了这条消息:不会开始新一轮,也就等不到 agent_settled
          if (rec(result)?.["disposition"] === "handled" && this.runId === input.runId)
            this.finishTurn("completed", null);
        },
        (error: unknown) => {
          this.finishTurn("failed", error instanceof Error ? error.message : String(error));
        },
      );
  }

  commands(): ReadonlyArray<SlashCommandInfo> | null {
    return this.slashCommands;
  }

  /** 读 pi 的命令列表(`get_commands`);老版本没有这个命令就保持不知道。 */
  async refreshCommands(): Promise<void> {
    try {
      this.slashCommands = piSlashCommands(
        await this.connection.request({ type: "get_commands" }, COMMANDS_TIMEOUT_MS),
      );
      this.emit({ type: "commands.updated", commands: this.slashCommands });
    } catch {
      // 老版本没有 get_commands
    }
  }

  /**
   * 找这个回合 prompt 那条用户消息的 entry id,发 `turn.anchor`。模型开始回答(这时它肯定已经进了会话)
   * 或回合结束时调一次;读不到(老版本没有 `get_fork_messages`、扩展当场处理掉了没进会话)就不发。
   */
  private captureAnchor(runId: string): void {
    const before = this.promptsBefore;
    if (before === null) return;
    this.promptsBefore = null;
    void (async () => {
      const count = await before;
      if (count === null) return;
      const anchor = (await piForkMessages(this.connection))?.[count];
      if (anchor !== undefined) this.emit({ type: "turn.anchor", runId, anchor });
    })();
  }

  private beginTurn(runId: string): void {
    this.runId = runId;
    this.promptsBefore = null;
    this.compactTurn = false;
    this.promptSeen = false;
    this.pendingSteers = [];
    this.segment = 0;
    this.stopRequested = false;
    this.blocks.clear();
    this.toolBlocks.clear();
    this.tools.clear();
    this.compactions = 0;
    this.compacting = null;
    this.retry = null;
    this.retries = 0;
    this.turnUsage.clear();
    this.lastStop = { reason: undefined, error: undefined };
  }

  /**
   * 记一份用量:模型请求(助手消息)、工具内部调模型(工具结果的 `usage`,不知道是哪个模型)、压缩(用当前模型)。
   * 同一个模型的金额只有每一份都是 provider 报的才算数,缺一份就不报(交给价目表估)。
   */
  private addUsage(
    entry: { model: string | null; tokens: TurnUsageTokens; costUsd?: number } | undefined,
  ): void {
    if (entry === undefined) return;
    const key = entry.model ?? "";
    const sum = this.turnUsage.get(key) ?? {
      tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0 },
      costUsd: 0 as number | null,
    };
    for (const field of ["input", "cacheRead", "cacheWrite", "output", "reasoning"] as const)
      sum.tokens[field] += entry.tokens[field];
    sum.costUsd =
      sum.costUsd === null || entry.costUsd === undefined ? null : sum.costUsd + entry.costUsd;
    this.turnUsage.set(key, sum);
  }

  /** 回合结束前把本回合的用量发出去(按模型拆分);一个 token 也没花就不发。 */
  private emitTurnUsage(runId: string): void {
    const parts = [...this.turnUsage].flatMap(([model, { tokens, costUsd }]) =>
      tokens.input + tokens.cacheRead + tokens.cacheWrite + tokens.output === 0
        ? []
        : [
            {
              tokens,
              ...(model === "" ? {} : { model }),
              ...(costUsd === null ? {} : { costUsd }),
            },
          ],
    );
    this.turnUsage.clear();
    if (parts.length > 0) this.emit({ type: "turn.usage", runId, parts, byModel: true });
  }

  /** 压缩时写摘要花的(结果里的 `usage`):按当前模型记。 */
  private addCompactionUsage(result: PiRecord | undefined): void {
    if (this.runId === null) return;
    const usage = piUsage(result?.["usage"]);
    if (usage !== undefined) this.addUsage({ model: this.currentModel, ...usage });
  }

  compaction(): CompactionSupport {
    return { native: true, instructions: true, automatic: this.autoCompaction };
  }

  /** pi 的 `compact` RPC:进展走 compaction_start/end 事件,响应回来就是压缩完了。 */
  compact(input: { runId: string; instructions?: string }): void {
    this.beginTurn(input.runId);
    this.compactTurn = true;
    const customInstructions = input.instructions?.trim();
    this.connection
      .request(
        { type: "compact", ...(customInstructions ? { customInstructions } : {}) },
        COMPACT_TIMEOUT_MS,
      )
      .then(
        (result) => {
          // 老版本的 pi 可能不发事件:用响应补一条
          if (this.runId === input.runId && this.compactions === 0) {
            this.compactions = 1;
            this.emitCompaction("c:1", "manual", "completed", rec(result));
            this.addCompactionUsage(rec(result));
          }
          this.finishTurn("completed", null);
          void this.refreshStats(num(rec(result)?.["estimatedTokensAfter"]));
        },
        (error: unknown) =>
          this.finishTurn("failed", error instanceof Error ? error.message : String(error)),
      );
  }

  /** 读当前上下文用量(`get_session_stats`);压缩刚完成时 tokens 是 null,用 `fallback`(pi 的估算)。 */
  async refreshStats(fallback?: number): Promise<void> {
    try {
      const stats = rec(await this.connection.request({ type: "get_session_stats" }));
      const usage = rec(stats?.["contextUsage"]);
      const used = num(usage?.["tokens"]) ?? fallback;
      if (used === undefined) return;
      const size = num(usage?.["contextWindow"]);
      const cost = num(stats?.["cost"]);
      const cache = piCacheUsage(rec(stats?.["tokens"]));
      this.lastUsage = {
        type: "context.updated",
        used,
        size: size === undefined || size <= 0 ? null : size,
        ...(cost === undefined ? {} : { cost: { amount: cost, currency: "USD" } }),
        ...(cache === undefined ? {} : { cache }),
      };
      this.emit(this.lastUsage);
    } catch {
      // 老版本没有这个命令,或进程已退出:用量保持未知
    }
  }

  async setContextWindow(): Promise<void> {
    // pi 不能选上下文大小
  }

  async setRuntimeMode(): Promise<void> {
    // pi 的 RPC 模式没有权限请求:工具由 pi 直接执行,没有什么可按模式处理的(能力里声明了 approvals: false)
  }

  async setPlanMode(): Promise<void> {
    // pi 没有计划模式
  }

  planMode(): PlanModeSupport {
    return "none";
  }

  steering(): boolean {
    return true;
  }

  /**
   * pi 的 `steer`:排进 pi 自己的插话队列,当前工具调用跑完、下一次请求模型前送进回合(那时发一条用户消息,
   * 见 `handleEvent`)。老版本不认识这个命令、或被输入处理器当场处理掉了,都算没接。
   */
  async steerTurn(input: {
    runId: string;
    steerId: string;
    text: string;
    images?: ReadonlyArray<{ readonly mimeType: string; readonly data: string }>;
  }): Promise<boolean> {
    if (this.runId !== input.runId || this.compactTurn || this.stopRequested) return false;
    const images = (input.images ?? []).map((image) => ({
      type: "image",
      data: image.data,
      mimeType: image.mimeType,
    }));
    // 先登记:送达的用户消息可能比响应先到
    this.pendingSteers.push(input.steerId);
    const drop = () => {
      this.pendingSteers = this.pendingSteers.filter((id) => id !== input.steerId);
      return false;
    };
    try {
      const result = await this.connection.request({
        type: "steer",
        message: input.text,
        ...(images.length === 0 ? {} : { images }),
      });
      if (rec(result)?.["disposition"] !== "queued") return drop();
    } catch {
      return drop();
    }
    return true;
  }

  /** 回合结束时还没送进去的插话从 pi 的队列里拿掉(否则会跟着下一个 prompt 一起发);zulv 这边它们还在排队。 */
  private dropPendingSteers(): void {
    if (this.pendingSteers.length === 0) return;
    this.pendingSteers = [];
    this.connection.request({ type: "clear_queue" }).catch(() => {
      // 进程已退出
    });
  }

  interruptTurn(): void {
    if (this.runId === null) return;
    this.dropPendingSteers();
    this.stopRequested = true;
    this.connection.request({ type: "abort" }).catch(() => {
      // 进程已退出:turn.terminal 会由 onExit 补发
    });
    // 扩展弹窗没带 abort signal 时,abort 不会结束它,回合就停在那里:跟着把弹窗取消掉
    this.cancelDialogs();
  }

  async setModel(model: string): Promise<void> {
    if (model === this.currentModel) return;
    await switchPiModel(this.connection, model);
    this.currentModel = model;
    await this.refreshThinking(true);
  }

  /** 读当前模型可选的强度;换模型后 pi 会把当前强度夹到新模型支持的范围里,所以也重读一次当前值。拿不到就当不知道。 */
  async refreshThinking(rereadCurrent: boolean): Promise<void> {
    try {
      const [levels, state] = await Promise.all([
        this.connection.request({ type: "get_available_thinking_levels" }),
        rereadCurrent ? this.connection.request({ type: "get_state" }) : null,
      ]);
      const list = rec(levels)?.["levels"];
      if (Array.isArray(list))
        this.thinkingAvailable = list.flatMap((id) => (typeof id === "string" ? [{ id }] : []));
      if (state !== null) this.thinkingCurrent = str(rec(state)?.["thinkingLevel"]) ?? null;
    } catch {
      // 老版本的 pi 没有这个命令:强度保持未知
    }
  }

  async setThinkingLevel(level: string): Promise<void> {
    if (level === this.thinkingCurrent) return;
    if (this.thinkingAvailable?.some((entry) => entry.id === level) !== true) return;
    await this.connection.request({ type: "set_thinking_level", level });
    this.thinkingCurrent = level;
  }

  modelState(): SessionModelState {
    return {
      modelId: this.currentModel,
      thinking:
        this.thinkingAvailable === null
          ? null
          : { current: this.thinkingCurrent, available: this.thinkingAvailable },
    };
  }

  respondToRequest(input: {
    nativeKey: string;
    optionId: string;
    answers?: ReadonlyArray<AnswerInfo>;
  }): void {
    const pending = this.dialogs.get(input.nativeKey);
    // 已经超时、或回合结束时取消掉了
    if (pending === undefined) return;
    this.dialogs.delete(input.nativeKey);
    clearTimeout(pending.timer);
    this.reply(pending.id, pending.dialog.response(input.optionId, input.answers));
  }

  /** 扩展弹窗:回合里的交给用户;回合之外没人能接(不会有卡片),直接取消。 */
  private openDialog(record: PiRecord): void {
    const id = str(record["id"]);
    const dialog = piDialog(record);
    if (id === undefined || dialog === undefined) return;
    const runId = this.runId;
    if (runId === null) return this.reply(id, CANCELLED);
    const nativeKey = `ui:${id}`;
    // pi 到点自己按默认值处理了,不会再告诉我们:卡片同时收掉
    const timer =
      dialog.timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            if (this.dialogs.delete(nativeKey))
              this.emit({ type: "request.closed", runId, nativeKey });
          }, dialog.timeoutMs);
    timer?.unref();
    this.dialogs.set(nativeKey, { id, dialog, timer });
    this.emit({
      type: "request.opened",
      runId,
      nativeKey,
      title: dialog.title,
      options: QUESTION_OPTIONS,
      questions: dialog.questions,
    });
  }

  /** 回合结束:还没回答的弹窗都取消(上层也会把卡片收掉),扩展不会一直挂着。 */
  private cancelDialogs(): void {
    for (const { id, timer } of this.dialogs.values()) {
      clearTimeout(timer);
      this.reply(id, CANCELLED);
    }
    this.dialogs.clear();
  }

  async close(): Promise<void> {
    this.finishTurn("interrupted", null);
    this.connection.close();
    await Promise.race([this.exited, new Promise((resolve) => setTimeout(resolve, 3000).unref())]);
  }

  private emit(event: AdapterEvent): void {
    this.eventListener(event);
  }

  private fireClosed(): void {
    if (this.closedFired) return;
    this.closedFired = true;
    for (const listener of this.closedListeners.splice(0)) listener();
  }

  private finishTurn(status: Terminal, error: string | null, limit?: "output"): void {
    const runId = this.runId;
    if (runId === null) return;
    this.captureAnchor(runId);
    this.runId = null;
    this.dropPendingSteers();
    this.cancelDialogs();
    const interrupted = status === "failed" && this.stopRequested;
    this.emitTurnUsage(runId);
    this.emit({
      type: "turn.terminal",
      runId,
      status: interrupted ? "interrupted" : status,
      error: interrupted ? null : error,
      ...(limit === undefined ? {} : { limit }),
    });
  }

  /**
   * pi 的自动重试(`auto_retry_start` 每次重试前一条,`auto_retry_end` 收尾)。没有 end 就又来 start
   * 是同一轮里的下一次;成功的请求之后才会有新的一轮。
   */
  private handleRetry(record: PiRecord): void {
    const runId = this.runId;
    if (runId === null) return;
    const attempt = positiveInt(record["attempt"]) ?? 1;
    if (record["type"] === "auto_retry_start") {
      const error = str(record["errorMessage"])?.trim() || "Unknown error";
      this.retry ??= { key: `r:${++this.retries}`, maxAttempts: attempt, error };
      this.retry.error = error;
      this.retry.maxAttempts = positiveInt(record["maxAttempts"]) ?? this.retry.maxAttempts;
      const delayMs = nonNeg(record["delayMs"]);
      this.emit({
        type: "retry.updated",
        runId,
        nativeKey: this.retry.key,
        status: "waiting",
        attempt,
        maxAttempts: this.retry.maxAttempts,
        ...(delayMs === undefined ? {} : { delayMs }),
        error,
      });
      return;
    }
    const retry = this.retry;
    if (retry === null) return;
    this.retry = null;
    const success = record["success"] === true;
    this.emit({
      type: "retry.updated",
      runId,
      nativeKey: retry.key,
      status: success ? "succeeded" : this.stopRequested ? "cancelled" : "failed",
      attempt,
      maxAttempts: retry.maxAttempts,
      error:
        success || this.stopRequested
          ? retry.error
          : str(record["finalError"])?.trim() || retry.error,
    });
  }

  private handleEvent(record: PiRecord): void {
    switch (record["type"]) {
      case "message_start": {
        const role = rec(record["message"])?.["role"];
        if (role === "assistant") {
          this.blocks.clear();
          this.toolBlocks.clear();
          if (this.runId !== null) this.captureAnchor(this.runId);
        } else if (role === "user" && this.runId !== null) {
          // 回合里第一条用户消息是 prompt 自己,之后的是按先后送进来的插话
          if (!this.promptSeen) this.promptSeen = true;
          else {
            const steerId = this.pendingSteers.shift();
            if (steerId !== undefined)
              this.emit({ type: "turn.steered", runId: this.runId, steerId });
          }
        }
        return;
      }
      case "message_update":
        return this.handleMessageUpdate(rec(record["assistantMessageEvent"]));
      case "message_end": {
        const message = rec(record["message"]);
        const role = message?.["role"];
        if (role === "assistant") {
          this.lastStop = {
            reason: str(message!["stopReason"]),
            error: str(message!["errorMessage"]),
          };
          if (this.runId !== null) this.addUsage(piMessageUsage(message));
        } else if (role === "toolResult" && this.runId !== null) {
          // 工具内部调模型花的(子 agent 类扩展):不知道是哪个模型
          const usage = piUsage(message!["usage"]);
          if (usage !== undefined) this.addUsage({ model: null, ...usage });
        } else if (role === "custom" && message!["display"] === true && this.runId !== null) {
          // 扩展发给用户看的消息
          this.emit({
            type: "notice.added",
            runId: this.runId,
            text: piContentText(message!["content"]),
          });
        }
        return;
      }
      case "tool_execution_start":
      case "tool_execution_update":
        return this.handleTool(record, "running");
      case "tool_execution_end":
        return this.handleTool(record, record["isError"] === true ? "failed" : "completed");
      case "agent_settled":
        // 自动重试/压缩会让 agent_end 之后还有新一轮;agent_settled 才是回合真正结束
        this.settle(record["aborted"] === true);
        void this.refreshStats();
        return;
      case "compaction_start": {
        if (this.runId === null) return;
        this.compactions += 1;
        const trigger = record["reason"] === "manual" ? "manual" : "auto";
        this.compacting = { key: `c:${this.compactions}`, trigger };
        this.emitCompaction(this.compacting.key, trigger, "running", undefined);
        return;
      }
      case "compaction_end": {
        if (this.runId === null) return;
        const trigger = record["reason"] === "manual" ? "manual" : "auto";
        const key = this.compacting?.key ?? `c:${++this.compactions}`;
        this.compacting = null;
        const result = rec(record["result"]);
        const status =
          result !== undefined ? "completed" : record["aborted"] === true ? "cancelled" : "failed";
        this.emitCompaction(key, trigger, status, result, str(record["errorMessage"]));
        this.addCompactionUsage(result);
        return;
      }
      case "extension_ui_request":
        if (record["method"] === "notify") {
          const text = str(record["message"]);
          if (this.runId !== null && text !== undefined)
            this.emit({ type: "notice.added", runId: this.runId, text });
          return;
        }
        return this.openDialog(record);
      case "extension_error": {
        if (this.runId === null) return;
        const path = str(record["extensionPath"]) ?? "extension";
        const name = path.split(/[\\/]/).at(-1) ?? path;
        const on = str(record["event"]);
        this.emit({
          type: "notice.added",
          runId: this.runId,
          text: `Extension ${name} failed${on === undefined ? "" : ` (${on})`}: ${str(record["error"]) ?? "unknown error"}`,
        });
        return;
      }
      case "thinking_level_changed": {
        // 扩展或 pi 自己改了强度(换模型时被夹到新模型支持的范围):之后的回合按新的记
        const level = str(record["level"]);
        if (level !== undefined) this.thinkingCurrent = level;
        return;
      }
      case "session_info_changed": {
        const name = str(record["name"])?.trim();
        if (name) this.emit({ type: "title.updated", text: name });
        return;
      }
      case "auto_retry_start":
      case "auto_retry_end":
        return this.handleRetry(record);
      default:
        return;
    }
  }

  private emitCompaction(
    nativeKey: string,
    trigger: "manual" | "auto",
    status: "running" | "completed" | "failed" | "cancelled",
    result: PiRecord | undefined,
    error?: string,
  ): void {
    const runId = this.runId;
    if (runId === null) return;
    const summary = str(result?.["summary"])?.trim();
    const tokensBefore = num(result?.["tokensBefore"]);
    const tokensAfter = num(result?.["estimatedTokensAfter"]);
    this.emit({
      type: "compaction.updated",
      runId,
      nativeKey,
      status,
      trigger,
      ...(summary ? { summary } : {}),
      ...(tokensBefore === undefined ? {} : { tokensBefore }),
      ...(tokensAfter === undefined ? {} : { tokensAfter }),
      ...(error === undefined ? {} : { error }),
    });
  }

  private settle(aborted: boolean): void {
    if (aborted || this.lastStop.reason === "aborted") return this.finishTurn("interrupted", null);
    if (this.lastStop.reason === "error")
      return this.finishTurn("failed", this.lastStop.error ?? "pi reported a model error.");
    // 最后一次请求写到输出上限被截断:pi 不会接着写,回合照常结束
    this.finishTurn("completed", null, this.lastStop.reason === "length" ? "output" : undefined);
  }

  private reply(id: string, response: PiRecord): void {
    try {
      this.connection.send({ type: "extension_ui_response", id, ...response });
    } catch {
      // 连接已关闭
    }
  }

  private handleMessageUpdate(update: PiRecord | undefined): void {
    const runId = this.runId;
    if (runId === null || update === undefined) return;
    const type = str(update["type"]);
    const index = num(update["contentIndex"]) ?? 0;
    const kind = type?.startsWith("thinking") ? "r" : "a";
    switch (type) {
      case "text_start":
      case "thinking_start":
        this.segment += 1;
        this.blocks.set(index, `${kind}:${this.segment}`);
        return;
      case "text_delta":
      case "thinking_delta": {
        const text = str(update["delta"]);
        if (text === undefined) return;
        let key = this.blocks.get(index);
        if (key === undefined) {
          this.segment += 1;
          key = `${kind}:${this.segment}`;
          this.blocks.set(index, key);
        }
        this.emit({
          type: "item.delta",
          runId,
          nativeKey: key,
          itemType: kind === "a" ? "assistant_message" : "reasoning",
          text,
        });
        return;
      }
      case "toolcall_start":
      case "toolcall_delta":
      case "toolcall_end":
        return this.handleToolCallStream(type, index, update);
      default:
        return;
    }
  }

  private toolOf(id: string, name: string): ToolState {
    let tool = this.tools.get(id);
    if (tool === undefined) {
      tool = {
        title: name,
        kind: piToolKind(name),
        name,
        args: undefined,
        result: undefined,
        json: "",
        beforeRead: false,
        before: undefined,
        parentId: undefined,
      };
      this.tools.set(id, tool);
    }
    return tool;
  }

  /** 拿到完整参数:定标题;write 趁还没执行读一下原来的内容(只读一次)。 */
  private setToolArgs(tool: ToolState, args: unknown): void {
    if (args === undefined) return;
    tool.args = args;
    tool.title = piToolTitle(tool.name, args);
    const path = str(rec(args)?.["path"]) ?? str(rec(args)?.["file_path"]);
    if (tool.name === "write" && !tool.beforeRead && path !== undefined) {
      tool.beforeRead = true;
      tool.before = readBeforeWrite(this.cwd, path);
    }
  }

  private emitTool(
    id: string,
    tool: ToolState,
    status: "running" | "completed" | "failed",
    durationMs?: number,
  ): void {
    const runId = this.runId;
    if (runId === null) return;
    const detail =
      tool.args === undefined
        ? undefined
        : piToolDetail(tool.name, tool.args, tool.result, tool.before);
    this.emit({
      type: "item.updated",
      runId,
      nativeKey: `t:${id}`,
      item: {
        type: "tool_call",
        status,
        text: tool.title,
        tool: {
          kind: tool.kind,
          nativeId: id,
          ...(tool.parentId === undefined ? {} : { parentId: tool.parentId }),
        },
        ...(detail === undefined ? {} : { detail }),
        ...(durationMs === undefined ? {} : { durationMs }),
      },
    });
  }

  /**
   * 模型还在生成工具参数时(`toolcall_start` / `_delta` / `_end`)卡片就先出来:开头只有工具名,
   * 写出 path / command 后换成正式标题,参数写完就有详情(write 的内容、edit 的改动),之后执行事件接着更新同一张卡片。
   */
  private handleToolCallStream(type: string, index: number, update: PiRecord): void {
    if (type === "toolcall_start") {
      const id = str(update["id"]);
      if (id === undefined) return;
      this.toolBlocks.set(index, id);
      return this.emitTool(id, this.toolOf(id, str(update["toolName"]) ?? "tool"), "running");
    }
    if (type === "toolcall_delta") {
      const id = this.toolBlocks.get(index);
      const tool = id === undefined ? undefined : this.tools.get(id);
      const delta = str(update["delta"]);
      if (id === undefined || tool === undefined || delta === undefined || tool.args !== undefined)
        return;
      // 标题要的字段都在参数开头:写到后面(大文件的内容)就不再看了
      if (tool.json.length > 4096) return;
      tool.json += delta;
      const title = piToolTitle(tool.name, piPartialArgs(tool.json));
      if (title === tool.title) return;
      tool.title = title;
      return this.emitTool(id, tool, "running");
    }
    const call = rec(update["toolCall"]);
    const id = str(call?.["id"]) ?? this.toolBlocks.get(index);
    if (id === undefined) return;
    const tool = this.toolOf(id, str(call?.["name"]) ?? "tool");
    this.setToolArgs(tool, call?.["arguments"]);
    this.emitTool(id, tool, "running");
  }

  private handleTool(record: PiRecord, status: "running" | "completed" | "failed"): void {
    const runId = this.runId;
    const id = str(record["toolCallId"]);
    if (runId === null || id === undefined) return;
    const tool = this.toolOf(id, str(record["toolName"]) ?? "tool");
    if (tool.args === undefined) this.setToolArgs(tool, record["args"]);
    // codemode 之类的工具在脚本里调的其它工具:挂在发起它的那个调用下面
    tool.parentId ??= str(record["parentToolCallId"]);
    // 进行中的是 partialResult(到目前为止的输出),结束时是 result
    const result = record["result"] ?? record["partialResult"];
    if (result !== undefined) tool.result = result;
    this.emitTool(
      id,
      tool,
      status,
      status === "running" ? undefined : nonNeg(record["durationMs"]),
    );
    // 工具返回的图片:结束时才有完整结果,每张单独一条,前后的文字各自成段
    if (status !== "running")
      piResultImages(result).forEach((image, index) => {
        this.segment += 1;
        this.emit({
          type: "item.image",
          runId,
          nativeKey: `i:${this.segment}:${index}`,
          mimeType: image.mimeType,
          data: image.data,
        });
      });
  }
}
