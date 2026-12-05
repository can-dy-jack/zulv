import { fileURLToPath } from "node:url";
import { resolveProvider } from "../src/providers.ts";

// 用法:ZULV_PROVIDER=pi node apps/server/scripts/provider-smoke.ts [--cwd DIR] [--prompt TEXT]
// 直接驱动适配器,打印它产出的 AdapterEvent;不经过数据库和界面。
const argv = process.argv.slice(2);
const option = (name: string, fallback: string) => {
  const index = argv.indexOf(name);
  return index === -1 ? fallback : (argv[index + 1] ?? fallback);
};
const cwd = option("--cwd", process.cwd());
const prompt = option("--prompt", "Reply with the single word pong. Do not use any tools.");
const fakeAgent = fileURLToPath(new URL("../test/fake-agent.ts", import.meta.url));
const provider = resolveProvider(process.env, [process.execPath, fakeAgent]);
console.log(
  `provider: ${provider.description}  capabilities: ${JSON.stringify(provider.adapter.capabilities)}`,
);

const session = await provider.adapter.openSession({ threadId: "smoke", cwd });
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
