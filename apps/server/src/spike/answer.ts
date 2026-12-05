import { appendFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { AcpConnection } from "@zulv/provider-acp/server/connection";

interface SessionUpdate {
  readonly sessionUpdate?: string;
  readonly toolCallId?: string;
  readonly status?: string;
  readonly content?: { type?: string; text?: string };
}

interface PermissionOption {
  readonly optionId: string;
  readonly name: string;
  readonly kind: string;
}

const agentPath =
  process.env.ACP_AGENT_PATH ??
  fileURLToPath(
    new URL(
      "/Users/chenkeheng/github-repo/Dispatch/apps/server/scripts/dev-replay-agent.ts",
      import.meta.url,
    ),
  );
const modelId = process.argv[2] ?? "bench-stream";

const connection = new AcpConnection(agentPath);
let userInput: ReturnType<typeof createInterface> | undefined;
const updateCounts = new Map<string, number>();
let activeSessionId: string | undefined;
let interruptCount = 0;

if (process.env.ACP_RECORD === "1") {
  const recordingPath = fileURLToPath(
    new URL("../../../../fixtures/drive-agent-session.ndjson", import.meta.url),
  );
  writeFileSync(recordingPath, "");
  connection.onRawMessage((direction, line) => {
    appendFileSync(recordingPath, `${JSON.stringify({ direction, line })}\n`);
  });
  console.error(`recording: ${recordingPath}`);
}

connection.onNotification((message) => {
  if (message.method !== "session/update") return;

  const params = message.params as { update?: SessionUpdate } | undefined;
  const update = params?.update;
  if (update?.sessionUpdate === undefined) return;

  updateCounts.set(update.sessionUpdate, (updateCounts.get(update.sessionUpdate) ?? 0) + 1);

  if (update.sessionUpdate !== "agent_message_chunk") {
    console.error("sessionUpdate:", update);
  }

  if (
    update.sessionUpdate === "agent_message_chunk" &&
    update.content?.type === "text" &&
    typeof update.content.text === "string"
  ) {
    process.stdout.write(update.content.text);
  }
});

connection.onRequest(async (message, reply) => {
  console.error("agent 发来请求：", message);

  if (message.method !== "session/request_permission") {
    throw new Error(`Unsupported request: ${message.method}`);
  }

  const params = message.params as { options?: ReadonlyArray<PermissionOption> } | undefined;
  const options = params?.options ?? [];

  if (options.length === 0) {
    reply({ outcome: { outcome: "cancelled" } });
    return;
  }

  console.error("\nagent 请求权限：");
  for (const [index, option] of options.entries()) {
    console.error(`${index + 1}. ${option.name} (${option.optionId})`);
  }

  userInput ??= createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const answer = await userInput.question("请选择编号：");
  const selected = options[Number(answer) - 1];

  if (selected === undefined) {
    reply({ outcome: { outcome: "cancelled" } });
    return;
  }

  reply({
    outcome: {
      outcome: "selected",
      optionId: selected.optionId,
    },
  });
});

process.on("SIGINT", () => {
  interruptCount += 1;

  if (interruptCount === 1 && activeSessionId !== undefined) {
    console.error("\n第一次 Ctrl+C：发送 session/cancel");
    connection.notify("session/cancel", {
      sessionId: activeSessionId,
    });
    return;
  }

  console.error("\n第二次 Ctrl+C：强制退出");
  userInput?.close();
  connection.close();
  process.exit(130);
});

async function main() {
  const initialized = await connection.request("initialize", {
    protocolVersion: 1,
    clientCapabilities: {},
  });
  console.error("initialize:", initialized);

  const session = await connection.request<{
    sessionId: string;
    models: {
      currentModelId: string;
      availableModels: Array<{ modelId: string; name: string }>;
    };
  }>("session/new", {
    cwd: process.cwd(),
    mcpServers: [],
  });

  activeSessionId = session.sessionId;

  console.error("sessionId:", session.sessionId);
  console.error("models:", session.models.availableModels);
  console.error("model:", modelId);

  await connection.request("session/set_model", {
    sessionId: session.sessionId,
    modelId,
  });

  const result = await connection.request<{ stopReason: string }>("session/prompt", {
    sessionId: session.sessionId,
    prompt: [{ type: "text", text: "hi" }],
  });

  process.stdout.write("\n");
  console.error("stopReason:", result.stopReason);
  console.error("updateCounts:", Object.fromEntries(updateCounts));
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    userInput?.close();
    connection.close();
  });
