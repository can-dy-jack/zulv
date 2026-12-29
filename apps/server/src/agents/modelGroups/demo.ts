import type { ModelCapabilities } from "@zulv/contracts";
import type { ModelRule } from "./rule.ts";

// 读模型清单时只看得到当前模型的配置项,这里给 demo 的每个模型补齐,没选过的也有强度、上下文和 fast。
// 取值要和 test/fake-agent.ts 的 --zulv-models 一致。
const DEMO_CAPABILITIES: ModelCapabilities = {
  reasoning: true,
  contextWindow: 256_000,
  contextWindows: [256_000, 512_000, 1_000_000],
  thinkingLevels: [
    { id: "low", name: "Low" },
    { id: "medium", name: "Medium" },
    { id: "high", name: "High" },
  ],
  defaultThinkingLevel: "medium",
  speeds: [
    { id: "standard", name: "Standard" },
    { id: "fast", name: "Fast" },
  ],
};

export const demoRule: ModelRule = {
  matches: (agent) => agent.id === "demo",
  capabilitiesOf: (model) => (model.id.startsWith("zulv-") ? DEMO_CAPABILITIES : undefined),
};
