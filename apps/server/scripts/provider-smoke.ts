import { fileURLToPath } from "node:url";
import { createAgentRegistry } from "../src/agents/agents.ts";
import { openDatabase } from "../src/persistence/db.ts";

// 用法:node apps/server/scripts/provider-smoke.ts [--agent ID] [--cwd DIR] [--prompt TEXT](默认 demo)
// 直接驱动适配器,打印它产出的 AdapterEvent;不经过数据库和界面。
const argv = process.argv.slice(2);
const option = (name: string, fallback: string) => {
  const index = argv.indexOf(name);
  return index === -1 ? fallback : (argv[index + 1] ?? fallback);
};
const cwd = option("--cwd", process.cwd());
const prompt = option("--prompt", "Reply with the single word pong. Do not use any tools.");
const fakeAgent = fileURLToPath(new URL("../test/fake-agent.ts", import.meta.url));
const agentId = option("--agent", "demo");
const registry = createAgentRegistry({
  db: openDatabase(":memory:"),
  fakeAgentCommand: [process.execPath, fakeAgent],
});
const resolved = registry.get(agentId);
if (resolved === null) throw new Error(`Unknown agent: ${agentId}`);
console.log(
  `agent: ${resolved.agent.id}  capabilities: ${JSON.stringify(resolved.adapter.capabilities)}`,
);

const session = await resolved.adapter.openSession({ threadId: "smoke", cwd });
const done = new Promise<void>((resolve) => {
  session.onEvent((event) => {
    if (event.type === "item.delta") process.stdout.write(event.text);
    else console.log(`\n[${event.type}]`, JSON.stringify(event));
    if (event.type === "request.opened") {
      const choice = event.options.find((o) => o.kind.startsWith("allow")) ?? event.options[0];
      if (choice !== undefined)
        session.respondToRequest({ nativeKey: event.nativeKey, optionId: choice.optionId });
    }
    if (event.type === "turn.terminal") resolve();
  });
});
session.startTurn({ runId: "smoke-run", text: prompt });
await done;
await session.close();
