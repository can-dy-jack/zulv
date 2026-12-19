import { describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_TRAY_AGENT_LIMIT,
  parsePinnedTrayAgents,
  resolveVisibleTrayAgents,
  toggleTrayAgent,
} from "./trayPrefs.ts";

describe("trayPrefs", () => {
  it("parses valid arrays with deduplication and ignores invalid input", () => {
    expect(parsePinnedTrayAgents(null)).toBeNull();
    expect(parsePinnedTrayAgents("not-json")).toBeNull();
    expect(parsePinnedTrayAgents('{"a":1}')).toBeNull();
    expect(parsePinnedTrayAgents('["codex","copilot","codex","",42]')).toEqual([
      "codex",
      "copilot",
    ]);
    expect(parsePinnedTrayAgents("[]")).toEqual([]);
  });

  it("caps default auto mode to the first N enabled lightweight agents", () => {
    const available = ["a", "b", "c", "d", "e", "f", "g"];
    expect(resolveVisibleTrayAgents(available, null)).toEqual(
      available.slice(0, DEFAULT_TRAY_AGENT_LIMIT),
    );
  });

  it("filters out disabled or removed agents when pinned", () => {
    expect(resolveVisibleTrayAgents(["codex", "kimi"], ["copilot", "kimi", "codex"])).toEqual([
      "kimi",
      "codex",
    ]);
  });

  it("materializes the default visible list before toggling from auto mode", () => {
    const available = ["a", "b", "c", "d", "e", "f"];
    expect(toggleTrayAgent(available, null, "b")).toEqual(["a", "c", "d", "e"]);
    expect(toggleTrayAgent(available, null, "f")).toEqual(["a", "b", "c", "d", "e", "f"]);
  });

  it("adds and removes agents cleanly in pinned mode", () => {
    const available = ["a", "b", "c"];
    expect(toggleTrayAgent(available, ["a"], "c")).toEqual(["a", "c"]);
    expect(toggleTrayAgent(available, ["a", "c"], "a")).toEqual(["c"]);
  });
});
