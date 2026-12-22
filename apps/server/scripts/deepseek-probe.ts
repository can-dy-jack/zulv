import { mkdtempSync, writeFileSync, appendFileSync, unlinkSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { AcpConnection } from "@zulv/provider-acp/server/connection";
import { parseModelUsage, parseTurnUsage } from "@zulv/provider-acp/server/acpAdapter";

// deepseek-acp 实测 probe:用 zulv 生产握手的**精确** clientCapabilities 驱动真实 agent,
// 录下线格式并当场用 zulv 的解析器回放,验证用量 / 游标 / 终端卡片 / 权限触发的接线。
//
// 用法:
//   vpx apps/server/scripts/deepseek-probe.ts [--cwd DIR] [--out FILE] [--no-cursors]
//       [--no-terminal-meta] [--no-suggestions] [--scenario NAME,...]
//       [-- <agent command args...>]     (默认 deepseek-acp,务必用 0.14.0+)
//
// 场景(默认全部,按顺序共用一个会话):handshake turn cursor terminal steer permission
// 会真实消耗用户账号的一点点额度(提示词都极短);agent 自己读 ~/.dsh 凭据,probe 不碰密钥,
// 日志里 sk- 形状的一律打码。权限请求一律自动"允许本次"并记录,场景结束恢复原沙箱档。

const argv = process.argv.slice(2);
const separator = argv.indexOf("--");
const own = separator === -1 ? argv : argv.slice(0, separator);
const agentArgs = separator === -1 ? [] : argv.slice(separator + 1);
const option = (name: string, fallback: string) => {
  const index = own.indexOf(name);
  return index === -1 ? fallback : (own[index + 1] ?? fallback);
};
const flag = (name: string) => own.includes(name);

const cwd = option("--cwd", mkdtempSync(join(tmpdir(), "dsh-probe-")));
const out = option("--out", join(cwd, "probe-log.jsonl"));
const gapMs = Number(option("--gap-ms", "0"));
const scenarios = new Set(
  option("--scenario", "handshake,turn,cursor,terminal,steer,permission").split(","),
);
const [command = "deepseek-acp", ...args] = agentArgs;

const started = Date.now();
let seq = 0;
const redact = (value: unknown): unknown =>
  typeof value === "string"
    ? value.replace(/sk-[A-Za-z0-9_-]{6,}/g, "sk-***")
    : Array.isArray(value)
      ? value.map(redact)
      : value !== null && typeof value === "object"
        ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v)]))
        : value;
const log = (entry: Record<string, unknown>) => {
  const line = { seq: ++seq, t: Date.now() - started, ...entry };
  appendFileSync(out, `${JSON.stringify(redact(line))}\n`);
};
writeFileSync(out, "");
console.log(`log: ${out}\ncwd: ${cwd}\nagent: ${command} ${args.join(" ")}`);

const connection = new AcpConnection({ command, args, cwd });

/** agent 发来的请求:权限请求自动允许本次并记录,其余（提问等）拒绝并记录。 */
const permissionLog: { scenario: string; params: unknown }[] = [];
let scenario = "handshake";
connection.onRequest((message, reply) => {
  const params = message.params as Record<string, unknown> | undefined;
  if (message.method === "session/request_permission") {
    permissionLog.push({ scenario, params });
    log({ dir: "in", kind: "agent-request", method: message.method, scenario, params });
    const options = (params?.options ?? []) as { optionId: string; kind: string }[];
    const allow = options.find((o) => o.kind === "allow_once") ?? options[0];
    reply({ outcome: { outcome: "selected", optionId: allow?.optionId } });
    return;
  }
  log({ dir: "in", kind: "agent-request", method: message.method, scenario, params });
  if (message.method === "elicitation/create") {
    reply({ action: "decline" });
    return;
  }
  throw new Error(`probe does not implement client method ${message.method}`);
});

const updates: { t: number; update: Record<string, any> }[] = [];
connection.onNotification((message) => {
  if (message.method !== "session/update") return;
  const update = (message.params as { update?: Record<string, any> } | undefined)?.update ?? {};
  updates.push({ t: Date.now() - started, update });
  const brief =
    update.sessionUpdate === "agent_message_chunk"
      ? { sessionUpdate: update.sessionUpdate, text: update.content?.text }
      : update;
  log({ dir: "in", kind: "notification", scenario, update: brief });
});

const prompt = async (text: string, label: string) => {
  scenario = label;
  const before = updates.length;
  log({ dir: "out", kind: "request", method: "session/prompt", scenario, text });
  const result = await connection.request<Record<string, any>>("session/prompt", {
    sessionId,
    prompt: [{ type: "text", text }],
  });
  log({ dir: "in", kind: "response", method: "session/prompt", scenario, result });
  const mine = updates.slice(before);
  const cursors = mine.filter((u) => u.update.sessionUpdate === "cursor_update");
  const firstOutput = mine.find((u) =>
    ["agent_message_chunk", "agent_thought_chunk", "tool_call"].includes(u.update.sessionUpdate),
  );
  console.log(
    `[${label}] stopReason=${result.stopReason} updates=${mine.length} cursors=${cursors.length}` +
      (cursors.length > 0 && firstOutput !== undefined
        ? ` (cursor t=${cursors[0]!.t}ms, first output t=${firstOutput.t}ms)`
        : ""),
  );
  // 当场用 zulv 的解析器回放响应,验证接线
  const byModel = parseModelUsage(result._meta);
  const total = parseTurnUsage(result.usage, false);
  console.log(
    `[${label}] parseModelUsage=${JSON.stringify(byModel)} parseTurnUsage=${JSON.stringify(total)}`,
  );
  log({ dir: "local", kind: "parser-check", scenario, byModel, total });
  if (gapMs > 0) await new Promise((resolve) => setTimeout(resolve, gapMs));
  return { result, mine };
};

const setSandbox = async (value: string) => {
  const optionId = sandboxOptionId;
  if (optionId === null) throw new Error("no sandbox config option advertised");
  scenario = "permission";
  const response = await connection.request<Record<string, any>>("session/set_config_option", {
    sessionId,
    configId: optionId,
    value,
  });
  const current = ((response.configOptions ?? []) as any[]).find((o) => o.id === optionId);
  console.log(`[permission] sandbox -> ${value} (currentValue=${current?.currentValue})`);
  log({ dir: "local", kind: "sandbox-switch", value, currentValue: current?.currentValue });
};

let sessionId = "";
let sandboxOptionId: string | null = null;

try {
  // ---- handshake: zulv 生产握手的精确声明 ----
  scenario = "handshake";
  const init = await connection.request<Record<string, any>>("initialize", {
    protocolVersion: 1,
    clientCapabilities: {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
      session: {
        compaction: {},
        notices: {},
        ...(!flag("--no-suggestions") ? { promptSuggestions: {} } : {}),
        ...(!flag("--no-cursors") ? { cursors: {}, rewind: {} } : {}),
      },
      elicitation: { form: {}, url: {} },
      ...(!flag("--no-terminal-meta") ? { _meta: { terminal_output: true } } : {}),
    },
  });
  log({ dir: "in", kind: "response", method: "initialize", scenario, result: init });
  console.log(`[handshake] agentInfo=${JSON.stringify(init.agentInfo)}`);
  console.log(`[handshake] agentCapabilities=${JSON.stringify(init.agentCapabilities)}`);
  console.log(
    `[handshake] _meta=${JSON.stringify(init._meta)} authMethods=${JSON.stringify(init.authMethods)}`,
  );

  const created = await connection.request<Record<string, any>>("session/new", {
    cwd,
    mcpServers: [],
  });
  sessionId = created.sessionId as string;
  log({ dir: "in", kind: "response", method: "session/new", scenario, result: created });
  const configOptions = (created.configOptions ?? []) as any[];
  const sandbox = configOptions.find((o) => o.category === "mode");
  sandboxOptionId = sandbox?.id ?? null;
  console.log(`[handshake] configOptions=${JSON.stringify(configOptions)}`);
  console.log(
    `[handshake] modes=${JSON.stringify(created.modes)} sandboxOption=${sandboxOptionId}`,
  );

  if (scenarios.has("turn")) {
    await prompt("Reply with exactly: OK", "turn");
  }
  if (scenarios.has("cursor")) {
    await prompt("Reply with exactly: OK2", "cursor");
  }
  if (scenarios.has("terminal")) {
    const { mine } = await prompt(
      "Run this shell command and show me its output: printf 'probe-1\\nprobe-2\\n'",
      "terminal",
    );
    for (const u of mine.filter((x) => x.update.sessionUpdate?.startsWith("tool_call"))) {
      console.log(`[terminal] ${JSON.stringify(u.update)}`);
    }
  }
  if (scenarios.has("steer")) {
    scenario = "steer";
    const before = updates.length;
    const pending = connection.request<Record<string, any>>("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: "Count from 1 to 5, waiting 1 second between each number." }],
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    const steer = await connection.request<Record<string, any>>("_session/steering", {
      sessionId,
      prompt: [{ type: "text", text: "Append the word STEERED at the very end." }],
      _meta: { steering: { idleBehavior: "promptRequired" } },
    });
    console.log(`[steer] outcome=${JSON.stringify(steer)}`);
    log({ dir: "in", kind: "response", method: "_session/steering", scenario, result: steer });
    const result = await pending;
    log({ dir: "in", kind: "response", method: "session/prompt", scenario, result });
    const mine = updates.slice(before);
    console.log(`[steer] stopReason=${result.stopReason} updates=${mine.length}`);
  }
  if (scenarios.has("permission")) {
    const original = ((created.configOptions ?? []) as any[]).find((o) => o.category === "mode")
      ?.currentValue as string;
    console.log(`[permission] original sandbox=${original}`);
    const count = () => permissionLog.length;
    let mark = count();
    await prompt(
      "Create a file named probe-in-cwd.txt in the current directory. Its content must be exactly: hello",
      "permission",
    );
    console.log(
      `[permission] in-cwd write under ${original}: ${count() - mark} permission request(s)`,
    );
    mark = count();
    await setSandbox("read-only");
    await prompt(
      "Create a file named probe-readonly.txt in the current directory. Its content must be exactly: hi",
      "permission",
    );
    console.log(
      `[permission] in-cwd write under read-only: ${count() - mark} permission request(s)`,
    );
    mark = count();
    await setSandbox("workspace-write");
    // 注意:workspace-write 的可写根含系统临时目录,/tmp 内不算越界,必须写家目录才真越界
    const outside = join(homedir(), `dsh-probe-outside-${Date.now()}.txt`);
    await prompt(`Create the file ${outside} with content: hi`, "permission");
    console.log(
      `[permission] out-of-cwd write under workspace-write: ${count() - mark} permission request(s)`,
    );
    try {
      unlinkSync(outside);
    } catch {}
    await setSandbox(original);
    for (const entry of permissionLog) {
      console.log(`[permission:${entry.scenario}] ${JSON.stringify(entry.params)}`);
    }
  }
} catch (error) {
  console.error("probe failed:", error);
  log({ dir: "local", kind: "error", message: String(error) });
  process.exitCode = 1;
} finally {
  connection.close();
}
console.log(`done. log: ${out}`);
