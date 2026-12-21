import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";

// 不花钱的 `pi --mode rpc`:LF 分隔的 JSONL,命令带 id,事件形状取自真实 pi 的录制。
// 按提示词里的关键字触发场景:
//   think    先流式输出思考再输出正文
//   tool     运行一次写文件的工具(成功);toolfail 同上但工具报错。参数用 toolcall_delta 分三段写出来,
//            写完停 50ms 才执行(真实 pi 等助手消息结束才跑工具),结束带 durationMs
//   edittool 一次 edit,结果 details 里带 pi 算好的 unified diff(`@@ -41,3 +41,3 @@`)
//   nested   一次 codemode,脚本里调了一次 read(id `call_code/1`,带 parentToolCallId)
//   toolimage 运行一次读图片的工具:结果里带一张图片
//   extnotice 扩展发一条 notify、报一次 extension_error、发两条 custom 消息(display true / false)
//   rename   发 session_info_changed(会话名 "Named by extension")
//   thinkup  把思考强度改成 high 并发 thinking_level_changed(像扩展改的)
//   error    模型报错(stopReason: error)
//   length   最后一条助手消息写到输出上限(stopReason: length)
//   retry    第一次请求 529,自动重试一次后成功;retryfail 重试 2 次仍失败;retrywait 重试前等 5 秒(用来测停止)
//   ui       先发一个扩展 UI 的 confirm 请求,等到回答再继续(回复 `ui:<回答的 JSON>`);uiselect / uiinput /
//            uieditor 换成对应的弹窗,uitimeout 的 confirm 带 300ms 超时(到点按默认值处理,回答 `{"timedOut":true}`)
//   mcp-tools / mcp-threads  用 `-e` 扩展注册的 MCP 服务列工具 / 调 list_threads,回复
//            `MCP>服务名 exposure env:gone|left 状态码 响应<MCP`(env 是扩展读完后环境变量还在不在)
//   hang     回合不结束,也不响应 abort
//   crash    流式到一半 process.exit(1)
//   long     连续输出几千块
// 模型:get_available_models 返回 fake/fast(默认)和 fake/smart,set_model 切换(不认识的报错);回复前缀带非默认的模型。
// 图片:prompt 带 images 时,回复前缀里带图片数(`<img:2>`)。
// `--no-models` 没有任何可用模型(没登录)。`--usage` 助手消息带用量(见下)。
// `--rich`:模型带能力(fast 不思考、128K 上下文;smart 能思考、1M 上下文、能看图,强度 off/low/medium/high/xhigh),
// 支持 get_available_thinking_levels / set_thinking_level;回复前缀带非 off 的强度(`<high>`)。
// 会话:`--session-dir DIR --session-id ID` 对应 DIR/ID.json(用户消息的 entry id 和原文,模拟 pi 的会话文件);
// 里面有消息就是接回了旧会话,回复前缀变成 "echo[resumed]:"。分支:`get_fork_messages` 列出用户消息,
// `fork {entryId}` 从它之前另起一个新 id 的会话,`--fork <ID>` 启动时把那个会话复制成 --session-id
// (不存在就退出,和真实 pi 一样);`--no-fork` 时 get_fork_messages 报错(模拟老版本)。
//   history  回复会话里这条之前的用户消息(`history: a | b`,交接进来的只取 "User message:" 之后那段;
//            这条本身带交接时写 `history[handoff]:`)
// 上下文:get_session_stats 的 contextUsage.tokens 随对话字数涨,窗口取当前模型的 contextWindow(没有就 200k);
// compact 发 compaction_start/end(reason manual,带摘要和前后 token 数),之后 tokens 为 null(刚压缩完)。
// 命令:get_commands 返回一个提示词模板、一个技能和一个扩展命令 `ext`;`/ext` 开头的 prompt 由扩展当场处理
// (响应 disposition: handled,不开始新一轮、不发任何事件)。`--no-commands` 时 get_commands 报错(模拟老版本)。
// 插话:`steer` 排进队列(响应 disposition: queued),正文写完后有排着的就送进回合(先结束当前助手消息,
// 再发用户消息和一条 "steered: <内容>" 的回复);提示词带 wait 时写完正文最多等 3 秒插话,带 deaf 时不送。`clear_queue` 清掉并返回。
// 不认识的命令和真实 pi 一样回 success: false。

// `--version` 打印版本就退出(给版本检查用)。
if (process.argv.includes("--version")) {
  console.log("pi 1.2.3");
  process.exit(0);
}

type Rec = Record<string, any>;
const send = (record: Rec) => process.stdout.write(`${JSON.stringify(record)}\n`);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const respond = (id: string, command: string, extra: Rec = {}) =>
  send({ id, type: "response", command, success: true, ...extra });

const argValue = (flag: string) => {
  const index = process.argv.indexOf(flag);
  return index === -1 ? undefined : process.argv[index + 1];
};
// `-e <扩展>`:像真实 pi 一样加载扩展(zulv 接 MCP 的那个),记下它注册的 MCP 服务
const mcpServers: Array<{ name: string; config: Rec }> = [];
const extension = argValue("-e");
if (extension !== undefined) {
  const loaded = (await import(extension)) as { default: (pi: Rec) => void };
  loaded.default({
    registerMcpServer: (name: string, config: Rec) => mcpServers.push({ name, config }),
  });
}
const mcpEnvLeft = process.env["ZULV_PI_MCP"] !== undefined;

async function callMcp(method: string, params: unknown) {
  const server = mcpServers[0];
  if (server === undefined) return "no mcp server was given";
  const response = await fetch(String(server.config["url"]), {
    method: "POST",
    headers: { "content-type": "application/json", ...server.config["headers"] },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return `${server.name} ${server.config["exposure"]} env:${mcpEnvLeft ? "left" : "gone"} ${response.status} ${await response.text()}`;
}

// 会话 = DIR/ID.json 里的用户消息列表(entry id + 原文);`--fork <ID>` 先把那个会话复制成 --session-id
const sessionDir = argValue("--session-dir") ?? process.cwd();
const sessionPath = (id: string) => join(sessionDir, `${id}.json`);
type Entry = { id: string; text: string };
const loadSession = (id: string): Entry[] | null =>
  existsSync(sessionPath(id))
    ? (JSON.parse(readFileSync(sessionPath(id), "utf8")) as { users: Entry[] }).users
    : null;
let sessionId = argValue("--session-id") ?? "none";
let users: Entry[];
const forkFrom = argValue("--fork");
if (forkFrom !== undefined) {
  const source = loadSession(forkFrom);
  if (source === null) {
    console.error(`No session found matching '${forkFrom}'`);
    process.exit(1);
  }
  users = [...source];
} else users = loadSession(sessionId) ?? [];
const saveSession = () => writeFileSync(sessionPath(sessionId), JSON.stringify({ users }));
if (forkFrom !== undefined) saveSession();
const newEntryId = () => Math.random().toString(16).slice(2, 10);
const resumedSession = users.length > 0;

const rich = process.argv.includes("--rich");
const MODELS = rich
  ? [
      {
        id: "fast",
        name: "Fake Fast",
        provider: "fake",
        reasoning: false,
        input: ["text"],
        contextWindow: 128_000,
        maxTokens: 8192,
      },
      {
        id: "smart",
        name: "Fake Smart",
        provider: "fake",
        reasoning: true,
        input: ["text", "image"],
        contextWindow: 1_000_000,
        maxTokens: 64_000,
        thinkingLevelMap: { minimal: null, xhigh: "xhigh" },
      },
    ]
  : [
      { id: "fast", name: "Fake Fast", provider: "fake" },
      { id: "smart", name: "Fake Smart", provider: "fake" },
    ];
let model = MODELS[0]!;
let thinking = "off";
const levelsOf = (current: Rec) =>
  current["reasoning"] === true ? ["off", "low", "medium", "high", "xhigh"] : ["off"];

let contextTokens = 0;
let justCompacted = false;
let busy = false;
let aborted = false;
let hangs = false;
// 1x1 的 PNG
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const uiAnswers = new Map<string, (answer: Rec) => void>();
let uiCount = 0;
let steering: string[] = [];

// `--usage`:每条助手消息带 provider / model / usage(input 不含缓存,reasoning 是 output 的子集),
// 形状取自真实 pi 的 message_end。每次请求固定 100 输入、50 缓存读、5 缓存写、20 输出(含 8 思考)。
const withUsage = process.argv.includes("--usage");
const assistantUsage = () => ({
  api: "openai-completions",
  provider: model.provider,
  model: model.id,
  usage: {
    input: 100,
    output: 20,
    cacheRead: 50,
    cacheWrite: 5,
    reasoning: 8,
    totalTokens: 175,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 9, totalFromProvider: false },
  },
});

const update = (assistantMessageEvent: Rec) =>
  send({ type: "message_update", assistantMessageEvent });

async function runPrompt(message: string, images = 0) {
  contextTokens += 1000 + Math.ceil(message.length / 4);
  justCompacted = false;
  // 关键字只看用户这次说的话:交接上下文(context handoff)里的旧消息不再触发场景
  const lower = message.slice(message.lastIndexOf("User message:\n") + 1).toLowerCase();
  hangs = lower.includes("hang");
  send({ type: "agent_start" });
  send({ type: "turn_start" });
  send({
    type: "message_start",
    message: { role: "user", content: [{ type: "text", text: message }] },
  });
  send({
    type: "message_end",
    message: { role: "user", content: [{ type: "text", text: message }] },
  });
  // 用户消息马上进会话(get_fork_messages 看得到),回合结束才落盘:中途崩了就当没存下
  users.push({ id: newEntryId(), text: message });
  send({ type: "message_start", message: { role: "assistant", content: [] } });

  let stopReason = "stop";
  let errorMessage: string | undefined;
  let index = 0;

  if (lower.includes("extnotice")) {
    // 扩展的通知、出错和发给用户看的消息(display:false 的不显示)
    send({
      type: "extension_ui_request",
      id: "n1",
      method: "notify",
      message: "heads up",
      notifyType: "info",
    });
    send({
      type: "extension_error",
      extensionPath: "/x/guard.ts",
      event: "tool_call",
      error: "boom",
    });
    for (const display of [true, false]) {
      const custom = {
        role: "custom",
        customType: "note",
        content: [{ type: "text", text: `shown=${display}` }],
        display,
      };
      send({ type: "message_start", message: custom });
      send({ type: "message_end", message: custom });
    }
  }
  if (lower.includes("rename")) send({ type: "session_info_changed", name: "Named by extension" });
  if (lower.includes("thinkup")) {
    // 扩展自己把强度调高了
    thinking = "high";
    send({ type: "thinking_level_changed", level: "high" });
  }

  if (lower.includes("think")) {
    update({ type: "thinking_start", contentIndex: index });
    for (const part of ["hmm ", "let me ", "see "]) {
      update({ type: "thinking_delta", contentIndex: index, delta: part });
      await sleep(5);
    }
    update({ type: "thinking_end", contentIndex: index, content: "hmm let me see " });
    index += 1;
  }

  // 自动重试:和真实 pi 一样,失败的那条助手消息先结束(stopReason error),再 auto_retry_start、等 delayMs、
  // 开一条新的助手消息;成功时在最后一条助手消息之后发 auto_retry_end
  let retried = 0;
  let retryFailed = false;
  if (lower.includes("retry")) {
    const attempts = lower.includes("retryfail") ? 2 : 1;
    const failed = {
      role: "assistant",
      content: [],
      stopReason: "error",
      errorMessage: "529 overloaded",
    };
    const delayMs = lower.includes("retrywait") ? 5000 : 30;
    for (let attempt = 1; attempt <= attempts && !aborted; attempt += 1) {
      send({ type: "message_end", message: failed });
      send({
        type: "auto_retry_start",
        attempt,
        maxAttempts: attempts,
        delayMs,
        errorMessage: "529 overloaded",
      });
      retried = attempt;
      for (let waited = 0; waited < delayMs && !aborted; waited += 10) await sleep(10);
      if (aborted) {
        send({ type: "auto_retry_end", success: false, attempt, finalError: "Retry cancelled" });
        break;
      }
      send({ type: "message_start", message: { role: "assistant", content: [] } });
    }
    retryFailed = lower.includes("retryfail") && !aborted;
  }

  if (retryFailed || (aborted && retried > 0)) {
    // 重试用完(或等重试时被停):不再输出正文
  } else if (lower.includes("history")) {
    // 会话里在这条之前的用户消息(交接进来的只取 "User message:" 之后那段);这条本身带交接就标 [handoff]
    const own = (text: string) => text.split("User message:\n").at(-1)!.trim();
    const prior = users.slice(0, -1).map((entry) => own(entry.text));
    const text = `history${message.includes("User message:\n") ? "[handoff]" : ""}: ${prior.join(" | ")}`;
    update({ type: "text_start", contentIndex: index });
    update({ type: "text_delta", contentIndex: index, delta: text });
    update({ type: "text_end", contentIndex: index, content: text });
    index += 1;
  } else if (lower.includes("mcp-")) {
    const text = `MCP>${await callMcp(
      lower.includes("mcp-tools") ? "tools/list" : "tools/call",
      lower.includes("mcp-tools") ? {} : { name: "list_threads", arguments: {} },
    )}<MCP`;
    update({ type: "text_start", contentIndex: index });
    update({ type: "text_delta", contentIndex: index, delta: text });
    update({ type: "text_end", contentIndex: index, content: text });
    index += 1;
  } else if (lower.includes("ui")) {
    const request = lower.includes("uiselect")
      ? { method: "select", title: "Pick one", options: ["Allow", "Block"] }
      : lower.includes("uieditor")
        ? { method: "editor", title: "Edit it", prefill: "line 1\nline 2" }
        : lower.includes("uiinput")
          ? { method: "input", title: "Name?", placeholder: "type" }
          : {
              method: "confirm",
              title: "Allow?",
              message: "x",
              ...(lower.includes("uitimeout") ? { timeout: 300 } : {}),
            };
    const uiId = `ui${++uiCount}`;
    const answer = await new Promise<Rec>((resolve) => {
      uiAnswers.set(uiId, resolve);
      // 和真实 pi 一样:到点自己按默认值处理,不告诉客户端
      if ("timeout" in request)
        setTimeout(() => {
          uiAnswers.delete(uiId);
          resolve({ timedOut: true });
        }, request.timeout);
      send({ type: "extension_ui_request", id: uiId, ...request });
    });
    // 超时后多停一会儿,让测试看得到卡片在回合结束前就收掉了
    if (answer["timedOut"] === true) await sleep(400);
    update({ type: "text_start", contentIndex: index });
    const { type: _type, id: _id, ...rest } = answer;
    const text = `ui:${JSON.stringify(rest)}`;
    update({ type: "text_delta", contentIndex: index, delta: text });
    update({ type: "text_end", contentIndex: index, content: text });
    index += 1;
  } else if (lower.includes("long")) {
    update({ type: "text_start", contentIndex: index });
    for (let i = 0; i < 3000; i += 1) {
      update({ type: "text_delta", contentIndex: index, delta: "x" });
      if (i % 200 === 0) await sleep(1);
    }
    update({ type: "text_end", contentIndex: index });
    index += 1;
  } else {
    update({ type: "text_start", contentIndex: index });
    const imageTag = images > 0 ? `<img:${images}>` : "";
    const tag = `${imageTag}${model === MODELS[0] ? "" : `[${model.provider}/${model.id}]`}${thinking === "off" ? "" : `<${thinking}>`}`;
    for (const [n, word] of `echo${resumedSession ? "[resumed]" : ""}${tag}: ${message}`
      .split(" ")
      .entries()) {
      if (aborted && !hangs) break;
      update({ type: "text_delta", contentIndex: index, delta: `${word} ` });
      if (lower.includes("crash") && n === 1) process.exit(1);
      await sleep(20);
    }
    update({ type: "text_end", contentIndex: index });
    index += 1;
  }

  if (hangs) return new Promise<void>(() => {});

  if (lower.includes("wait"))
    for (let waited = 0; steering.length === 0 && !aborted && waited < 3000; waited += 20)
      await sleep(20);
  // deaf:接下插话却不送进回合(模拟回合在送达前就结束了),等一会儿再结束
  if (lower.includes("deaf")) await sleep(400);
  while (steering.length > 0 && !aborted && !lower.includes("deaf")) {
    const steer = steering.shift()!;
    const done = { role: "assistant", content: [], stopReason: "stop" };
    send({ type: "message_end", message: done });
    send({ type: "turn_end", message: done });
    send({ type: "turn_start" });
    const user = { role: "user", content: [{ type: "text", text: steer }] };
    send({ type: "message_start", message: user });
    send({ type: "message_end", message: user });
    users.push({ id: newEntryId(), text: steer });
    send({ type: "message_start", message: { role: "assistant", content: [] } });
    index = 0;
    update({ type: "text_start", contentIndex: index });
    update({ type: "text_delta", contentIndex: index, delta: `steered: ${steer}` });
    update({ type: "text_end", contentIndex: index });
    index += 1;
  }

  if (!aborted && lower.includes("toolimage")) {
    const toolCallId = "call_img";
    const args = { path: join(process.cwd(), "shot.png") };
    send({ type: "tool_execution_start", toolCallId, toolName: "read", args });
    send({
      type: "tool_execution_end",
      toolCallId,
      toolName: "read",
      result: {
        content: [
          { type: "text", text: "Read image file [image/png]" },
          { type: "image", data: PNG_BASE64, mimeType: "image/png" },
        ],
      },
      isError: false,
    });
  } else if (!aborted && lower.includes("edittool")) {
    // edit:结果的 details 里有 pi 算好的整文件 unified diff(行号是真的)
    const toolCallId = "call_edit";
    const args = { path: join(process.cwd(), "big.txt"), edits: [{ oldText: "b", newText: "B" }] };
    update({ type: "toolcall_start", contentIndex: index, id: toolCallId, toolName: "edit" });
    update({
      type: "toolcall_end",
      contentIndex: index,
      toolCall: { id: toolCallId, name: "edit", arguments: args },
    });
    send({ type: "tool_execution_start", toolCallId, toolName: "edit", args });
    send({
      type: "tool_execution_end",
      toolCallId,
      toolName: "edit",
      result: {
        content: [{ type: "text", text: "Successfully replaced 1 block(s)." }],
        details: {
          diff: "...",
          patch: `--- ${args.path}\n+++ ${args.path}\n@@ -41,3 +41,3 @@\n a\n-b\n+B\n c\n`,
          firstChangedLine: 42,
        },
      },
      isError: false,
      durationMs: 7,
    });
  } else if (!aborted && lower.includes("nested")) {
    // codemode 脚本里调的工具:id 是 `<父 id>/<n>`,带 parentToolCallId
    const parent = "call_code";
    send({
      type: "tool_execution_start",
      toolCallId: parent,
      toolName: "codemode",
      args: { code: "x" },
    });
    send({
      type: "tool_execution_start",
      toolCallId: `${parent}/1`,
      toolName: "read",
      args: { path: "a.txt" },
      parentToolCallId: parent,
    });
    send({
      type: "tool_execution_end",
      toolCallId: `${parent}/1`,
      toolName: "read",
      result: { content: [{ type: "text", text: "A" }] },
      isError: false,
      parentToolCallId: parent,
      durationMs: 1,
    });
    send({
      type: "tool_execution_end",
      toolCallId: parent,
      toolName: "codemode",
      result: { content: [{ type: "text", text: "done" }] },
      isError: false,
      durationMs: 2,
    });
  } else if (!aborted && !lower.includes("mcp-") && lower.includes("tool")) {
    const toolCallId = "call_1";
    const args = { path: join(process.cwd(), "pi-created.txt"), content: "hi\n" };
    update({ type: "toolcall_start", contentIndex: index, id: toolCallId, toolName: "write" });
    // 参数一段段写出来:先只有半截路径
    const json = JSON.stringify(args);
    let sent = 0;
    for (const cut of [10, json.indexOf("content"), json.length]) {
      update({ type: "toolcall_delta", contentIndex: index, delta: json.slice(sent, cut) });
      sent = cut;
      await sleep(5);
    }
    update({
      type: "toolcall_end",
      contentIndex: index,
      toolCall: { id: toolCallId, name: "write", arguments: args },
    });
    // 真实 pi 等这条助手消息结束才执行工具:中间留点时间(zulv 趁这时读原来的文件)
    await sleep(50);
    send({ type: "tool_execution_start", toolCallId, toolName: "write", args });
    // 真实 pi 里调用工具的那条助手消息先结束(各带一份用量),工具跑完再有下一条
    if (withUsage)
      send({
        type: "message_end",
        message: { role: "assistant", content: [], stopReason: "toolUse", ...assistantUsage() },
      });
    const failed = lower.includes("toolfail");
    if (!failed) writeFileSync(args.path, args.content);
    send({
      type: "tool_execution_end",
      toolCallId,
      toolName: "write",
      result: { content: [{ type: "text", text: failed ? "boom" : "ok" }] },
      isError: failed,
      durationMs: 3,
    });
  }

  if (aborted) {
    stopReason = "aborted";
    errorMessage = "This operation was aborted";
  } else if (retryFailed) {
    stopReason = "error";
    errorMessage = "529 still overloaded";
  } else if (lower.includes("error")) {
    stopReason = "error";
    errorMessage = "model exploded";
  } else if (lower.includes("length")) {
    stopReason = "length";
  }
  const final = {
    role: "assistant",
    content: [],
    stopReason,
    ...(errorMessage === undefined ? {} : { errorMessage }),
    ...(withUsage ? assistantUsage() : {}),
  };
  send({ type: "message_end", message: final });
  if (retried > 0 && !aborted)
    send({
      type: "auto_retry_end",
      success: !retryFailed,
      attempt: retried,
      ...(retryFailed ? { finalError: errorMessage } : {}),
    });
  send({ type: "turn_end", message: final });
  send({ type: "agent_end", messages: [final] });
  send({ type: "agent_settled", aborted });
  saveSession();
  busy = false;
}

const decoder = new StringDecoder("utf8");
let buffer = "";
process.stdin.on("data", (chunk: Buffer) => {
  buffer += decoder.write(chunk);
  for (let newline = buffer.indexOf("\n"); newline >= 0; newline = buffer.indexOf("\n")) {
    const line = buffer.slice(0, newline).replace(/\r$/, "");
    buffer = buffer.slice(newline + 1);
    if (line.trim() !== "") handle(JSON.parse(line) as Rec);
  }
});

function handle(command: Rec) {
  const id = String(command["id"]);
  switch (command["type"]) {
    case "get_state":
      return respond(id, "get_state", {
        data: {
          model,
          sessionId,
          messageCount: users.length * 2,
          thinkingLevel: thinking,
          autoCompactionEnabled: true,
        },
      });
    case "get_fork_messages":
      if (process.argv.includes("--no-fork"))
        return send({ id, type: "response", command: "get_fork_messages", success: false });
      return respond(id, "get_fork_messages", {
        data: { messages: users.map((entry) => ({ entryId: entry.id, text: entry.text })) },
      });
    case "fork": {
      // 从这条用户消息之前另起一个新会话(新 id),当前进程切过去;原会话不动
      const at = users.findIndex((entry) => entry.id === command["entryId"]);
      if (at === -1)
        return send({
          id,
          type: "response",
          command: "fork",
          success: false,
          error: "Invalid entry ID for forking",
        });
      const text = users[at]!.text;
      users = users.slice(0, at);
      sessionId = `forked-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
      saveSession();
      return respond(id, "fork", { data: { text, cancelled: false } });
    }
    case "get_available_models":
      return respond(id, "get_available_models", {
        data: { models: process.argv.includes("--no-models") ? [] : MODELS },
      });
    case "set_model": {
      const next = MODELS.find(
        (m) => m.provider === command["provider"] && m.id === command["modelId"],
      );
      if (next === undefined)
        return send({
          id,
          type: "response",
          command: "set_model",
          success: false,
          error: `Model not found: ${command["provider"]}/${command["modelId"]}`,
        });
      model = next;
      if (!levelsOf(model).includes(thinking)) thinking = "off";
      return respond(id, "set_model", { data: next });
    }
    case "get_available_thinking_levels":
      return respond(id, "get_available_thinking_levels", { data: { levels: levelsOf(model) } });
    case "set_thinking_level": {
      const level = String(command["level"]);
      if (!levelsOf(model).includes(level))
        return send({
          id,
          type: "response",
          command: "set_thinking_level",
          success: false,
          error: `Unsupported thinking level: ${level}`,
        });
      thinking = level;
      return respond(id, "set_thinking_level");
    }
    case "get_commands":
      if (process.argv.includes("--no-commands"))
        return send({
          id,
          type: "response",
          command: "get_commands",
          success: false,
          error: "Unknown command: get_commands",
        });
      return respond(id, "get_commands", {
        data: {
          commands: [
            {
              name: "fix-tests",
              description: "Fix failing tests",
              source: "prompt",
              sourceInfo: { scope: "project" },
            },
            { name: "skill:review", description: "Review code", source: "skill" },
            { name: "ext", source: "extension" },
          ],
        },
      });
    case "prompt":
      if (/^\/ext(\s|$)/.test(String(command["message"])))
        return respond(id, "prompt", { data: { disposition: "handled" } });
      if (busy)
        return send({
          id,
          type: "response",
          command: "prompt",
          success: false,
          error: "agent is busy",
        });
      busy = true;
      aborted = false;
      respond(id, "prompt", { data: { disposition: "started" } });
      void runPrompt(String(command["message"]), (command["images"] ?? []).length);
      return;
    case "get_session_stats":
      return respond(id, "get_session_stats", {
        data: {
          sessionId,
          tokens: { input: contextTokens, output: 0, total: contextTokens },
          cost: contextTokens / 1_000_000,
          contextUsage: {
            tokens: justCompacted ? null : contextTokens,
            contextWindow: Number((model as Rec)["contextWindow"] ?? 200_000),
            percent: null,
          },
        },
      });
    case "compact": {
      const instructions = command["customInstructions"];
      const result = {
        summary: `pi summary${typeof instructions === "string" ? ` (${instructions})` : ""}`,
        firstKeptEntryId: "e1",
        tokensBefore: contextTokens,
        estimatedTokensAfter: 300,
        // 写摘要花的(--usage 时)
        ...(withUsage
          ? { usage: { input: 1000, output: 60, cacheRead: 0, cacheWrite: 0, totalTokens: 1060 } }
          : {}),
      };
      send({ type: "compaction_start", reason: "manual" });
      setTimeout(() => {
        send({
          type: "compaction_end",
          reason: "manual",
          result,
          aborted: false,
          willRetry: false,
        });
        contextTokens = 300;
        justCompacted = true;
        respond(id, "compact", { data: result });
      }, 10);
      return;
    }
    case "steer":
      steering.push(String(command["message"]));
      return respond(id, "steer", { data: { disposition: "queued" } });
    case "clear_queue": {
      const cleared = steering;
      steering = [];
      return respond(id, "clear_queue", { data: { steering: cleared, followUp: [] } });
    }
    case "abort":
      if (!hangs) aborted = true;
      return respond(id, "abort");
    case "extension_ui_response": {
      uiAnswers.get(id)?.(command);
      uiAnswers.delete(id);
      return;
    }
    default:
      return send({
        id,
        type: "response",
        command: String(command["type"]),
        success: false,
        error: `Unknown command: ${String(command["type"])}`,
      });
  }
}
