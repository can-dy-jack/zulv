import { fileURLToPath } from "node:url";
import { AcpConnection } from "@zulv/provider-acp/server/connection";

// 用法:node apps/server/scripts/acp-smoke.ts [--cwd DIR] [--cancel-after-ms N] [--prompt TEXT] [-- command args...]
// 默认驱动 test/fake-agent.ts;换成真实 agent:-- claude-agent-acp
const argv = process.argv.slice(2);
const separator = argv.indexOf("--");
const own = separator === -1 ? argv : argv.slice(0, separator);
const agentCommand = separator === -1 ? [] : argv.slice(separator + 1);
const option = (name: string, fallback: string) => {
  const index = own.indexOf(name);
  return index === -1 ? fallback : (own[index + 1] ?? fallback);
};

const cwd = option("--cwd", process.cwd());
const prompt = option("--prompt", "hello write");
const cancelAfterMs = Number(option("--cancel-after-ms", "0"));
const [command, ...args] =
  agentCommand.length > 0
    ? agentCommand
    : [process.execPath, fileURLToPath(new URL("../test/fake-agent.ts", import.meta.url))];

const connection = new AcpConnection({ command: command as string, args, cwd });
let sessionId = "";
let cancelled = false;

connection.onNotification((message) => {
  if (message.method !== "session/update") return;
  const update = (message.params as { update?: Record<string, any> } | undefined)?.update ?? {};
  if (update.sessionUpdate === "agent_message_chunk")
    process.stdout.write(update.content?.text ?? "");
  else console.log(`\n[${update.sessionUpdate}]`, JSON.stringify(update));
});

connection.onRequest((message, reply) => {
  if (message.method !== "session/request_permission") return;
  const params = message.params as { options: { optionId: string; name: string; kind: string }[] };
  console.log("\n[permission]", JSON.stringify(params.options));
  if (cancelled) return reply({ outcome: { outcome: "cancelled" } });
  const choice =
    params.options.find((option) => option.kind.startsWith("allow")) ?? params.options[0];
  reply({ outcome: { outcome: "selected", optionId: choice?.optionId } });
});

try {
  await connection.request("initialize", {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
  });
  const session = await connection.request<{ sessionId: string }>("session/new", {
    cwd,
    mcpServers: [],
  });
  sessionId = session.sessionId;
  if (cancelAfterMs > 0) {
    setTimeout(() => {
      cancelled = true;
      connection.notify("session/cancel", { sessionId });
    }, cancelAfterMs);
  }
  const result = await connection.request<{ stopReason: string }>("session/prompt", {
    sessionId,
    prompt: [{ type: "text", text: prompt }],
  });
  console.log(`\nstopReason: ${result.stopReason}`);
} finally {
  connection.close();
}
