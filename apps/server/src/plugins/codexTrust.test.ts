import { describe, expect, it } from "vite-plus/test";
import { mergeCodexConfig } from "./codexTrust.ts";

describe("mergeCodexConfig", () => {
  const ours = { PreToolUse: [{ hooks: [{ type: "command", command: "bridge" }] }] };

  it("appends zulv's handlers after the user's own for the same event", () => {
    const user = JSON.stringify({
      model: "x",
      hooks: { PreToolUse: [{ hooks: [{ type: "command", command: "mine" }] }], Stop: [] },
    });
    expect(mergeCodexConfig(user, ours)).toEqual({
      model: "x",
      hooks: {
        PreToolUse: [
          { hooks: [{ type: "command", command: "mine" }] },
          { hooks: [{ type: "command", command: "bridge" }] },
        ],
        Stop: [],
      },
    });
  });

  it("ignores a missing or unreadable user config", () => {
    expect(mergeCodexConfig(undefined, ours)).toEqual({ hooks: ours });
    expect(mergeCodexConfig("not json", ours)).toEqual({ hooks: ours });
  });
});
