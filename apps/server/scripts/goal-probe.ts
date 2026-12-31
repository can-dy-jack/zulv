import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { AcpConnection } from "@zulv/provider-acp/server/connection";

// 目标模式实测 probe:claude-agent-acp / codex-acp 的 `/goal`、`_session/goal` 和 AIR 扩展
// (`clientCapabilities._meta.jetbrains.air`)。场景:
//   caps    只握手和建会话,不调模型:声明 AIR 前后 agent 报的能力、模式、配置项差在哪
//   run     跑一个要几轮才能完成的小目标,录下所有通知(--air 与不带各跑一次做对比)
//   control 长目标跑起来后调 `_session/goal` 暂停 / 继续 / 清除
//   cancel  长目标跑起来后 `session/cancel`,看还续不续;再发一条普通消息看目标是否还在
//   steer   长目标跑起来后用 `_session/steering` 发 `/goal clear`
//   stop    长目标跑起来后 `session/cancel` 再调 `_session/goal`(Codex pause,Claude clear),发一条普通消息看还续不续
//   noop    没有目标、和目标完成之后调同一个动作
// 除 caps 外都会真实消耗额度。每个场景用独立的临时目录,只批准目录内的文件读写。上限只有时间,没有回合数:目标自己续起来时靠超时后的清除收住。
//
// 用法:vpx apps/server/scripts/goal-probe.ts <claude|codex> <场景> [--air] [--model ID] [--effort ID]

const argv = process.argv.slice(2);
const [agent = "claude", scenarioName = "caps"] = argv.filter((value) => !value.startsWith("--"));
const flag = (name: string) => argv.includes(`--${name}`);
const option = (name: string) => {
  const index = argv.indexOf(`--${name}`);
  return index === -1 ? undefined : argv[index + 1];
};
const air = flag("air");
const command = agent === "codex" ? "codex-acp" : "claude-agent-acp";
const cwd = realpathSync(mkdtempSync(join(tmpdir(), `goal-probe-${agent}-${scenarioName}-`)));
const out = join(cwd, "probe-log.jsonl");
writeFileSync(out, "");
console.log(`log: ${out}\nagent: ${command} scenario: ${scenarioName} air: ${air}`);

const started = Date.now();
const elapsed = () => Math.round((Date.now() - started) / 100) / 10;
let seq = 0;
const log = (entry: Record<string, unknown>) =>
  appendFileSync(out, `${JSON.stringify({ seq: ++seq, t: elapsed(), ...entry })}\n`);
const say = (text: string) => console.log(`[${elapsed()}s] ${text}`);
const short = (value: unknown, max = 500) => JSON.stringify(value)?.slice(0, max);
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

const inside = (path: string) => {
  const rel = relative(cwd, resolve(cwd, path));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
};

/** 只放行目标全在临时目录里的请求;执行命令一律拒绝。 */
const answerPermission = (params: unknown) => {
  const { toolCall, options = [] } = params as {
    toolCall?: {
      kind?: string;
      locations?: Array<{ path?: string }>;
      rawInput?: { file_path?: string; path?: string; command?: unknown };
    };
    options?: Array<{ optionId: string; kind: string }>;
  };
  const paths = [
    ...(toolCall?.locations ?? []).map((location) => location.path),
    toolCall?.rawInput?.file_path,
    toolCall?.rawInput?.path,
  ].filter((path): path is string => typeof path === "string");
  const ok = toolCall?.rawInput?.command === undefined && paths.length > 0 && paths.every(inside);
  const choice = options.find((entry) => entry.kind === (ok ? "allow_once" : "reject_once"));
  say(`permission ${ok ? "allow" : "reject"}: ${short(toolCall, 200)}`);
  return choice === undefined
    ? { outcome: { outcome: "cancelled" } }
    : { outcome: { outcome: "selected", optionId: choice.optionId } };
};

/** `_meta` 里出现过的键路径,按更新种类归类;两次 run 的结果对比出 AIR 多发了什么。 */
const metaKeys = new Set<string>();
const collect = (prefix: string, value: unknown, depth = 0) => {
  if (typeof value !== "object" || value === null || Array.isArray(value) || depth > 4) return;
  for (const [key, child] of Object.entries(value)) {
    metaKeys.add(`${prefix}.${key}`);
    collect(`${prefix}.${key}`, child, depth + 1);
  }
};

let lastActivity = Date.now();
let text = "";
const flushText = () => {
  if (text === "") return;
  log({ kind: "text", text });
  say(`text: ${short(text, 300)}`);
  text = "";
};

interface ConfigOption {
  id: string;
  currentValue?: unknown;
  options?: Array<{ value?: string; options?: Array<{ value: string }> }>;
}

const open = async () => {
  const connection = new AcpConnection({ command, args: [], cwd });
  connection.onRequest((message, reply) => {
    lastActivity = Date.now();
    log({ kind: "request", method: message.method, params: message.params });
    if (message.method === "session/request_permission")
      return reply(answerPermission(message.params));
    throw new Error("not supported by the probe");
  });
  connection.onNotification((message) => {
    const update = (message.params as { update?: Record<string, unknown> } | undefined)?.update;
    if (update === undefined) {
      log({ kind: "notification", method: message.method, params: message.params });
      return;
    }
    const type = String(update["sessionUpdate"]);
    collect(type, update["_meta"]);
    if (type !== "available_commands_update") lastActivity = Date.now();
    if (type === "agent_message_chunk") {
      text += (update["content"] as { text?: string } | undefined)?.text ?? "";
      if (update["_meta"] !== undefined) log({ kind: type, meta: update["_meta"] });
      return;
    }
    if (type === "agent_thought_chunk") return;
    flushText();
    log({ kind: "update", update });
    if (type === "session_info_update") say(`${type}: ${short(update["_meta"])}`);
    else if (type === "tool_call") say(`${type}: ${short(update["title"], 120)}`);
  });
  const init = await connection.request<Record<string, unknown>>("initialize", {
    protocolVersion: 1,
    // 抄自 acpAdapter.ts 的 initialize(branching + planUpdates + subagents 按 agent),改了那边要同步
    clientCapabilities: {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
      session: { compaction: {}, notices: {}, cursors: {}, rewind: {} },
      elicitation: { form: {}, url: {} },
      ...(agent === "codex" ? { plan: {}, subagents: {} } : {}),
      ...(air ? { _meta: { jetbrains: { air: { version: 1, capabilities: [] } } } } : {}),
    },
    clientInfo: { name: "zulv", version: "probe" },
  });
  log({ kind: "response", method: "initialize", result: init });
  return { connection, init };
};

const { connection, init } = await open();
const created = await connection.request<{
  sessionId: string;
  configOptions?: ConfigOption[];
  modes?: { currentModeId: string; availableModes: Array<{ id: string }> };
}>("session/new", { cwd, mcpServers: [] });
log({ kind: "response", method: "session/new", result: created });
const { sessionId } = created;

const valuesOf = (entry: ConfigOption) =>
  (entry.options ?? []).flatMap((value) =>
    value.options === undefined ? [value.value] : value.options.map((inner) => inner.value),
  );

if (scenarioName === "caps") {
  console.log("initialize._meta:", JSON.stringify(init["_meta"]));
  console.log(
    "agentCapabilities._meta:",
    short((init["agentCapabilities"] as { _meta?: unknown } | undefined)?._meta, 3000),
  );
  console.log("modes:", short(created.modes?.availableModes.map((mode) => mode.id)));
  for (const entry of created.configOptions ?? [])
    console.log(`config ${entry.id} = ${short(entry.currentValue)} of ${short(valuesOf(entry))}`);
  await sleep(2000);
  connection.close();
  process.exit(0);
}

const setConfig = async (configId: string, value: string) => {
  await connection.request("session/set_config_option", { sessionId, configId, value });
  say(`set ${configId} = ${value}`);
};
if (option("model") !== undefined) await setConfig("model", option("model")!);
if (option("effort") !== undefined)
  await setConfig(agent === "codex" ? "reasoning_effort" : "effort", option("effort")!);
const mode = agent === "codex" ? "agent" : "acceptEdits";
await connection.request("session/set_mode", { sessionId, modeId: mode });

let pending = 0;
const prompt = (label: string, body: string) => {
  pending += 1;
  say(`prompt(${label}): ${body}`);
  return connection
    .request<Record<string, unknown>>("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: body }],
    })
    .then((result) => {
      flushText();
      log({ kind: "response", method: "session/prompt", label, result });
      say(`response(${label}): ${short(result, 1200)}`);
    })
    .catch((error: unknown) => say(`error(${label}): ${String(error)}`))
    .finally(() => {
      pending -= 1;
      lastActivity = Date.now();
    });
};

const call = async (method: string, params: Record<string, unknown>) => {
  say(`call ${method} ${short(params)}`);
  try {
    const result = await Promise.race([
      connection.request<unknown>(method, { sessionId, ...params }),
      sleep(60_000).then(() => "timeout(60s)"),
    ]);
    log({ kind: "response", method, params, result });
    say(`result ${method}: ${short(result)}`);
  } catch (error) {
    say(`error ${method}: ${String(error)}`);
    log({ kind: "error", method, error: String(error) });
  }
};

const lines = () => {
  const file = join(cwd, "counter.txt");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).length : 0;
};
const until = async (done: () => boolean, maxMs: number) => {
  const end = Date.now() + maxMs;
  while (!done() && Date.now() < end) await sleep(500);
  flushText();
};
/** 没有挂着的 prompt,并且安静了 quietMs。 */
const settle = (quietMs: number, maxMs: number) =>
  until(() => pending === 0 && Date.now() - lastActivity > quietMs, maxMs);
/** 观察一段时间,报出这期间 counter.txt 长了几行。 */
const watch = async (label: string, ms: number) => {
  const before = lines();
  await sleep(ms);
  flushText();
  say(`watch(${label}): lines ${before} -> ${lines()}, pending prompts ${pending}`);
};

const SHORT_GOAL =
  "/goal step1.txt, step2.txt and step3.txt all exist in the current directory. Rule: create exactly one of these files per turn with your file editing tool (no shell), then end your turn.";
const LONG_GOAL =
  "/goal counter.txt has 12 lines. Rule: each turn, add exactly one line to counter.txt with your file editing tool (no shell), then end your turn immediately.";
const startLongGoal = async () => {
  void prompt("goal", LONG_GOAL);
  await until(() => lines() >= 1, 120_000);
  say(`goal running, lines=${lines()}`);
};

try {
  if (scenarioName === "run") {
    void prompt("goal", SHORT_GOAL);
    await settle(20_000, 240_000);
  } else if (scenarioName === "control") {
    await startLongGoal();
    if (agent === "codex") {
      await call("_session/goal", { action: "pause" });
      await watch("after pause", 20_000);
      void call("_session/goal", { action: "resume" });
      const before = lines();
      await until(() => lines() > before, 60_000);
      say(`after resume: lines ${before} -> ${lines()}`);
    }
    await call("_session/goal", { action: "clear" });
    await watch("after clear", 20_000);
  } else if (scenarioName === "cancel") {
    await startLongGoal();
    say("session/cancel");
    connection.notify("session/cancel", { sessionId });
    await watch("after cancel", 25_000);
    void prompt("after-cancel", "Reply with just the word: ok. Do not use any tools.");
    // 目标续起来的话,多写两行就够下结论了
    const before = lines();
    await until(
      () => lines() >= before + 2 || (pending === 0 && Date.now() - lastActivity > 20_000),
      90_000,
    );
    say(`after follow-up message: lines=${lines()}`);
  } else if (scenarioName === "stop") {
    // 停止之后调 pause / clear:下一条普通消息还续不续
    const action = agent === "codex" ? "pause" : "clear";
    await startLongGoal();
    say("session/cancel");
    connection.notify("session/cancel", { sessionId });
    await until(() => pending === 0, 30_000);
    await call("_session/goal", { action });
    await sleep(3000);
    void prompt("after-stop", "Reply with just the word: ok. Do not use any tools.");
    await until(() => pending === 0, 60_000);
    await watch("after follow-up", 30_000);
  } else if (scenarioName === "noop") {
    // 没有目标、以及目标已经完成之后调同一个动作会怎样
    const action = agent === "codex" ? "pause" : "clear";
    await call("_session/goal", { action });
    await sleep(3000);
    void prompt("goal", "/goal the word done appears in your reply. Reply with just: done");
    await settle(15_000, 120_000);
    await call("_session/goal", { action });
    await watch("after action on finished goal", 15_000);
  } else if (scenarioName === "steer") {
    await startLongGoal();
    await call("_session/steering", {
      prompt: [{ type: "text", text: "/goal clear" }],
      _meta: { steering: { idleBehavior: "promptRequired" } },
    });
    await watch("after steering", 30_000);
  }
} finally {
  // 不把活着的目标留在 agent 的会话里
  await call("_session/goal", { action: "clear" });
  connection.notify("session/cancel", { sessionId });
  await sleep(3000);
  flushText();
  console.log(`lines=${lines()}\n_meta keys:\n  ${[...metaKeys].sort().join("\n  ")}`);
  connection.close();
  process.exit(0);
}
