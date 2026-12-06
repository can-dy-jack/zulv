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
  it("lists the built-in presets; only demo is available without any installed CLI", () => {
    const { agents, defaultAgentId } = registry().list();
    expect(agents.map((agent) => agent.id)).toEqual(["pi", "omp", "opencode", "gemini", "demo"]);
    expect(agents.filter((agent) => agent.available).map((agent) => agent.id)).toEqual(["demo"]);
    expect(defaultAgentId).toBe("demo");
    expect(agents.find((agent) => agent.id === "pi")?.capabilities).toEqual({ approvals: false });
    expect(agents.find((agent) => agent.id === "opencode")?.capabilities).toEqual({
      approvals: true,
    });
  });

  it("defaults to the first installed non-demo agent", () => {
    const dir = binDir("opencode", "gemini");
    const agents = registry({ PATH: dir });
    expect(agents.defaultId()).toBe("opencode");
    expect(agents.list().agents.find((agent) => agent.id === "opencode")?.available).toBe(true);
  });

  it("adds, edits and removes custom agents", () => {
    const agents = registry();
    const added = agents.save({ name: " Mine ", kind: "acp", command: "my-agent  --acp" });
    expect(added).toMatchObject({
      name: "Mine",
      kind: "acp",
      command: ["my-agent", "--acp"],
      builtin: false,
      available: false,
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
