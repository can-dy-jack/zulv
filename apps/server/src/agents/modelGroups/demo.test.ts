import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import type { AdapterEvent } from "@zulv/provider-core/server/adapter";
import { describe, expect, it } from "vite-plus/test";
import { openDatabase } from "../../persistence/db.ts";
import { saveFetchedModels } from "../agentModels.ts";
import { createAgentRegistry } from "../agents.ts";

const FAKE = fileURLToPath(new URL("../../../test/fake-agent.ts", import.meta.url));

describe("demo models", () => {
  it("offers effort, context sizes and fast mode on every model, and the agent accepts them", async () => {
    const db = openDatabase(":memory:");
    const agents = createAgentRegistry({
      db,
      env: { PATH: "" },
      fakeAgentCommand: [process.execPath, FAKE, "--zulv-models"],
    });
    const { adapter } = agents.get("demo")!;
    saveFetchedModels(db, "demo", await adapter.listModels!({ cwd: tmpdir() }));

    const models = agents.modelState("demo").fetched!.models;
    expect(models.map((model) => model.id)).toEqual(["zulv-mercury-1", "zulv-venus-1"]);
    // venus 没被选过,能力也要和当前模型一样全
    for (const model of models) {
      expect(model.capabilities?.thinkingLevels?.map((l) => l.id)).toEqual([
        "low",
        "medium",
        "high",
      ]);
      expect(model.capabilities?.contextWindows).toEqual([256_000, 512_000, 1_000_000]);
      expect(model.capabilities?.speeds?.map((s) => s.id)).toEqual(["standard", "fast"]);
    }

    const session = await adapter.openSession({
      threadId: "t",
      cwd: tmpdir(),
      model: "zulv-venus-1",
      thinkingLevel: "high",
      contextWindow: 1_000_000,
    });
    try {
      await session.setSpeed!("fast");
      let reply = "";
      await new Promise<void>((resolve) => {
        session.onEvent((event: AdapterEvent) => {
          if (event.type === "item.delta") reply += event.text;
          if (event.type === "item.updated") reply += event.item.text;
          if (event.type === "turn.terminal") resolve();
        });
        session.startTurn({ runId: "r1", text: "hi" });
      });
      expect(reply).toContain("[zulv-venus-1]{high}<fast>: hi");
    } finally {
      session.close();
    }
  });
});
