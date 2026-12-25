import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AcpConnection } from "@zulv/provider-acp/server/connection";

// qodercli --acp 实测 probe:跑几个极短的真回合(第二个带一次读文件的工具调用),再用新连接
// `session/load` 接回同一个会话跑一回合,把 `session/prompt` 响应和所有非文字通知原样录下来,
// 核对回合末的 credits 在哪儿、是回合增量还是会话累计、接回会话后从哪儿算起。
// 会真实消耗一点点 Qoder credits。
//
// 用法:vpx apps/server/scripts/qoder-probe.ts [--cwd DIR] [--out FILE] [-- <agent command args...>]
//       (默认 `qodercli --acp`)

const argv = process.argv.slice(2);
const separator = argv.indexOf("--");
const own = separator === -1 ? argv : argv.slice(0, separator);
const agentArgs = separator === -1 ? [] : argv.slice(separator + 1);
const option = (name: string, fallback: string) => {
  const index = own.indexOf(name);
  return index === -1 ? fallback : (own[index + 1] ?? fallback);
};
const cwd = option("--cwd", mkdtempSync(join(tmpdir(), "qoder-probe-")));
const out = option("--out", join(cwd, "probe-log.jsonl"));
const [command = "qodercli", ...args] = agentArgs.length === 0 ? ["qodercli", "--acp"] : agentArgs;

const started = Date.now();
let seq = 0;
const log = (entry: Record<string, unknown>) =>
  appendFileSync(out, `${JSON.stringify({ seq: ++seq, t: Date.now() - started, ...entry })}\n`);
writeFileSync(out, "");
writeFileSync(join(cwd, "note.txt"), "zulv probe file\n");
console.log(`log: ${out}\ncwd: ${cwd}\nagent: ${command} ${args.join(" ")}`);

let scenario = "handshake";

const open = async (label: string) => {
  const connection = new AcpConnection({ command, args, cwd });
  connection.onRequest((message, reply) => {
    log({ dir: "in", kind: "request", method: message.method, scenario, params: message.params });
    if (message.method === "session/request_permission") {
      const options = (message.params as { options?: Array<{ optionId: string; kind: string }> })
        .options;
      const allow = options?.find((option) => option.kind === "allow_once") ?? options?.[0];
      reply({ outcome: { outcome: "selected", optionId: allow?.optionId } });
      return;
    }
    throw new Error("not supported by the probe");
  });
  connection.onNotification((message) => {
    const update = (message.params as { update?: Record<string, unknown> } | undefined)?.update;
    if (update === undefined) {
      log({
        dir: "in",
        kind: "notification",
        method: message.method,
        scenario,
        params: message.params,
      });
      return;
    }
    const kind = update["sessionUpdate"];
    if (kind === "agent_message_chunk" || kind === "agent_thought_chunk") {
      if (update["_meta"] !== undefined)
        log({
          dir: "in",
          kind: "notification",
          scenario,
          sessionUpdate: kind,
          meta: update["_meta"],
        });
      return;
    }
    log({ dir: "in", kind: "notification", scenario, update });
    if (kind === "usage_update" || kind === "session_info_update")
      console.log(`  [${scenario}] ${String(kind)}: ${JSON.stringify(update).slice(0, 600)}`);
  });
  const init = await connection.request<Record<string, unknown>>("initialize", {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    clientInfo: { name: "zulv", version: "probe" },
  });
  log({ dir: "in", kind: "response", method: "initialize", connection: label, result: init });
  return connection;
};

const prompt = async (
  connection: AcpConnection,
  sessionId: string,
  label: string,
  text: string,
) => {
  scenario = label;
  const result = await connection.request<Record<string, unknown>>("session/prompt", {
    sessionId,
    prompt: [{ type: "text", text }],
  });
  log({ dir: "in", kind: "response", method: "session/prompt", scenario, result });
  console.log(`[${label}] response: ${JSON.stringify(result).slice(0, 1500)}`);
  await new Promise((resolve) => setTimeout(resolve, 1500));
};

const first = await open("first");
const created = await first.request<{ sessionId: string }>("session/new", { cwd, mcpServers: [] });
const sessionId = created.sessionId;
log({ dir: "in", kind: "response", method: "session/new", result: created });

try {
  await prompt(first, sessionId, "turn", "Reply with just the word: ok");
  await prompt(
    first,
    sessionId,
    "tool",
    "Read note.txt in the current folder and reply with its exact content only.",
  );
  first.close();

  scenario = "load";
  const second = await open("second");
  const loaded = await second.request<Record<string, unknown>>("session/load", {
    sessionId,
    cwd,
    mcpServers: [],
  });
  log({ dir: "in", kind: "response", method: "session/load", result: loaded });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await prompt(second, sessionId, "after-load", "Reply with just the word: done");
  second.close();
} finally {
  first.close();
}
