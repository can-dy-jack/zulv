import type { PluginInfo } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { newEnvRow } from "./addProvider.ts";
import {
  argsFromText,
  checkPairs,
  effectSource,
  effectText,
  enabledIn,
  projectModeOf,
  sortPlugins,
} from "./pluginView.ts";

const plugin = (over: Partial<PluginInfo>): PluginInfo => ({
  name: "p",
  title: "P",
  specVersion: "1.1.0",
  servers: [],
  skills: [],
  hooks: [],
  effects: [],
  issues: [],
  origin: { kind: "directory", path: "/p" },
  contentHash: "h",
  enabled: true,
  failClosed: false,
  autoApprove: false,
  projects: [],
  status: "ok",
  installedAt: "",
  updatedAt: "",
  ...over,
});

describe("pluginView", () => {
  it("reads one argument per line", () => {
    expect(argsFromText("-y\n  @x/server  \n\n--flag\n")).toEqual(["-y", "@x/server", "--flag"]);
  });

  it("shows commands with quoted arguments", () => {
    expect(
      effectText({ kind: "command", source: "mcp:s", command: "node", args: ["a b", "c"] }),
    ).toBe('node "a b" c');
    expect(effectText({ kind: "url", source: "mcp:r", url: "https://a.example" })).toBe(
      "https://a.example",
    );
    expect(effectSource({ kind: "url", source: "hook:Stop", url: "" })).toEqual({
      kind: "hook",
      name: "Stop",
    });
  });

  it("resolves project overrides", () => {
    const p = plugin({ enabled: false, projects: [{ projectId: "a", enabled: true }] });
    expect(projectModeOf(p, "a")).toBe("on");
    expect(projectModeOf(p, "b")).toBe("inherit");
    expect(enabledIn(p, "a")).toBe(true);
    expect(enabledIn(p, "b")).toBe(false);
  });

  it("puts the built-in plugin first", () => {
    expect(
      sortPlugins([
        plugin({ name: "b", title: "B" }),
        plugin({ name: "zulv", title: "zulv", origin: { kind: "builtin" } }),
        plugin({ name: "a", title: "A" }),
      ]).map((item) => item.name),
    ).toEqual(["zulv", "a", "b"]);
  });

  it("checks env names and header names", () => {
    expect(checkPairs([newEnvRow("TOKEN", "x"), newEnvRow("", "ignored")], "env")).toEqual({
      ok: true,
      pairs: [{ name: "TOKEN", value: "x" }],
    });
    expect(checkPairs([newEnvRow("PLUGIN_ROOT", "x")], "env")).toMatchObject({ ok: false });
    expect(checkPairs([newEnvRow("A", "1"), newEnvRow("A", "2")], "env")).toMatchObject({
      error: "duplicate",
    });
    expect(
      checkPairs([newEnvRow("Authorization", "1"), newEnvRow("authorization", "2")], "headers"),
    ).toMatchObject({ error: "duplicate" });
    expect(checkPairs([newEnvRow("Bad Header", "1")], "headers")).toMatchObject({
      error: "invalidName",
    });
  });
});
