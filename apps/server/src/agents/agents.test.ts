import { chmodSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { createAgentRegistry, findExecutable, splitCommand } from "./agents.ts";
import { openDatabase } from "../persistence/db.ts";

const FAKE = ["/usr/bin/env", "fake"];

function binDir(...names: string[]): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "zulv-agents-")));
  for (const name of names) {
    const file = join(dir, name);
    writeFileSync(file, "#!/bin/sh\n");
    chmodSync(file, 0o755);
  }
  return dir;
}

const registry = (env: NodeJS.ProcessEnv = { PATH: "" }) =>
  createAgentRegistry({ db: openDatabase(":memory:"), fakeAgentCommand: FAKE, env });

describe("findExecutable", () => {
  it("looks through PATH and checks absolute paths, without running anything", () => {
    const dir = binDir("tool");
    expect(findExecutable("tool", { PATH: dir })).toBe(true);
    expect(findExecutable("missing", { PATH: dir })).toBe(false);
    expect(findExecutable(join(dir, "tool"), { PATH: "" })).toBe(true);
    expect(findExecutable(join(dir, "missing"), { PATH: "" })).toBe(false);
  });
});

describe("agent registry", () => {
  it("lists the built-in presets; only demo is installed without any CLI", () => {
    const { agents, defaultAgentId } = registry().list();
    expect(agents.map((agent) => agent.id)).toEqual([
      "pi",
      "claude",
      "codex",
      "omp",
      "opencode",
      "grok",
      "antigravity",
      "kiro",
      "commandcode",
      "fx",
      "devin",
      "demo",
    ]);
    expect(agents.filter((agent) => agent.installed).map((agent) => agent.id)).toEqual(["demo"]);
    expect(defaultAgentId).toBe("demo");
    expect(agents.find((agent) => agent.id === "pi")?.capabilities).toEqual({ approvals: false });
    expect(agents.find((agent) => agent.id === "opencode")?.capabilities).toEqual({
      approvals: true,
    });
  });

  it("has no demo provider unless a fake agent command is given", () => {
    const agents = createAgentRegistry({ db: openDatabase(":memory:"), env: { PATH: "" } });
    const ids = agents.list().agents.map((agent) => agent.id);
    expect(ids).not.toContain("demo");
    expect(ids).toContain("devin");
    expect(agents.get("demo")).toBeNull();
    expect(agents.defaultId()).toBe("pi");
    agents.add({ source: "builtin", base: "omp" });
    for (const id of ids) agents.setEnabled(id, false);
    expect(agents.defaultId()).toBe("pi");
  });

  it("turns pi, Claude Code, Codex and demo on by default; the rest are opt-in", () => {
    const agents = registry();
    expect(
      agents
        .list()
        .agents.filter((agent) => agent.enabled)
        .map((agent) => agent.id),
    ).toEqual(["pi", "claude", "codex", "demo"]);
    expect(agents.isEnabled("omp")).toBe(false);
    expect(agents.list().agents.find((agent) => agent.id === "omp")?.status).toBe("disabled");
    agents.setEnabled("omp", true);
    expect(agents.isEnabled("omp")).toBe(true);
    agents.setEnabled("pi", false);
    expect(agents.isEnabled("pi")).toBe(false);
    // custom agents are on until switched off
    const { id } = agents.save({ name: "Mine", kind: "acp", command: "my-agent" });
    expect(agents.isEnabled(id)).toBe(true);
  });

  it("reports a missing command as an error, a present one as ready until checked", () => {
    const dir = binDir("pi");
    const { agents } = registry({ PATH: dir }).list();
    expect(agents.find((agent) => agent.id === "pi")).toMatchObject({
      installed: true,
      status: "ready",
      auth: "unknown",
      version: null,
      checkedAt: null,
    });
    const absent = registry()
      .list()
      .agents.find((agent) => agent.id === "pi");
    expect(absent).toMatchObject({
      installed: false,
      status: "error",
      message: "Command not found: pi",
    });
  });

  it("defaults to the first enabled, installed non-demo agent", () => {
    const dir = binDir("pi", "opencode", "omp");
    const agents = registry({ PATH: dir });
    expect(agents.defaultId()).toBe("pi");
    agents.setEnabled("pi", false);
    // opencode and omp are installed but off, so the default falls back to demo
    expect(agents.defaultId()).toBe("demo");
    agents.setEnabled("omp", true);
    expect(agents.defaultId()).toBe("omp");
    expect(agents.list().agents.find((agent) => agent.id === "omp")?.installed).toBe(true);
  });

  it("keeps a manual order, lets unmentioned agents follow, and rejects bad ids", () => {
    const dir = binDir("pi", "claude");
    const agents = registry({ PATH: dir });
    const ids = () => agents.list().agents.map((agent) => agent.id);
    expect(ids().slice(0, 3)).toEqual(["pi", "claude", "codex"]);
    const list = agents.reorder(["codex", "pi"]);
    expect(list.agents.map((agent) => agent.id).slice(0, 3)).toEqual(["codex", "pi", "claude"]);
    // custom agents added later go to the end; the order survives a fresh registry on the same db
    const { id } = agents.save({ name: "Mine", kind: "acp", command: "my-agent" });
    expect(ids().at(-1)).toBe(id);
    expect(() => agents.reorder(["pi", "pi"])).toThrow();
    expect(() => agents.reorder(["nope"])).toThrow();
    expect(ids().slice(0, 2)).toEqual(["codex", "pi"]);
  });

  it("adds, edits and removes custom agents", () => {
    const agents = registry();
    const added = agents.save({ name: " Mine ", kind: "acp", command: "my-agent  --acp" });
    expect(added).toMatchObject({
      name: "Mine",
      kind: "acp",
      command: ["my-agent", "--acp"],
      builtin: false,
      installed: false,
    });
    expect(agents.get(added.id)?.agent.command).toEqual(["my-agent", "--acp"]);

    const edited = agents.save({
      agentId: added.id,
      name: "Renamed",
      kind: "acp",
      command: "other",
    });
    expect(edited).toMatchObject({ id: added.id, name: "Renamed", command: ["other"] });
    expect(() =>
      agents.save({ agentId: added.id, name: "x", kind: "pi", command: "other" }),
    ).toThrow(/kind/);

    agents.remove(added.id);
    expect(agents.get(added.id)).toBeNull();
    expect(() => agents.remove(added.id)).toThrow(/Unknown/);
  });

  it("refuses to change or remove built-ins, and rejects empty input", () => {
    const agents = registry();
    expect(() => agents.save({ agentId: "pi", name: "x", kind: "pi", command: "x" })).toThrow(
      /Built-in/,
    );
    expect(() => agents.save({ name: " ", kind: "acp", command: "x" })).toThrow(/name/);
    expect(() => agents.save({ name: "x", kind: "acp", command: "  " })).toThrow(/command/);
  });

  it("lists only default-on presets until the user adds the others (like Dispatch)", () => {
    const agents = registry();
    const listed = () =>
      agents
        .list()
        .agents.filter((agent) => agent.listed)
        .map((agent) => agent.id);
    expect(listed()).toEqual(["pi", "claude", "codex", "demo"]);
    agents.add({ source: "builtin", base: "omp", agentId: "omp" });
    expect(listed()).toEqual(["pi", "claude", "codex", "omp", "demo"]);
    expect(agents.isEnabled("omp")).toBe(true);
    // 关掉后仍在列表里;重置后才回到向导里
    agents.setEnabled("omp", false);
    expect(listed()).toContain("omp");
    agents.remove("omp");
    expect(listed()).toEqual(["pi", "claude", "codex", "demo"]);
    expect(agents.isEnabled("omp")).toBe(false);
    // 默认开着的预设重置后回到开着
    agents.setEnabled("pi", false);
    agents.remove("pi");
    expect(agents.isEnabled("pi")).toBe(true);
  });

  it("adds extra instances of a preset with their own name and env", () => {
    const agents = registry();
    const added = agents.add({
      source: "builtin",
      base: "claude",
      agentId: "claude_work",
      name: "Claude (work)",
      env: { CLAUDE_CONFIG_DIR: "/tmp/work" },
    });
    expect(added).toMatchObject({
      id: "claude_work",
      name: "Claude (work)",
      source: "builtin",
      base: "claude",
      builtin: false,
      listed: true,
      command: ["claude-agent-acp"],
      envNames: ["CLAUDE_CONFIG_DIR"],
    });
    expect(added.setup?.package).toBe("@agentclientprotocol/claude-agent-acp");
    expect(agents.getEnv("claude_work")).toEqual({ CLAUDE_CONFIG_DIR: "/tmp/work" });
    expect(agents.isEnabled("claude_work")).toBe(true);
    // 只能改名字,命令跟预设走
    expect(
      agents.save({ agentId: "claude_work", name: "W", kind: "acp", command: "ignored" }),
    ).toMatchObject({ name: "W", command: ["claude-agent-acp"] });
    agents.remove("claude_work");
    expect(agents.get("claude_work")).toBeNull();
  });

  it("validates instance ids and env", () => {
    const agents = registry();
    const add = (agentId: string) =>
      agents.add({ source: "builtin", base: "claude", agentId, name: "x" });
    expect(() => add("1bad")).toThrow(/start with a letter/);
    expect(() => add("a".repeat(65))).toThrow(/start with a letter/);
    expect(() => add("opencode")).toThrow(/already exists/);
    add("claude_2");
    expect(() => add("claude_2")).toThrow(/already exists/);
    expect(() => agents.add({ source: "builtin", base: "demo", agentId: "demo_2" })).toThrow(
      /demo/,
    );
    expect(() => agents.add({ source: "builtin", base: "nope" })).toThrow(/Unknown/);
    expect(() => agents.setEnv("claude_2", { "BAD NAME": "x" })).toThrow(/Invalid environment/);
    expect(() => agents.setEnv("missing", {})).toThrow(/Unknown/);
  });

  it("keeps env for default slots and rebuilds the adapter when it changes", () => {
    const agents = registry();
    agents.add({ source: "builtin", base: "omp", agentId: "omp", env: { A: "1" } });
    expect(agents.getEnv("omp")).toEqual({ A: "1" });
    const first = agents.get("omp")!.adapter;
    agents.setEnv("omp", { A: "2" });
    expect(agents.get("omp")!.adapter).not.toBe(first);
    expect(agents.list().agents.find((agent) => agent.id === "omp")?.envNames).toEqual(["A"]);
    agents.remove("omp");
    expect(agents.getEnv("omp")).toEqual({});
  });

  it("adds a local command with a chosen id", () => {
    const agents = registry();
    const added = agents.add({
      source: "command",
      agentId: "mine",
      name: "Mine",
      kind: "pi",
      command: "my-pi",
      env: { K: "v" },
    });
    expect(added).toMatchObject({ id: "mine", kind: "pi", source: "command", command: ["my-pi"] });
    expect(agents.getEnv("mine")).toEqual({ K: "v" });
  });

  it("reuses an adapter until the command changes", () => {
    const agents = registry();
    const { id } = agents.save({ name: "a", kind: "acp", command: "one" });
    const first = agents.get(id)!.adapter;
    expect(agents.get(id)!.adapter).toBe(first);
    agents.save({ agentId: id, name: "a", kind: "acp", command: "two" });
    expect(agents.get(id)!.adapter).not.toBe(first);
  });

  it("splits commands on whitespace", () => {
    expect(splitCommand("  opencode   acp ")).toEqual(["opencode", "acp"]);
    expect(splitCommand(undefined)).toEqual([]);
  });
});
describe("version targets", () => {
  it("looks up opencode in the package of the installed major version", () => {
    const agents = registry();
    agents.add({ source: "builtin", base: "opencode", agentId: "opencode" });
    const target = agents.versionTargets().find((item) => item.agentId === "opencode");
    expect(typeof target?.latest).toBe("function");
    const resolve = target!.latest as (current: string | null) => unknown;
    expect(resolve("1.4.0")).toEqual({ npm: "opencode-ai" });
    expect(resolve("2.4.4")).toEqual({ npm: "@opencode/cli" });
    expect(resolve(null)).toEqual({ npm: "opencode-ai" });
  });
});
