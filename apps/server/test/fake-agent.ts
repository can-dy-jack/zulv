import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

// 不花钱的 ACP agent。按提示词里的关键字触发场景:
//   think  先发几块 agent_thought_chunk 再发正文
//   write  请求权限后写 a.txt(批准则 completed,拒绝则 failed)
//   edit   在 cwd 里改 existing.txt、建 created.txt 和 ignored.log、删 delete-me.txt
//   hang   收到 session/cancel 也不结束
//   crash  流式到一半 process.exit(1)
//   long   连续输出几千块
//   showcase  演示时间线:思考、几次工具调用(读文件/搜索/跑命令/改文件)、中间一句话,再流式输出一段带标题/列表/代码/表格的 Markdown
//   mcp-tools / mcp-threads / mcp-send  通过收到的 mcpServers 调用 ADE 的 MCP(列工具 / list_threads / send_message),把结果当作回复
//   mcp-call <工具名> <JSON 参数>       调用任意一个 MCP 工具(手动测内置浏览器之类),图片内容只回报大小
//   mcp-list  回报收到的 mcpServers 的名字和传输方式(stdio 没有 type)
// 模型:session/new 的响应里带 category 为 model 的配置项(fake-fast 默认、fake-smart),回复前缀里带当前模型(非默认时);
//   session/set_config_option 切换,收到不认识的值报错;--legacy-models 改用旧的 `models` 状态加 session/set_model;--no-models 什么都不声明。
//   --late-models 模拟 kiro-cli 3.14 模型列表还没拉到时:session/new 的响应只有别的配置项,50ms 后才用 config_option_update
//   补上 model 配置项;session/set_model 报 -32603(它的 SDK 不认这个方法)。
// 思考强度:--effort 时 session/new 的响应里多一个 category 为 thought_level 的配置项(id 为 effort,可选值随模型变:
//   fake-fast 是 low/high,fake-smart 是 low/medium/high/max;默认 low),回复前缀里带当前强度(非 low 时 `{high}`)。
// 上下文大小:--context 时 session/new 的响应里多一个 category 为 model_config 的 select(id 为 context_size,200k / 1m,默认 200k)。
// demo 模型:--zulv-models(dev 的 demo Provider 用)时模型换成 zulv-mercury-1(默认)和 zulv-venus-1,隐含 --effort 和
//   --context:强度 low/medium/high(默认 medium),上下文 256k/512k/1m(默认 256k),另有 category 为 speed 的
//   Standard / Fast 配置项,开着 fast 时回复前缀里带 `<fast>`。
// 回传图片:提示词里有 draw 时,回复文字中间夹一张 PNG(image 块),前后的文字各自成段。
// 图片:--images 时 initialize 声明 promptCapabilities.image,回复前缀里带收到的图片数(`<img:2>`);不带该参数就不声明。
// 权限模式:--modes 时 session/new 的响应里带 `modes`(default 默认、acceptEdits、bypassPermissions),session/set_mode 切换,
//   收到不认识的模式报错;回复前缀里带当前模式(非 default 时 `<mode:x>`)。write 场景的权限请求带 locations(写的文件路径)。
//   --smart-approve(隐含 --modes)模式里再多一个 smart-approve,模拟 Mistral Vibe 的分类器审批档。
// 计划模式:--plan 时(隐含 --modes)模式里多一个 plan,模拟 Claude 的流程:在 plan 模式下回复完先发一个 kind 为
//   switch_mode 的工具调用(rawInput.plan 是计划正文),再发权限请求(exit-plan-accept-edits / exit-plan-default /
//   reject "No, keep planning");批准就切到对应模式(acceptEdits / default)并发 current_mode_update,拒绝则留在
//   plan。提示词里带 noexit 时不发退出请求(模拟 Codex 这种把计划写在回复里的)。
// 子 agent:--subagents 时,提示词带 subagent 就模拟 Claude 派出子 agent:一个 `_meta.claudeCode.toolName` 为 Agent 的
//   工具调用,里面两个带 `parentToolUseId` 的子调用,再结束;提示词带 bgproc 时起一个 `sh -c 'sleep 600'` 子进程
//   (演示对话详情里"agent 启动的进程",会话关掉时随 agent 一起结束)。
// 待办清单:--plan-entries 时每次回复发三次 plan 更新(第一项进行中 → 第二项进行中 → 全部完成)。
// 提问:--ask 时,客户端声明了 elicitation.form,提示词里带 askme(两题:单选带"其他"、多选)或 askone(一题)就在回复后
//   发 elicitation/create(表单,字段形状和 Claude 的 AskUserQuestion 一样:question_<n>、question_<n>_custom),
//   再把收到的结果以 `ANSWER:<json>` 回成一段话;cancel 结束回合。带 askasync 时模拟 Codex 的异步提问:发一个
//   `_meta.codex.delivery: "async"` 的 elicitation/create 不等回答就结束回合,之后的提示词带 asyncanswer 时回 `ASYNC:<json>`。
// 自发回合:--autonomous 时模拟 Codex:每个回合前后发 session_info_update(_meta.codex.threadStatus 为 active / idle,
//   idle 在 prompt 的响应之前);提示词里带 goal 时,响应之后 agent 自己再续两个回合(`auto turn 1`、`auto turn 2`,回合之间
//   idle 和 active 紧挨着),带 slow 时每回合更长;收到 session/cancel 就停止续轮并发 idle。
// Ultracode:--ultracode 时模拟 Claude Code:fake-smart 多一档 xhigh,公布 /effort 命令(参数提示里写着 ultracode),
//   收到 `/effort ultracode on|off` 就开关(回一句话,不算回合内容),开着时回复前缀里带 `<ultracode>`;
//   改强度或换模型会把它关掉。
// 目标:`_session/goal` 照 claude-agent-acp 0.120.1 先回一句 "Goal <action>" 再返回;--goal-fail 时报错。
//   `--goal=claude|codex` 只给适配器配置用(见 helpers.ts);--goal-command 在命令列表里报 `goal`。
// 回合用量:--turn-usage 时每个 prompt 的响应里带 codex-acp 形状的 `usage`(603 输入、72448 缓存读、492 输出、324 思考)
//   和 `_meta.quota.model_usage`(模型名 fake-model)。
//   --turn-usage-opencode / --turn-usage-grok 模拟 opencode / grok 实测的形状(口径见 acpAdapter 的 turnUsage)。
//   --turn-usage-vibe 模拟 vibe-acp 3.2.3 实测的形状:回合增量、输入含缓存读、没有模型名和思考字段。
//   --turn-usage-fx 模拟 fx 0.0.21 实测的形状:一回合两次模型请求的合计、输入含缓存读、思考是输出的子集。
//   --turn-usage-models 模拟 claude-agent-acp:`usage` 只有主循环(1000 输入、4000 缓存读、200 缓存写、300 输出),
//   `_meta.quota.model_usage` 按模型拆成两项(claude-sonnet-5[1m] 主模型,claude-haiku-4-5 子 agent),总数比 `usage` 多。
//   --turn-usage-deepseek 模拟 deepseek-acp 0.14.0:合计 `usage`(ACP 字段名)+ `_meta.quota`(codex-acp 形状,
//   缓存写字段叫 cacheWriteInputTokens),按模型拆分一项(deepseek-v4-pro),思考是输出的子集。
// 点数:--kiro-credits 时模拟 kiro-cli 3.14.0 实测:每个回合在 prompt 响应之前发 `session_info_update`,
//   `_meta.kiro` 先是 `kind: "turn_completion"`(promptTurnSummaries 一项,0.1 credits),再是 `kind: "session_usage"`
//   (会话累计);另外发一条 `replay: true` 的旧回合完成(要被忽略)。
//   --qoder-credits 时模拟 Qoder CLI 1.2.4 实测:prompt 响应的 `_meta.quota` 带会话累计的 `total_credits`
//   (每回合涨 0.25)和 `credits_by_model`,token 数全是 0。
// 上下文构成:--context-markdown 时模拟 Claude Code 的本地命令:收到 "/context" 回一段 Markdown(Tokens 一行加分类表格),
//   不算回合内容、不涨用量。
// 命令行参数:--mcp-http 声明支持 HTTP 的 MCP;--no-load 不声明 loadSession;--fail-load 声明了但 session/load 报错;
//   --auth-required 没登录:session/new 报 -32000(auth_required),initialize 里带 authMethods;
//   --no-init 不回应 initialize(模拟起不来)。initialize 总是带 agentInfo(版本 9.9.9)。
// 登录(测试应用内登录):设了 FAKE_AUTH_FILE,"已登录"= 这个文件存在或设了 FAKE_TOKEN,没登录时 session/new 报 -32000;
//   FAKE_AUTH_ERROR_DATA 让没登录的 session/new 回 -32603 + data.details 而不是 -32000;
//   FAKE_AUTH_STDERR_LINK 让 authenticate 先在 stderr 上打印这个登录链接并停 1.2 秒;
//   FAKE_AUTH_METHODS 是 initialize 里的 authMethods(JSON);authenticate 写文件(FAKE_AUTH_ELICIT 时先发 elicitation/create
//   要用户同意打开链接,拒绝则报错;FAKE_AUTH_FAIL 直接报错);FAKE_AUTH_LOGOUT 声明并支持 logout。
//   --auth-status=authenticated|unauthenticated|unknown 声明 auth.status 并实现 auth/status(authenticated 时带一个账号
//   "Fake account"/"FAKE_ACCOUNT"),不管 session/new 的登录判断,模拟"没登录也建得起会话"的 agent。
//   --login-terminal 不说 ACP:打印提示,读一行(fail 退出 1),写文件后退出 0,模拟终端登录命令。
// 接回旧会话(session/load)后,回复前缀变成 "echo[resumed]:"。
// 上下文:每个会话建好后发 available_commands_update(--compact 时列出 compact,带参数;
//   --commands 时另有 showcase(不收参数,内容里带 showcase 所以会演示时间线)和 review(收参数));
//   --usage 时每次回复后、接回会话后发 usage_update(used 随对话字数涨,size 取上下文大小,默认 200k)。
//   --compact 时收到 "/compact [说明]":客户端声明了 session.compaction 就发 compaction_update(带摘要),否则说一句
//   "Compacting completed.";之后 used 降到很小。
//   收到 zulv 的兜底压缩要求("Context compaction:" 开头)时只回一段摘要,不触发任何场景。

const authFile = process.env.FAKE_AUTH_FILE;

if (process.argv.includes("--login-terminal")) {
  process.stdout.write("Fake login: press enter\n");
  const answer = await new Promise<string>((resolve) =>
    createInterface({ input: process.stdin }).once("line", resolve),
  );
  if (answer.trim() === "fail") process.exit(1);
  if (authFile !== undefined) writeFileSync(authFile, "signed in\n");
  process.stdout.write("done\n");
  process.exit(0);
}

interface RpcMessage {
  readonly id?: number;
  readonly method?: string;
  readonly params?: Record<string, any>;
  readonly result?: any;
}

const send = (message: unknown) => process.stdout.write(`${JSON.stringify(message)}\n`);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let nextId = 1000;
const pending = new Map<number, (result: any) => void>();
let cancelled = false;
let cwd = process.cwd();
let resumed = false;
const mcpHttp = process.argv.includes("--mcp-http");
let mcpServers: Array<{ url: string; headers: Array<{ name: string; value: string }> }> = [];

async function callMcp(method: string, params: unknown) {
  const server = mcpServers[0];
  if (server === undefined) return "no mcp server was given";
  const response = await fetch(server.url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...Object.fromEntries(server.headers.map((h) => [h.name, h.value])),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return `${response.status} ${await response.text()}`;
}
const noLoad = process.argv.includes("--no-load");
const authRequired = process.argv.includes("--auth-required");
const signedIn = (): boolean =>
  authFile === undefined
    ? !authRequired
    : existsSync(authFile) || process.env.FAKE_TOKEN !== undefined;
const authStatusFlag = process.argv
  .find((arg) => arg.startsWith("--auth-status="))
  ?.slice("--auth-status=".length);
const noInit = process.argv.includes("--no-init");
const noModels = process.argv.includes("--no-models");
const legacyModels = process.argv.includes("--legacy-models");
const lateModels = process.argv.includes("--late-models");
const zulvFlag = process.argv.includes("--zulv-models");
const MODELS: Array<{ value: string; name: string; description?: string }> = zulvFlag
  ? [
      { value: "zulv-mercury-1", name: "zulv-mercury-1" },
      { value: "zulv-venus-1", name: "zulv-venus-1" },
    ]
  : [
      { value: "fake-fast", name: "Fake Fast", description: "cheap" },
      { value: "fake-smart", name: "Fake Smart" },
    ];
const planFlag = process.argv.includes("--plan");
const planEntriesFlag = process.argv.includes("--plan-entries");
const subagentsFlag = process.argv.includes("--subagents");
const askFlag = process.argv.includes("--ask");
let clientForms = false;
let asyncAnswer: unknown = null;
const smartApproveFlag = process.argv.includes("--smart-approve");
const modesFlag = process.argv.includes("--modes") || planFlag || smartApproveFlag;
const MODE_IDS = [
  "default",
  "acceptEdits",
  "bypassPermissions",
  ...(planFlag ? ["plan"] : []),
  ...(smartApproveFlag ? ["smart-approve"] : []),
];
const FAKE_PLAN = "# Fake plan\n\n1. Read the code\n2. Change it";
const TODOS = ["Read the code", "Change it", "Run the tests"];
const todoUpdate = (sessionId: string, step: number) =>
  update(sessionId, {
    sessionUpdate: "plan",
    entries: TODOS.map((content, index) => ({
      content,
      priority: index === 0 ? "high" : "medium",
      status: index < step ? "completed" : index === step ? "in_progress" : "pending",
    })),
  });
let mode = "default";
const modeSetup = () =>
  modesFlag
    ? {
        modes: {
          currentModeId: mode,
          availableModes: MODE_IDS.map((id) => ({ id, name: id })),
        },
      }
    : {};
const effortFlag = zulvFlag || process.argv.includes("--effort");
const contextFlag = zulvFlag || process.argv.includes("--context");
const usageFlag = process.argv.includes("--usage");
const turnUsageFlag = process.argv.includes("--turn-usage");
const turnUsageModelsFlag = process.argv.includes("--turn-usage-models");
const turnUsageOpencodeFlag = process.argv.includes("--turn-usage-opencode");
const turnUsageGrokFlag = process.argv.includes("--turn-usage-grok");
const turnUsageVibeFlag = process.argv.includes("--turn-usage-vibe");
const turnUsageFxFlag = process.argv.includes("--turn-usage-fx");
const turnUsageDeepseekFlag = process.argv.includes("--turn-usage-deepseek");
const compactFlag = process.argv.includes("--compact");
const kiroCreditsFlag = process.argv.includes("--kiro-credits");
let kiroSessionCredits = 0;
const qoderCreditsFlag = process.argv.includes("--qoder-credits");
let qoderSessionCredits = 0;
const CONTEXT_SIZES: Record<string, number> = zulvFlag
  ? { "256k": 256_000, "512k": 512_000, "1m": 1_000_000 }
  : { "200k": 200_000, "1m": 1_000_000 };
let contextSize = Object.keys(CONTEXT_SIZES)[0]!;
let contextUsed = 0;
let clientCompaction = false;
const contextTokens = () => CONTEXT_SIZES[contextSize]!;
const contextOption = () => ({
  id: "context_size",
  name: "Context Size",
  category: "model_config",
  type: "select",
  currentValue: contextSize,
  options: Object.keys(CONTEXT_SIZES).map((value) => ({ value, name: value.toUpperCase() })),
});
let speed = "standard";
const speedOption = () => ({
  id: "speed",
  name: "Speed",
  category: "speed",
  type: "select",
  currentValue: speed,
  options: [
    { value: "standard", name: "Standard" },
    { value: "fast", name: "Fast" },
  ],
});
const PNG_BASE64 = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4,
]).toString("base64");
const ultracodeFlag = process.argv.includes("--ultracode");
const EFFORTS: Record<string, string[]> = zulvFlag
  ? Object.fromEntries(MODELS.map(({ value }) => [value, ["low", "medium", "high"]]))
  : {
      "fake-fast": ["low", "high"],
      "fake-smart": ultracodeFlag
        ? ["low", "medium", "high", "xhigh", "max"]
        : ["low", "medium", "high", "max"],
    };
const DEFAULT_EFFORT = zulvFlag ? "medium" : "low";
let ultracodeOn = false;
let model = MODELS[0]!.value;
let effort = DEFAULT_EFFORT;
const effortOption = () => ({
  id: "effort",
  name: "Effort",
  category: "thought_level",
  type: "select",
  currentValue: effort,
  options: (EFFORTS[model] ?? []).map((value) => ({
    value,
    name: zulvFlag ? value[0]!.toUpperCase() + value.slice(1) : value.toUpperCase(),
  })),
});
const modelSetup = () =>
  noModels
    ? {}
    : legacyModels
      ? {
          models: {
            currentModelId: model,
            availableModels: MODELS.map(({ value, name, description }) => ({
              modelId: value,
              name,
              ...(description === undefined ? {} : { description }),
            })),
          },
        }
      : {
          configOptions: [
            {
              id: "model",
              name: "Model",
              category: "model",
              type: "select",
              currentValue: model,
              options: MODELS,
            },
            ...(effortFlag ? [effortOption()] : []),
            ...(contextFlag ? [contextOption()] : []),
            ...(zulvFlag ? [speedOption()] : []),
          ],
        };
/** --late-models 时 session/new 响应里唯一的配置项(和 model 无关,像 kiro 的 memoryReflection)。 */
const LATE_OTHER_OPTION = {
  id: "memory",
  name: "Memory",
  category: null,
  type: "select",
  currentValue: "off",
  options: [
    { value: "on", name: "On" },
    { value: "off", name: "Off" },
  ],
};
const failLoad = process.argv.includes("--fail-load");

const update = (sessionId: string, value: unknown) =>
  send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: value } });
const message = (sessionId: string, text: string) => {
  reported = true;
  update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
};
// 会话游标(原生分支):--cursors=DIR 时模拟 claude-agent-acp:会话 id 随机,用户消息存在 DIR/<id>.json(uuid + 原文)。
//   客户端声明了 session.cursors 时,收下 prompt(不是 `/` 命令)就先发这条之前的游标 `before:<uuid>`(这个进程里报过东西、
//   会话里已有消息才发,声明了 session.rewind 还带 rewind),回合末尾在响应之前发对话末尾的游标 `after:<uuid>`(只能 fork);
//   session/load 回放历史(每条之前一个游标);session/rewind 原地截掉游标那条及之后(没声明 rewind、或 --no-rewind 时报
//   方法不存在,模拟 0.118 之前);session/fork 复制(带 cursorId 复制到它之前),uuid 全换新的(和 Claude 的 SDK 一样),
//   开出来的会话不回放(报过东西之前不给游标)。提示词带 history 时回复会话里这条之前的用户消息(`history: a | b`,
//   交接进来的只取 "User message:" 之后那段,这条本身带交接写 `history[handoff]:`)。
const cursorsDir = process.argv.find((arg) => arg.startsWith("--cursors="))?.slice(10);
const noRewind = process.argv.includes("--no-rewind");
let clientCursors = false;
let clientRewind = false;
let reported = false;
/** 当前回合那条 prompt 的 uuid(回合末尾的游标用)。 */
let promptUuid: string | null = null;
type Entry = { uuid: string; text: string };
const historyFile = (sessionId: string) => join(cursorsDir ?? "", `${sessionId}.json`);
const readHistory = (sessionId: string): Entry[] | null =>
  existsSync(historyFile(sessionId))
    ? (JSON.parse(readFileSync(historyFile(sessionId), "utf8")) as Entry[])
    : null;
const writeHistory = (sessionId: string, entries: Entry[]) =>
  writeFileSync(historyFile(sessionId), JSON.stringify(entries));
const cursor = (sessionId: string, cursorId: string, rewindable: boolean) => {
  if (!clientCursors) return;
  const rewind = rewindable && clientRewind && !noRewind;
  update(sessionId, {
    sessionUpdate: "cursor_update",
    cursorId,
    capabilities: { fork: {}, ...(rewind ? { rewind: {} } : {}) },
  });
};
/** 游标之前的那段历史;认不出的游标是 null。 */
const cutAt = (entries: Entry[], cursorId: string): Entry[] | null => {
  const before = entries.findIndex((entry) => `before:${entry.uuid}` === cursorId);
  if (before > 0) return entries.slice(0, before);
  const after = entries.findIndex((entry) => `after:${entry.uuid}` === cursorId);
  return after >= 0 ? entries.slice(0, after + 1) : null;
};
const rpcError = (id: number | undefined, code: number, text: string) =>
  send({ jsonrpc: "2.0", id, error: { code, message: text } });
const thought = (sessionId: string, text: string) => {
  reported = true;
  update(sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text } });
};
const autonomousFlag = process.argv.includes("--autonomous");
// 插话:--steering 时 initialize 声明 `_meta.steering.supported`,实现 `_session/steering`:有 prompt 在跑时回
// injected,正文写完后回复 "steered: <内容>";没有就回 promptRequired。提示词带 wait 时正文写完最多等 3 秒插话。
const steeringFlag = process.argv.includes("--steering");
let promptRunning = false;
const steers: string[] = [];
let lastPrompt = "";
const threadStatus = (sessionId: string, type: "active" | "idle") =>
  update(sessionId, {
    sessionUpdate: "session_info_update",
    _meta: { codex: { threadStatus: { type, activeFlags: [] } } },
  });
async function autonomousTurns(sessionId: string, slow: boolean) {
  cancelled = false;
  for (let turn = 1; turn <= 2; turn += 1) {
    threadStatus(sessionId, "active");
    const words = slow
      ? Array.from({ length: 12 }, (_, index) => `auto turn ${turn} part ${index}`)
      : [`auto turn ${turn}`];
    for (const word of words) {
      if (cancelled) break;
      message(sessionId, `${word} `);
      await sleep(slow ? 100 : 20);
    }
    threadStatus(sessionId, "idle");
    if (cancelled) return;
  }
}
const finish = (id: number, stopReason: string) => {
  promptRunning = false;
  if (promptUuid !== null && reported) cursor(currentSession, `after:${promptUuid}`, false);
  promptUuid = null;
  if (usageFlag) reportUsage(currentSession);
  if (autonomousFlag) threadStatus(currentSession, "idle");
  if (kiroCreditsFlag) {
    kiroSessionCredits += 0.1;
    const credit = (usage: number) => ({ unit: "credit", unitPlural: "credits", usage });
    update(currentSession, {
      sessionUpdate: "session_info_update",
      _meta: { kiro: { kind: "turn_completion", replay: true, promptTurnSummaries: [credit(5)] } },
    });
    update(currentSession, {
      sessionUpdate: "session_info_update",
      _meta: {
        kiro: {
          kind: "turn_completion",
          status: "success",
          elapsedTime: 1200,
          promptTurnSummaries: [{ ...credit(0.1), usedTools: ["read_file"] }],
        },
      },
    });
    update(currentSession, {
      sessionUpdate: "session_info_update",
      _meta: { kiro: { kind: "session_usage", credits: [credit(kiroSessionCredits)] } },
    });
  }
  if (qoderCreditsFlag) qoderSessionCredits += 0.25;
  const qoderZero = {
    input_tokens: 0,
    output_tokens: 0,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
  };
  send({
    jsonrpc: "2.0",
    id,
    result: {
      stopReason,
      ...(qoderCreditsFlag
        ? {
            usage: {
              inputTokens: 0,
              outputTokens: 0,
              totalTokens: 0,
              cachedReadTokens: 0,
              cachedWriteTokens: 0,
            },
            _meta: {
              quota: {
                token_count: qoderZero,
                model_usage: [{ model: "auto", token_count: qoderZero }],
                total_credits: qoderSessionCredits,
                credits_by_model: { auto: qoderSessionCredits },
              },
            },
          }
        : {}),
      ...(turnUsageModelsFlag
        ? {
            usage: {
              totalTokens: 5500,
              inputTokens: 1000,
              cachedReadTokens: 4000,
              cachedWriteTokens: 200,
              outputTokens: 300,
            },
            _meta: {
              quota: {
                token_count: {},
                model_usage: [
                  {
                    model: "claude-sonnet-5[1m]",
                    token_count: {
                      totalTokens: 5500,
                      inputTokens: 1000,
                      cachedInputTokens: 4000,
                      cachedWriteTokens: 200,
                      outputTokens: 300,
                      reasoningOutputTokens: 0,
                    },
                  },
                  {
                    model: "claude-haiku-4-5",
                    token_count: {
                      totalTokens: 1210,
                      inputTokens: 700,
                      cachedInputTokens: 300,
                      cachedWriteTokens: 0,
                      outputTokens: 210,
                      reasoningOutputTokens: 0,
                    },
                  },
                ],
              },
            },
          }
        : turnUsageOpencodeFlag
          ? // 真实 opencode:输入不含缓存,思考在输出之外(总数 = 282 + 14 + 139 + 7680)
            {
              usage: {
                inputTokens: 282,
                outputTokens: 14,
                totalTokens: 8115,
                thoughtTokens: 139,
                cachedReadTokens: 7680,
              },
              _meta: {},
            }
          : turnUsageGrokFlag
            ? // 真实 grok:`_meta` 顶层只是最后一次请求,`_meta.usage` 是整个回合;输入含缓存
              {
                _meta: {
                  modelId: "grok-4.7",
                  inputTokens: 22_346,
                  outputTokens: 18,
                  cachedReadTokens: 22_272,
                  usage: {
                    inputTokens: 44_635,
                    outputTokens: 60,
                    totalTokens: 44_695,
                    cachedReadTokens: 44_416,
                    cacheCreationTokens: 0,
                    reasoningTokens: 38,
                    modelCalls: 2,
                    modelUsage: {
                      "grok-4.7-build": {
                        inputTokens: 44_635,
                        outputTokens: 60,
                        cachedReadTokens: 44_416,
                        cacheCreationTokens: 0,
                        reasoningTokens: 38,
                      },
                    },
                  },
                },
              }
            : turnUsageVibeFlag
              ? // vibe-acp 3.2.3 实测形状:回合增量,`inputTokens` 含缓存读(12000 里 10000 是缓存),
                // 没有模型名、思考字段和缓存写
                {
                  usage: {
                    inputTokens: 12_000,
                    outputTokens: 800,
                    totalTokens: 12_800,
                    cachedReadTokens: 10_000,
                  },
                  _meta: {},
                }
              : turnUsageFxFlag
                ? // fx 0.0.21 实测形状:一回合两次模型请求的合计(7905+8005 输入、99+75 输出),
                  // `inputTokens` 含缓存读(15910 里 15759 是缓存)、`thoughtTokens` 是输出的子集、没有模型名
                  {
                    usage: {
                      totalTokens: 16_084,
                      inputTokens: 15_910,
                      outputTokens: 174,
                      cachedReadTokens: 15_759,
                      thoughtTokens: 99,
                    },
                    _meta: {},
                  }
                : turnUsageDeepseekFlag
                  ? // deepseek-acp 0.14.0 源码形状:合计 `usage` 用 ACP 字段名,`_meta.quota` 照 codex-acp
                    // (缓存写叫 cacheWriteInputTokens);输入不含缓存,思考是输出的子集
                    {
                      usage: {
                        totalTokens: 5500,
                        inputTokens: 1000,
                        outputTokens: 300,
                        thoughtTokens: 120,
                        cachedReadTokens: 4000,
                        cachedWriteTokens: 200,
                      },
                      _meta: {
                        quota: {
                          token_count: {
                            totalTokens: 5500,
                            inputTokens: 1000,
                            cachedInputTokens: 4000,
                            cacheWriteInputTokens: 200,
                            outputTokens: 300,
                            reasoningOutputTokens: 120,
                          },
                          model_usage: [
                            {
                              model: "deepseek-v4-pro",
                              token_count: {
                                totalTokens: 5500,
                                inputTokens: 1000,
                                cachedInputTokens: 4000,
                                cacheWriteInputTokens: 200,
                                outputTokens: 300,
                                reasoningOutputTokens: 120,
                              },
                            },
                          ],
                        },
                      },
                    }
                  : turnUsageFlag
                    ? {
                        usage: {
                          totalTokens: 73_543,
                          inputTokens: 603,
                          cachedReadTokens: 72_448,
                          cachedWriteTokens: 0,
                          outputTokens: 492,
                          thoughtTokens: 324,
                        },
                        _meta: {
                          quota: { model_usage: [{ model: "fake-model", token_count: {} }] },
                        },
                      }
                    : {}),
    },
  });
  if (autonomousFlag && stopReason !== "cancelled" && lastPrompt.toLowerCase().includes("goal"))
    void autonomousTurns(currentSession, lastPrompt.toLowerCase().includes("slow"));
};
let currentSession = "s1";
const reportUsage = (sessionId: string) =>
  update(sessionId, {
    sessionUpdate: "usage_update",
    used: contextUsed,
    size: contextTokens(),
    cost: { amount: contextUsed / 1_000_000, currency: "USD" },
  });
const announceCommands = (sessionId: string) =>
  update(sessionId, {
    sessionUpdate: "available_commands_update",
    availableCommands: [
      ...(compactFlag
        ? [{ name: "compact", description: "Compact", input: { hint: "instructions" } }]
        : []),
      ...(process.argv.includes("--goal-command")
        ? [{ name: "goal", description: "Set a goal", input: { hint: "<condition>" } }]
        : []),
      ...(process.argv.includes("--commands")
        ? [
            { name: "showcase", description: "Demo the timeline", input: null },
            { name: "review", description: "Review the changes", input: { hint: "focus" } },
          ]
        : []),
      ...(ultracodeFlag
        ? [
            {
              name: "effort",
              description: "Set effort level for model usage",
              input: { hint: "<low|medium|high|xhigh|max|auto|ultracode [on|off]>" },
            },
          ]
        : []),
    ],
  });

async function prompt(id: number, sessionId: string, text: string, images = 0) {
  cancelled = false;
  promptRunning = true;
  currentSession = sessionId;
  lastPrompt = text;
  const ultracodeCommand = ultracodeFlag && /^\/effort ultracode (on|off)$/i.exec(text.trim());
  if (ultracodeCommand) {
    ultracodeOn = ultracodeCommand[1]!.toLowerCase() === "on";
    message(sessionId, `Ultracode ${ultracodeOn ? "on" : "off"} (this session only).`);
    return finish(id, "end_turn");
  }
  if (process.argv.includes("--context-markdown") && text.trim() === "/context") {
    message(
      sessionId,
      [
        "## Context Usage",
        "",
        `**Tokens:** ${(contextUsed / 1000).toFixed(1)}k / 200k (${Math.round((contextUsed / 200_000) * 100)}%)`,
        "",
        "### Estimated usage by category",
        "",
        "| Category | Tokens | Percentage |",
        "|----------|--------|------------|",
        "| System prompt | 2k | 1% |",
        "| System tools | 5k | 2.5% |",
        `| Messages | ${Math.max(0, contextUsed - 7000)} | 1% |`,
        "| Free space | 150k | 75% |",
        "| Autocompact buffer | 33k | 16.5% |",
        "",
      ].join("\n"),
    );
    return finish(id, "end_turn");
  }
  if (autonomousFlag) threadStatus(sessionId, "active");
  if (cursorsDir !== undefined && !text.trimStart().startsWith("/")) {
    const entries = readHistory(sessionId) ?? [];
    const uuid = randomUUID();
    if (entries.length > 0 && reported) cursor(sessionId, `before:${uuid}`, true);
    entries.push({ uuid, text });
    writeHistory(sessionId, entries);
    promptUuid = uuid;
    if (
      text
        .slice(text.lastIndexOf("User message:\n") + 1)
        .toLowerCase()
        .includes("history")
    ) {
      const own = (entry: Entry) => entry.text.split("User message:\n").at(-1)!.trim();
      const handoff = text.includes("User message:\n") ? "[handoff]" : "";
      message(sessionId, `history${handoff}: ${entries.slice(0, -1).map(own).join(" | ")}`);
      return finish(id, "end_turn");
    }
  }
  contextUsed += 1000 + Math.ceil(text.length / 4);
  if (compactFlag && /^\/compact(\s|$)/.test(text)) {
    const instructions = text.slice("/compact".length).trim();
    const summary = `Fake summary${instructions === "" ? "" : ` (${instructions})`}`;
    if (clientCompaction) {
      update(sessionId, {
        sessionUpdate: "compaction_update",
        compactionId: "c1",
        status: "in_progress",
      });
      await sleep(5);
      update(sessionId, {
        sessionUpdate: "compaction_summary_chunk",
        compactionId: "c1",
        content: { type: "text", text: summary },
      });
      update(sessionId, {
        sessionUpdate: "compaction_update",
        compactionId: "c1",
        status: "completed",
      });
    } else message(sessionId, "Compacting completed.");
    contextUsed = 500;
    return finish(id, "end_turn");
  }
  if (text.includes("Context compaction:")) {
    message(sessionId, "## Summary\nThe user asked for things; ");
    message(sessionId, "they were done.");
    return finish(id, "end_turn");
  }
  // 关键字只看用户这次说的话:交接上下文(context handoff)里的旧消息不再触发场景
  const lower = text.slice(text.lastIndexOf("User message:\n") + 1).toLowerCase();

  if (lower.includes("think")) {
    for (const part of ["hmm ", "let me ", "see "]) {
      thought(sessionId, part);
      await sleep(5);
    }
  }
  if (subagentsFlag && lower.includes("bgproc")) {
    spawn("/bin/sh", ["-c", "sleep 600"], { stdio: "ignore" }).unref();
  }
  if (subagentsFlag && lower.includes("subagent")) {
    const call = (toolCallId: string, title: string, kind: string, meta: unknown) =>
      update(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId,
        title,
        kind,
        status: "in_progress",
        _meta: { claudeCode: meta },
      });
    const done = (toolCallId: string) =>
      update(sessionId, { sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    call("sa1", "Explore the timeline code", "think", { toolName: "Agent" });
    await sleep(600);
    call("sa1-1", "Read src/thread/Timeline.tsx", "read", {
      toolName: "Read",
      parentToolUseId: "sa1",
    });
    await sleep(600);
    done("sa1-1");
    call("sa1-2", "Search `buildTimelineRows`", "search", {
      toolName: "Grep",
      parentToolUseId: "sa1",
    });
    await sleep(600);
    done("sa1-2");
    done("sa1");
  }
  if (lower.includes("showcase")) {
    const stream = async (send: (part: string) => void, body: string, ms = 25) => {
      for (const part of body.match(/\S+\s*/g) ?? []) {
        if (cancelled) return;
        send(part);
        await sleep(ms);
      }
    };
    // 工具调用带上 rawInput 和 content(命令输出、文件内容、diff),演示可以展开的详情
    const tool = async (
      toolCallId: string,
      title: string,
      kind: string,
      ms: number,
      extra: { rawInput?: unknown; content?: unknown[]; progress?: unknown[] } = {},
    ) => {
      update(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId,
        title,
        kind,
        status: "in_progress",
        ...(extra.rawInput === undefined ? {} : { rawInput: extra.rawInput }),
      });
      if (extra.progress !== undefined) {
        await sleep(ms / 2);
        update(sessionId, {
          sessionUpdate: "tool_call_update",
          toolCallId,
          content: extra.progress,
        });
        await sleep(ms / 2);
      } else await sleep(ms);
      update(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "completed",
        ...(extra.content === undefined ? {} : { content: extra.content }),
      });
    };
    const text = (value: string) => ({ type: "content", content: { type: "text", text: value } });
    const testLog = [
      " RUN  v5.1.1 /work/apps/web",
      "",
      " ✓ src/thread/timelineRows.test.ts (19 tests) 6ms",
      " ✓ src/thread/useFollowEnd.test.ts (8 tests) 3ms",
    ];
    const before = [
      "export function add(a, b) {",
      "  return a + b;",
      "}",
      "",
      "export const answer = 42;",
    ].join("\n");
    await stream(
      (part) => thought(sessionId, part),
      "**Exploring the project**\n\nThe user wants a tour. Let me look at the layout first, then the tests. ",
    );
    await tool("sc1", "Read package.json", "read", 400, {
      rawInput: { file_path: "package.json" },
      content: [text('{\n  "name": "demo",\n  "private": true,\n  "type": "module"\n}')],
    });
    await tool("sc2", "Read src/thread/Timeline.tsx", "read", 300, {
      rawInput: { file_path: "src/thread/Timeline.tsx" },
      content: [text(before)],
    });
    await tool("sc3", "Search `buildTimelineRows`", "search", 500, {
      rawInput: { pattern: "buildTimelineRows", path: "src" },
      content: [text("src/thread/Timeline.tsx:48\nsrc/thread/timelineRows.ts:87")],
    });
    await stream(
      (part) => message(sessionId, part),
      "Found the timeline. Running the tests before changing anything.",
    );
    await stream(
      (part) => thought(sessionId, part),
      "**Planning the change**\n\nTests should pass first; then a small edit. ",
    );
    await tool("sc4", "Run `vp test run src/thread`", "execute", 1600, {
      rawInput: { command: ["/bin/zsh", "-lc", "vp test run src/thread"] },
      progress: [text(testLog.slice(0, 3).join("\n"))],
      content: [
        text(
          [
            "```console",
            ...testLog,
            "",
            " Test Files  2 passed (2)",
            "      Tests  27 passed (27)",
            "```",
          ].join("\n"),
        ),
      ],
    });
    await tool("sc5", "Edit src/thread/Timeline.tsx", "edit", 400, {
      rawInput: { file_path: "src/thread/Timeline.tsx" },
      content: [
        {
          type: "diff",
          path: "src/thread/Timeline.tsx",
          oldText: before,
          newText: before
            .replace(
              "export function add(a, b) {",
              "export function add(a: number, b: number): number {",
            )
            .replace(
              "export const answer = 42;",
              'export const answer = 42;\nexport const question = "?";',
            ),
        },
      ],
    });
    await stream(
      (part) => message(sessionId, part),
      [
        "## Done",
        "",
        "I looked around and made **one small edit**. Summary:",
        "",
        "- Read `package.json` and the timeline component",
        "- Ran the tests (all green)",
        "- Edited `Timeline.tsx`",
        "",
        "```ts",
        "export function add(a: number, b: number): number {",
        "  return a + b;",
        "}",
        "```",
        "",
        "| Step | Result |",
        "| ---- | ------ |",
        "| Tests | passed |",
        "| Edit | applied |",
        "",
        "> [!TIP]",
        "> Expand **Worked for** above to see every step.",
      ].join("\n"),
      15,
    );
    return finish(id, cancelled ? "cancelled" : "end_turn");
  }
  if (lower.includes("long")) {
    for (let index = 0; index < 3000; index += 1) {
      message(sessionId, "x");
      if (index % 200 === 0) await sleep(1);
    }
    return finish(id, "end_turn");
  }

  const mcpCall = /mcp-call\s+(\S+)\s*([\s\S]*)$/.exec(text.trim());
  if (mcpCall !== null) {
    let args: unknown = {};
    try {
      args = mcpCall[2]!.trim() === "" ? {} : JSON.parse(mcpCall[2]!);
    } catch {
      message(sessionId, "MCP>bad JSON arguments<MCP");
      return finish(id, "end_turn");
    }
    const raw = await callMcp("tools/call", { name: mcpCall[1], arguments: args });
    // 手动测试时把图片存下来看看(FAKE_MCP_DUMP=目录)
    const dump = process.env.FAKE_MCP_DUMP;
    if (dump !== undefined)
      for (const [index, match] of [...raw.matchAll(/"data":"([A-Za-z0-9+/=]{200,})"/g)].entries())
        writeFileSync(`${dump}/mcp-${Date.now()}-${index}.jpg`, Buffer.from(match[1]!, "base64"));
    // 截图是很长的 base64:只回报类型和长度
    const result = raw.replace(
      /"data":"([A-Za-z0-9+/=]{200,})"/g,
      (_m, data: string) => `"data":"<${data.length} base64 chars>"`,
    );
    message(sessionId, `MCP>${result}<MCP`);
    return finish(id, "end_turn");
  }

  if (lower.includes("mcp-list")) {
    const list = (mcpServers as Array<{ name?: string; type?: string }>).map(
      (server) => `${server.name}:${server.type ?? "stdio"}`,
    );
    message(sessionId, `MCP>${list.join(",")}<MCP`);
    return finish(id, "end_turn");
  }

  if (lower.includes("mcp-tools") || lower.includes("mcp-threads") || lower.includes("mcp-send")) {
    const result = lower.includes("mcp-tools")
      ? await callMcp("tools/list", {})
      : lower.includes("mcp-threads")
        ? await callMcp("tools/call", { name: "list_threads", arguments: {} })
        : await callMcp("tools/call", {
            name: "send_message",
            arguments: { threadId: "x", text: "hi" },
          });
    message(sessionId, `MCP>${result}<MCP`);
    return finish(id, "end_turn");
  }

  const tag = `${model === MODELS[0]!.value ? "" : `[${model}]`}${effortFlag && effort !== DEFAULT_EFFORT ? `{${effort}}` : ""}${speed === "fast" ? "<fast>" : ""}${modesFlag && mode !== "default" ? `<mode:${mode}>` : ""}${ultracodeOn ? "<ultracode>" : ""}`;
  if (lower.includes("draw")) {
    message(sessionId, "here ");
    update(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "image", data: PNG_BASE64, mimeType: "image/png" },
    });
    message(sessionId, "done");
    return finish(id, "end_turn");
  }
  const imageTag = images > 0 ? `<img:${images}>` : "";
  const words = `echo${resumed ? "[resumed]" : ""}${tag}${imageTag}: ${text}`.split(" ");
  for (const [index, word] of words.entries()) {
    if (cancelled && !lower.includes("hang")) return finish(id, "cancelled");
    message(sessionId, `${word} `);
    if (lower.includes("crash") && index === 1) process.exit(1);
    await sleep(20);
  }
  if (lower.includes("hang")) return new Promise<void>(() => {});
  if (lower.includes("wait"))
    for (let waited = 0; steers.length === 0 && !cancelled && waited < 3000; waited += 20)
      await sleep(20);
  while (steers.length > 0 && !cancelled) message(sessionId, `steered: ${steers.shift()} `);

  if (planEntriesFlag) {
    todoUpdate(sessionId, 0);
    await sleep(20);
    todoUpdate(sessionId, 1);
    await sleep(20);
    todoUpdate(sessionId, TODOS.length);
  }

  if (planFlag && mode === "plan" && !lower.includes("noexit")) {
    const toolCall = {
      toolCallId: "tc-plan",
      title: "Ready to code?",
      kind: "switch_mode",
      rawInput: { plan: FAKE_PLAN },
    };
    update(sessionId, { sessionUpdate: "tool_call", ...toolCall, status: "pending" });
    const requestId = nextId++;
    const response = await new Promise<any>((resolve) => {
      pending.set(requestId, resolve);
      send({
        jsonrpc: "2.0",
        id: requestId,
        method: "session/request_permission",
        params: {
          sessionId,
          toolCall,
          options: [
            {
              optionId: "exit-plan-accept-edits",
              name: "Yes, and auto-accept edits",
              kind: "allow_always",
            },
            {
              optionId: "exit-plan-default",
              name: "Yes, and manually approve edits",
              kind: "allow_once",
            },
            { optionId: "reject", name: "No, keep planning", kind: "reject_once" },
          ],
        },
      });
    });
    if (response?.outcome?.outcome === "cancelled") return finish(id, "cancelled");
    const chosen = response?.outcome?.outcome === "selected" ? response.outcome.optionId : null;
    const approved = chosen === "exit-plan-accept-edits" || chosen === "exit-plan-default";
    if (approved) {
      mode = chosen === "exit-plan-accept-edits" ? "acceptEdits" : "default";
      update(sessionId, { sessionUpdate: "current_mode_update", currentModeId: mode });
    }
    update(sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: "tc-plan",
      status: approved ? "completed" : "failed",
    });
  }

  if (askFlag && clientForms && (lower.includes("askme") || lower.includes("askone"))) {
    const single = lower.includes("askone");
    const options = [
      { const: "Redis", title: "Redis", description: "In-memory cache" },
      { const: "SQLite", title: "SQLite" },
    ];
    const properties: Record<string, unknown> = {
      question_0: {
        type: "string",
        title: "Store",
        ...(single ? {} : { description: "Which store?" }),
        oneOf: options,
      },
      question_0_custom: { type: "string", title: "Other" },
      ...(single
        ? {}
        : {
            question_1: {
              type: "array",
              title: "Features",
              description: "Which features?",
              items: {
                anyOf: [
                  { const: "auth", title: "Auth" },
                  { const: "cache", title: "Cache" },
                ],
              },
            },
            question_1_custom: { type: "string", title: "Other" },
          }),
    };
    const requestId = nextId++;
    const response = await new Promise<any>((resolve) => {
      pending.set(requestId, resolve);
      send({
        jsonrpc: "2.0",
        id: requestId,
        method: "elicitation/create",
        params: {
          mode: "form",
          sessionId,
          message: single ? "Which store should we use?" : "Please answer the following questions.",
          requestedSchema: { type: "object", properties },
        },
      });
    });
    if (response?.action === "cancel") return finish(id, "cancelled");
    message(sessionId, `ANSWER:${JSON.stringify(response)}`);
  }

  if (askFlag && clientForms && lower.includes("askasync")) {
    const requestId = nextId++;
    pending.set(requestId, (result) => {
      asyncAnswer = result;
    });
    send({
      jsonrpc: "2.0",
      id: requestId,
      method: "elicitation/create",
      params: {
        mode: "form",
        sessionId,
        message: "Which store?",
        requestedSchema: {
          type: "object",
          properties: { question_0: { type: "string", title: "Which store?" } },
        },
        _meta: { codex: { delivery: "async" } },
      },
    });
  }
  if (lower.includes("asyncanswer")) message(sessionId, `ASYNC:${JSON.stringify(asyncAnswer)}`);

  if (lower.includes("edit")) {
    appendFileSync(join(cwd, "existing.txt"), "changed\n");
    writeFileSync(join(cwd, "created.txt"), "new\n");
    writeFileSync(join(cwd, "ignored.log"), "ignored\n");
    rmSync(join(cwd, "delete-me.txt"), { force: true });
  }

  if (lower.includes("write")) {
    update(sessionId, {
      sessionUpdate: "tool_call",
      toolCallId: "tc1",
      title: "Write a.txt",
      kind: "edit",
      status: "pending",
    });
    const requestId = nextId++;
    const response = await new Promise<any>((resolve) => {
      pending.set(requestId, resolve);
      send({
        jsonrpc: "2.0",
        id: requestId,
        method: "session/request_permission",
        params: {
          sessionId,
          toolCall: { toolCallId: "tc1", locations: [{ path: join(cwd, "a.txt") }] },
          options: [
            { optionId: "allow", name: "Allow", kind: "allow_once" },
            { optionId: "reject", name: "Reject", kind: "reject_once" },
          ],
        },
      });
    });
    if (response?.outcome?.outcome === "cancelled") return finish(id, "cancelled");
    const allowed =
      response?.outcome?.outcome === "selected" && response.outcome.optionId === "allow";
    if (allowed) writeFileSync(join(cwd, "a.txt"), "written\n");
    update(sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: "tc1",
      status: allowed ? "completed" : "failed",
    });
  }
  return finish(id, "end_turn");
}

async function authenticate(id: number) {
  const fail = (message: string) => send({ jsonrpc: "2.0", id, error: { code: -32603, message } });
  if (process.env.FAKE_AUTH_FAIL !== undefined) return fail("Sign-in rejected");
  if (process.env.FAKE_AUTH_STDERR_LINK !== undefined) {
    process.stderr.write(`Open this URL to sign in: ${process.env.FAKE_AUTH_STDERR_LINK}\n`);
    await new Promise((resolve) => setTimeout(resolve, 1200));
  }
  if (process.env.FAKE_AUTH_ELICIT !== undefined) {
    const requestId = nextId++;
    const response = await new Promise<any>((resolve) => {
      pending.set(requestId, resolve);
      send({
        jsonrpc: "2.0",
        id: requestId,
        method: "elicitation/create",
        params: {
          mode: "url",
          url: "https://example.com/login",
          elicitationId: "e1",
          message: "Sign in to continue",
        },
      });
    });
    if (response?.action !== "accept") return fail("Sign-in was declined");
  }
  if (authFile !== undefined) writeFileSync(authFile, "signed in\n");
  send({ jsonrpc: "2.0", id, result: {} });
}

createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line) as RpcMessage;
  if (request.method === "initialize") {
    if (noInit) return;
    clientCompaction = request.params?.clientCapabilities?.session?.compaction != null;
    clientForms = request.params?.clientCapabilities?.elicitation?.form != null;
    clientCursors = request.params?.clientCapabilities?.session?.cursors != null;
    clientRewind = request.params?.clientCapabilities?.session?.rewind != null;
    const rawMethods =
      process.env.FAKE_AUTH_METHODS !== undefined
        ? (JSON.parse(process.env.FAKE_AUTH_METHODS) as Array<{ type?: string }>)
        : null;
    const clientMeta = request.params?.clientCapabilities?._meta as
      | Record<string, unknown>
      | undefined;
    const filteredMethods =
      rawMethods !== null && process.env.FAKE_AUTH_REQUIRE_TERMINAL_META === "1"
        ? rawMethods.filter(
            (method) => method.type !== "terminal" || clientMeta?.["terminal-auth"] === true,
          )
        : rawMethods;
    send({
      jsonrpc: "2.0",
      id: request.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "fake-agent", version: "9.9.9" },
        ...(steeringFlag ? { _meta: { steering: { supported: true } } } : {}),
        ...(filteredMethods !== null
          ? { authMethods: filteredMethods }
          : authRequired
            ? { authMethods: [{ id: "fake-login", name: "Fake login" }] }
            : {}),
        agentCapabilities: {
          ...(authStatusFlag !== undefined
            ? {
                auth: {
                  status: {},
                  ...(process.env.FAKE_AUTH_LOGOUT !== undefined ? { logout: {} } : {}),
                },
              }
            : process.env.FAKE_AUTH_LOGOUT !== undefined
              ? { auth: { logout: {} } }
              : {}),
          loadSession: !noLoad,
          ...(process.argv.includes("--images") ? { promptCapabilities: { image: true } } : {}),
          mcpCapabilities: { http: mcpHttp },
          sessionCapabilities: { delete: {}, ...(cursorsDir ? { fork: {}, close: {} } : {}) },
        },
      },
    });
  } else if (request.method === "session/load" && cursorsDir !== undefined) {
    const sessionId = String(request.params?.sessionId);
    const entries = readHistory(sessionId);
    if (entries === null) return rpcError(request.id, -32002, `no session ${sessionId}`);
    cwd = String(request.params?.cwd ?? cwd);
    mcpServers = request.params?.mcpServers ?? [];
    currentSession = sessionId;
    resumed = true;
    // 回放:每条用户消息之前一个游标,末尾一个对话末尾的游标
    entries.forEach((entry, index) => {
      if (index > 0) cursor(sessionId, `before:${entry.uuid}`, true);
      message(sessionId, `OLD ${entry.text} `);
    });
    const last = entries.at(-1);
    if (last !== undefined) cursor(sessionId, `after:${last.uuid}`, false);
    send({ jsonrpc: "2.0", id: request.id, result: { ...modelSetup(), ...modeSetup() } });
    announceCommands(sessionId);
  } else if (request.method === "session/rewind" && cursorsDir !== undefined) {
    const sessionId = String(request.params?.sessionId);
    const cursorId = String(request.params?.cursorId);
    if (!clientRewind || noRewind) return rpcError(request.id, -32601, "Method not found");
    const entries = readHistory(sessionId) ?? [];
    const before = entries.findIndex((entry) => `before:${entry.uuid}` === cursorId);
    if (before <= 0) return rpcError(request.id, -32602, `no cursor ${cursorId}`);
    writeHistory(sessionId, entries.slice(0, before));
    update(sessionId, { sessionUpdate: "session_rewound", cursorId });
    send({ jsonrpc: "2.0", id: request.id, result: {} });
  } else if (request.method === "session/fork" && cursorsDir !== undefined) {
    const entries = readHistory(String(request.params?.sessionId));
    if (entries === null) return rpcError(request.id, -32002, "no such session");
    const cursorId = request.params?.cursorId as string | undefined;
    const kept = cursorId === undefined ? entries : cutAt(entries, cursorId);
    if (kept === null) return rpcError(request.id, -32602, `no cursor ${cursorId}`);
    const sessionId = randomUUID();
    writeHistory(
      sessionId,
      kept.map((entry) => ({ ...entry, uuid: randomUUID() })),
    );
    currentSession = sessionId;
    reported = false;
    send({
      jsonrpc: "2.0",
      id: request.id,
      result: { sessionId, ...modelSetup(), ...modeSetup() },
    });
  } else if (request.method === "session/close") {
    send({ jsonrpc: "2.0", id: request.id, result: {} });
  } else if (request.method === "session/load") {
    if (failLoad) {
      send({ jsonrpc: "2.0", id: request.id, error: { code: -32602, message: "unknown session" } });
    } else {
      cwd = String(request.params?.cwd ?? cwd);
      mcpServers = request.params?.mcpServers ?? [];
      resumed = true;
      // 真实 agent 会先把历史当作通知回放;客户端必须忽略它们
      message(String(request.params?.sessionId), "OLD HISTORY ");
      // demo 接回后照样给出配置项,否则界面上的强度、上下文、fast 就设不了了
      send({ jsonrpc: "2.0", id: request.id, result: zulvFlag ? modelSetup() : null });
      announceCommands(String(request.params?.sessionId));
      if (usageFlag) reportUsage(String(request.params?.sessionId));
    }
  } else if (request.method === "auth/status" && authStatusFlag !== undefined) {
    send({
      jsonrpc: "2.0",
      id: request.id,
      result:
        authStatusFlag === "authenticated"
          ? {
              state: "authenticated",
              accounts: [{ label: "Fake account", description: "FAKE_ACCOUNT", active: true }],
            }
          : { state: authStatusFlag },
    });
  } else if (request.method === "authenticate") {
    void authenticate(request.id as number);
  } else if (request.method === "logout") {
    if (authFile !== undefined) rmSync(authFile, { force: true });
    send({ jsonrpc: "2.0", id: request.id, result: {} });
  } else if (request.method === "session/new" && !signedIn()) {
    send({
      jsonrpc: "2.0",
      id: request.id,
      error:
        process.env.FAKE_AUTH_ERROR_DATA === undefined
          ? { code: -32000, message: "Authentication required" }
          : {
              code: -32603,
              message: "Internal error",
              data: { details: "Authentication required" },
            },
    });
  } else if (request.method === "session/new") {
    cwd = String(request.params?.cwd ?? cwd);
    mcpServers = request.params?.mcpServers ?? [];
    const sessionId = cursorsDir === undefined ? "s1" : randomUUID();
    if (cursorsDir !== undefined) writeHistory(sessionId, []);
    currentSession = sessionId;
    send({
      jsonrpc: "2.0",
      id: request.id,
      result: {
        sessionId,
        ...(lateModels ? { configOptions: [LATE_OTHER_OPTION] } : modelSetup()),
        ...modeSetup(),
      },
    });
    if (lateModels)
      setTimeout(
        () =>
          update(sessionId, {
            sessionUpdate: "config_option_update",
            configOptions: (modelSetup() as { configOptions?: unknown }).configOptions,
          }),
        50,
      );
    announceCommands(sessionId);
  } else if (request.method === "session/set_mode") {
    const modeId = String(request.params?.modeId);
    if (!modesFlag || !MODE_IDS.includes(modeId))
      send({
        jsonrpc: "2.0",
        id: request.id,
        error: { code: -32602, message: `unknown mode ${modeId}` },
      });
    else {
      mode = modeId;
      send({ jsonrpc: "2.0", id: request.id, result: {} });
    }
  } else if (request.method === "session/set_model" && lateModels) {
    send({
      jsonrpc: "2.0",
      id: request.id,
      error: {
        code: -32603,
        message: "Internal error",
        data: { details: 'Ext method "session/set_model" has no persistence classification.' },
      },
    });
  } else if (
    request.method === "session/set_config_option" ||
    request.method === "session/set_model"
  ) {
    const value = String(request.params?.value ?? request.params?.modelId);
    if (request.params?.configId === "context_size") {
      if (!(value in CONTEXT_SIZES))
        send({
          jsonrpc: "2.0",
          id: request.id,
          error: { code: -32602, message: `unknown context size ${value}` },
        });
      else {
        contextSize = value;
        send({ jsonrpc: "2.0", id: request.id, result: modelSetup() });
      }
    } else if (request.params?.configId === "speed" && zulvFlag) {
      speed = value === "fast" ? "fast" : "standard";
      send({ jsonrpc: "2.0", id: request.id, result: modelSetup() });
    } else if (request.params?.configId === "effort") {
      if (!(EFFORTS[model] ?? []).includes(value))
        send({
          jsonrpc: "2.0",
          id: request.id,
          error: { code: -32602, message: `unknown effort ${value}` },
        });
      else {
        effort = value;
        // 和 Claude Code 一样:改强度会顺手关掉 Ultracode
        ultracodeOn = false;
        send({ jsonrpc: "2.0", id: request.id, result: modelSetup() });
      }
    } else if (noModels) {
      send({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: "no models" } });
    } else if (!MODELS.some((candidate) => candidate.value === value)) {
      send({
        jsonrpc: "2.0",
        id: request.id,
        error: { code: -32602, message: `unknown model ${value}` },
      });
    } else {
      model = value;
      ultracodeOn = false;
      if (!(EFFORTS[model] ?? []).includes(effort)) effort = DEFAULT_EFFORT;
      send({ jsonrpc: "2.0", id: request.id, result: modelSetup() });
    }
  } else if (request.method === "session/delete") {
    send({ jsonrpc: "2.0", id: request.id, result: {} });
  } else if (request.method === "session/prompt") {
    void prompt(
      request.id as number,
      String(request.params?.sessionId),
      String(request.params?.prompt?.[0]?.text ?? ""),
      (request.params?.prompt ?? []).filter((block: { type?: string }) => block.type === "image")
        .length,
    );
  } else if (request.method === "_session/steering") {
    const injected = steeringFlag && promptRunning && !cancelled;
    if (injected) steers.push(String(request.params?.prompt?.[0]?.text ?? ""));
    send({
      jsonrpc: "2.0",
      id: request.id,
      result: injected
        ? { outcome: "injected" }
        : { outcome: "promptRequired", reason: "noRunningTurn" },
    });
  } else if (request.method === "_session/goal") {
    if (process.argv.includes("--goal-fail"))
      send({ jsonrpc: "2.0", id: request.id, error: { code: -32603, message: "no goal exists" } });
    else {
      message(String(request.params?.sessionId), `Goal ${String(request.params?.action)}`);
      send({ jsonrpc: "2.0", id: request.id, result: {} });
    }
  } else if (request.method === "session/cancel") {
    cancelled = true;
  } else if (request.id !== undefined && pending.has(request.id)) {
    pending.get(request.id)?.(request.result);
    pending.delete(request.id);
  }
});
