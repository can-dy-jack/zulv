import { chmodSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { createAgentRegistry, findExecutable, splitCommand } from "./agents.ts";
import { openDatabase } from "./db.ts";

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
      "omp",
      "opencode",
      "gemini",
      "demo",
    ]);
    expect(agents.filter((agent) => agent.installed).map((agent) => agent.id)).toEqual(["demo"]);
    expect(defaultAgentId).toBe("demo");
    expect(agents.find((agent) => agent.id === "pi")?.capabilities).toEqual({ approvals: false });
    expect(agents.find((agent) => agent.id === "opencode")?.capabilities).toEqual({
      approvals: true,
    });
  });

  it("only turns pi and demo on by default (like Dispatch, the rest are opt-in)", () => {
    const agents = registry();
    expect(
      agents
        .list()
        .agents.filter((agent) => agent.enabled)
        .map((agent) => agent.id),
    ).toEqual(["pi", "demo"]);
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
    const dir = binDir("pi", "opencode", "gemini");
    const agents = registry({ PATH: dir });
    expect(agents.defaultId()).toBe("pi");
    agents.setEnabled("pi", false);
    // opencode and gemini are installed but off, so the default falls back to demo
    expect(agents.defaultId()).toBe("demo");
    agents.setEnabled("gemini", true);
    expect(agents.defaultId()).toBe("gemini");
    expect(agents.list().agents.find((agent) => agent.id === "gemini")?.installed).toBe(true);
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
    expect(() => agents.remove("pi")).toThrow(/Built-in/);
    expect(() => agents.save({ agentId: "pi", name: "x", kind: "pi", command: "x" })).toThrow(
      /Built-in/,
    );
    expect(() => agents.save({ name: " ", kind: "acp", command: "x" })).toThrow(/name/);
    expect(() => agents.save({ name: "x", kind: "acp", command: "  " })).toThrow(/command/);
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
