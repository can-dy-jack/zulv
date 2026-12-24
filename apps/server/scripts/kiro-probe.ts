import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AcpConnection } from "@zulv/provider-acp/server/connection";

// kiro-cli acp 实测 probe:跑两个极短的真回合(第二个带一次读文件的工具调用),
// 把每条 `session_info_update` 原样录下来,核对回合末的 credits(`_meta.kiro.kind = "turn_completion"`
// 的 `promptTurnSummaries`、`"session_usage"` 的会话累计)。会真实消耗一点点 Kiro credits。
//
// 用法:vpx apps/server/scripts/kiro-probe.ts [--cwd DIR] [--out FILE] [-- <agent command args...>]
//       (默认 `kiro-cli acp`)

const argv = process.argv.slice(2);
const separator = argv.indexOf("--");
const own = separator === -1 ? argv : argv.slice(0, separator);
const agentArgs = separator === -1 ? [] : argv.slice(separator + 1);
const option = (name: string, fallback: string) => {
  const index = own.indexOf(name);
  return index === -1 ? fallback : (own[index + 1] ?? fallback);
};
const cwd = option("--cwd", mkdtempSync(join(tmpdir(), "kiro-probe-")));
const out = option("--out", join(cwd, "probe-log.jsonl"));
const [command = "kiro-cli", ...args] = agentArgs.length === 0 ? ["kiro-cli", "acp"] : agentArgs;

const started = Date.now();
let seq = 0;
const log = (entry: Record<string, unknown>) =>
  appendFileSync(out, `${JSON.stringify({ seq: ++seq, t: Date.now() - started, ...entry })}\n`);
writeFileSync(out, "");
writeFileSync(join(cwd, "note.txt"), "zulv probe file\n");
console.log(`log: ${out}\ncwd: ${cwd}\nagent: ${command} ${args.join(" ")}`);

const connection = new AcpConnection({ command, args, cwd });
let scenario = "handshake";
connection.onRequest((message, reply) => {
  log({ dir: "in", kind: "request", method: message.method, scenario, params: message.params });
  if (message.method === "session/request_permission") {
    const options = (message.params as { options?: Array<{ optionId: string; kind: string }> })
      .options;
    const allow = options?.find((option) => option.kind === "allow_once") ?? options?.[0];
    reply({ outcome: { outcome: "selected", optionId: allow?.optionId } });
    return;
  }
  // 别的请求(提问等)抛错,连接会回 -32603
  throw new Error("not supported by the probe");
});
const infos: Array<{ scenario: string; meta: unknown }> = [];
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
  if (update["sessionUpdate"] === "session_info_update") {
    infos.push({ scenario, meta: update["_meta"] });
    log({ dir: "in", kind: "session_info_update", scenario, update });
  } else if (update["sessionUpdate"] !== "agent_message_chunk")
    log({ dir: "in", kind: "notification", scenario, sessionUpdate: update["sessionUpdate"] });
});

const init = await connection.request<Record<string, unknown>>("initialize", {
  protocolVersion: 1,
  clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
  clientInfo: { name: "zulv", version: "probe" },
});
log({ dir: "in", kind: "response", method: "initialize", result: init });
const created = await connection.request<{ sessionId: string }>("session/new", {
  cwd,
  mcpServers: [],
});
const sessionId = created.sessionId;
log({ dir: "in", kind: "response", method: "session/new", result: created });

const prompt = async (label: string, text: string) => {
  scenario = label;
  const result = await connection.request<Record<string, unknown>>("session/prompt", {
    sessionId,
    prompt: [{ type: "text", text }],
  });
  log({ dir: "in", kind: "response", method: "session/prompt", scenario, result });
  // 回合末的 info 可能晚于响应到,等一下
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const mine = infos.filter((info) => info.scenario === label);
  const kinds = mine.map((info) => (info.meta as { kiro?: { kind?: string } })?.kiro?.kind);
  console.log(
    `[${label}] stopReason=${String(result["stopReason"])} infos=${JSON.stringify(kinds)}`,
  );
  for (const info of mine) {
    const kiro = (info.meta as { kiro?: Record<string, unknown> })?.kiro;
    if (kiro?.["kind"] === "turn_completion" || kiro?.["kind"] === "session_usage")
      console.log(`  ${String(kiro["kind"])}: ${JSON.stringify(kiro)}`);
  }
};

try {
  await prompt("turn", "Reply with just the word: ok");
  await prompt(
    "tool",
    "Read note.txt in the current folder and reply with its exact content only.",
  );
} finally {
  scenario = "cleanup";
  await connection.request("_kiro/session/delete", { sessionId }).then(
    () => console.log("session deleted"),
    (error: unknown) => console.log(`session/delete: ${String(error)}`),
  );
  connection.close();
}
