import { describe, expect, it } from "vite-plus/test";
import { deliveryFor, mergeDeepseekPlugins, mergeOpencodeConfig } from "./deliver.ts";

describe("plugin delivery", () => {
  it("picks a delivery by preset, and Qoder by its command too", () => {
    expect(deliveryFor("claude")?.format).toBe("claude");
    expect(deliveryFor("codex-acp")?.format).toBe("codex");
    expect(deliveryFor("opencode-v2")?.format).toBe("opencode");
    expect(deliveryFor("custom-1", ["/usr/local/bin/qodercli", "--acp"])?.format).toBe("claude");
    expect(deliveryFor("gemini")).toBeUndefined();
    expect(deliveryFor("my-pi", ["/opt/bin/pi"])?.format).toBe("pi");
    expect(deliveryFor("deepseek")?.format).toBe("deepseek");
  });

  it("adds skills and plugins after the user's own opencode config", () => {
    expect(
      mergeOpencodeConfig(JSON.stringify({ model: "x", skills: ["/mine"] }), {
        skills: ["/zulv/a"],
        plugins: ["/zulv/hooks"],
      }),
    ).toEqual({ model: "x", skills: ["/mine", "/zulv/a"], plugins: ["/zulv/hooks"] });
    expect(mergeOpencodeConfig("nope", { skills: [], plugins: ["/p"] })).toEqual({
      plugins: ["/p"],
    });
  });

  it("appends zulv's Cordis plugins after the user's own DEEPSEEK_ACP_PLUGINS", () => {
    expect(
      mergeDeepseekPlugins(JSON.stringify([{ name: "mine" }]), [{ name: "/zulv.mjs" }]),
    ).toEqual([{ name: "mine" }, { name: "/zulv.mjs" }]);
    expect(mergeDeepseekPlugins("{}", [{ name: "/zulv.mjs" }])).toEqual([{ name: "/zulv.mjs" }]);
  });
});
