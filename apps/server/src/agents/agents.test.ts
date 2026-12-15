import { chmodSync, existsSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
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
      "hermes",
      "devin",
      "vibe",
      "deepseek",
      "demo",
    ]);
    expect(agents.filter((agent) => agent.installed).map((agent) => agent.id)).toEqual(["demo"]);
    expect(defaultAgentId).toBe("demo");
    expect(agents.find((agent) => agent.id === "pi")?.capabilities).toEqual({
      approvals: false,
      planMode: "none",
    });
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

  it("manages isolated account profiles, lets explicit env win, and cleans up only managed dirs", () => {
    const dir = binDir("claude-agent-acp", "codex-acp");
    const profilesDir = realpathSync(mkdtempSync(join(tmpdir(), "zulv-profiles-")));
    const customDir = realpathSync(mkdtempSync(join(tmpdir(), "zulv-custom-")));
    const db = openDatabase(":memory:");
    const agents = createAgentRegistry({ db, env: { PATH: dir }, profilesDir });

    const work = agents.add({
      source: "builtin",
      base: "claude",
      agentId: "claude_work",
      name: "Claude (Work)",
      profile: { mode: "managed", shareConfig: true },
    });
    const managedPath = join(profilesDir, "claude_work");
    expect(work.isolation).toMatchObject({
      supported: true,
      canShareConfig: true,
      envVar: "CLAUDE_CONFIG_DIR",
    });
    expect(work.profile).toEqual({
      mode: "managed",
      resolvedPath: managedPath,
      shareConfig: true,
    });
    expect(existsSync(managedPath)).toBe(true);
    expect(agents.launchSpec("claude_work")?.env).toEqual({ CLAUDE_CONFIG_DIR: managedPath });

    // 用户显式填的环境变量优先级高于 profile 注入
    agents.setEnv("claude_work", { CLAUDE_CONFIG_DIR: "/override", EXTRA: "1" });
    expect(agents.launchSpec("claude_work")?.env).toEqual({
      CLAUDE_CONFIG_DIR: "/override",
      EXTRA: "1",
    });

    // 额度探测也会收到隔离变量(以 Codex 验证)
    agents.add({
      source: "builtin",
      base: "codex",
      agentId: "codex_work",
      name: "Codex (Work)",
      profile: { mode: "managed", shareConfig: true },
    });
    const codexTarget = agents.quotaTargets("codex_work")[0];
    expect(codexTarget?.env).toEqual({ CODEX_HOME: join(profilesDir, "codex_work") });

    // setProfile 会重建适配器并持久化
    const beforeAdapter = agents.get("codex_work")!.adapter;
    const updated = agents.setProfile("codex_work", { mode: "custom", path: customDir });
    expect(updated.profile).toEqual({ mode: "custom", path: customDir, resolvedPath: customDir });
    expect(agents.get("codex_work")!.adapter).not.toBe(beforeAdapter);
    expect(agents.launchSpec("codex_work")?.env).toEqual({ CODEX_HOME: customDir });

    // 删除 managed 实例会清理托管目录;删除 custom 实例绝不动用户目录
    agents.remove("claude_work");
    expect(existsSync(managedPath)).toBe(false);
    agents.remove("codex_work");
    expect(existsSync(customDir)).toBe(true);
  });

  it("allows multiple instances of the same ACP Registry agent and reuses its install snapshot", async () => {
    const dir = binDir("copilot-local");
    const profilesDir = realpathSync(mkdtempSync(join(tmpdir(), "zulv-reg-profiles-")));
    const db = openDatabase(":memory:");
    let findCalls = 0;
    const agents = createAgentRegistry({
      db,
      env: { PATH: dir },
      profilesDir,
      acpRegistry: {
        agents: () => Promise.resolve([]),
        search: () => Promise.resolve([]),
        searchListings: () => Promise.resolve([]),
        find: () => {
          findCalls += 1;
          return Promise.resolve(null);
        },
        findBinary: () => Promise.resolve(null),
        version: () => Promise.resolve(null),
      },
    });
    // 预置一个已添加的 Registry 实例(使用本机命令)
    const snapshot = {
      name: "GitHub Copilot",
      package: "github-copilot-cli",
      version: "1.0.0",
      args: ["--acp"],
      env: {},
      website: "https://github.com/features/copilot",
      candidates: ["copilot-local"],
      localCommand: "copilot-local",
    };
    db.prepare(
      `INSERT INTO agents (agent_id, name, kind, command_json, created_at, source, base, install_json, env_json)
       VALUES (?, ?, 'acp', '[]', ?, 'registry', 'github-copilot-cli', ?, '{}')`,
    ).run(
      "github_copilot_cli",
      "GitHub Copilot",
      new Date().toISOString(),
      JSON.stringify(snapshot),
    );

    // 再次 prepare 不传 source 时直接复用已有快照,不联网也不重装
    const prepared = await agents.prepareRegistryAgent("github-copilot-cli");
    expect(prepared).toEqual({
      registryId: "github-copilot-cli",
      version: "1.0.0",
      package: "github-copilot-cli",
      source: "local",
    });
    expect(findCalls).toBe(0);

    // 可以添加第二份实例并开启自动隔离
    const second = agents.add({
      source: "registry",
      base: "github-copilot-cli",
      name: "Copilot (Work)",
      profile: { mode: "managed" },
    });
    expect(second.id).toBe("github_copilot_cli_2");
    expect(second.source).toBe("registry");
    expect(second.base).toBe("github-copilot-cli");
    expect(agents.launchSpec(second.id)?.env).toEqual({
      COPILOT_HOME: join(profilesDir, second.id, "copilot"),
      GH_CONFIG_DIR: join(profilesDir, second.id, "gh"),
    });
  });

  it("marks policy-unsupported Registry entries (archived Kimi CLI) as unsupported with a reason", async () => {
    const listingOf = (id: string, name: string, description: string) => ({
      id,
      name,
      version: "1.0.0",
      description,
      authors: ["Moonshot AI"],
      website: null,
      repository: null,
      kinds: ["npx" as const],
      agent: {
        id,
        name,
        version: "1.0.0",
        description,
        authors: ["Moonshot AI"],
        website: null,
        repository: null,
        distribution: "npx" as const,
        package: "@moonshot-ai/some-package",
        packageVersion: "1.0.0",
        args: ["acp"],
        env: {},
      },
    });
    const listings = [
      listingOf("kimi", "Kimi CLI (Legacy)", "Archived by Moonshot AI. Use Kimi Code instead"),
      listingOf("kimi-code", "Kimi Code", "Moonshot AI's next-gen coding agent"),
    ];
    const agents = createAgentRegistry({
      db: openDatabase(":memory:"),
      env: { PATH: "" },
      acpRegistry: {
        agents: () => Promise.resolve([]),
        search: () => Promise.resolve([]),
        searchListings: () => Promise.resolve(listings),
        find: () => Promise.resolve(null),
        findBinary: () => Promise.resolve(null),
        version: () => Promise.resolve(null),
      },
    });
    const result = await agents.searchRegistry("kimi");
    const legacy = result.agents.find((agent) => agent.id === "kimi");
    const next = result.agents.find((agent) => agent.id === "kimi-code");
    expect(legacy?.supported).toBe(false);
    expect(legacy?.unavailable).toContain("Archived");
    expect(next?.supported).not.toBe(false);
    await expect(agents.prepareRegistryAgent("kimi")).rejects.toThrow("Archived");
    expect(() => agents.add({ source: "registry", base: "kimi", name: "Kimi Legacy" })).toThrow(
      "Archived",
    );
  });

  it("populates distinct account emails for multiple Codex instances via account/read", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "zulv-codex-bin-")));
    const profilesDir = realpathSync(mkdtempSync(join(tmpdir(), "zulv-codex-profiles-")));
    const bin = join(dir, "codex-acp");
    // 假 codex-acp:同时响应 ACP initialize 和 `cli app-server --stdio` 的 account/read,按 CODEX_HOME 返回不同邮箱
    writeFileSync(
      bin,
      `#!${process.execPath}
const rl = require("node:readline").createInterface({ input: process.stdin });
const isAppServer = process.argv.includes("app-server");
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "codex-acp", version: "2.13.0" } } }) + "\\n");
  } else if (isAppServer && msg.method === "account/read") {
    const home = process.env.CODEX_HOME || "";
    const email = home.includes("codex_work") ? "work@corp.com" : "personal@gmail.com";
    const planType = home.includes("codex_work") ? "team" : "plus";
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { account: { type: "chatgpt", email, planType }, requiresOpenaiAuth: true } }) + "\\n");
    process.exit(0);
  }
});
`,
    );
    chmodSync(bin, 0o755);

    const db = openDatabase(":memory:");
    const agents = createAgentRegistry({ db, env: { PATH: dir }, profilesDir });
    agents.add({
      source: "builtin",
      base: "codex",
      agentId: "codex_work",
      name: "Codex Work",
      profile: { mode: "managed", shareConfig: true },
    });

    const first = await agents.refresh("codex", { deep: false });
    const second = await agents.refresh("codex_work", { deep: false });
    expect(first.info.auth).toBe("authenticated");
    expect(first.info.account).toEqual({ label: "personal@gmail.com", detail: "plus" });
    expect(second.info.auth).toBe("authenticated");
    expect(second.info.account).toEqual({ label: "work@corp.com", detail: "team" });
  });

  it("auto-assigns distinct colors for multi-instance providers and lets users customize them", () => {
    const agents = registry();
    // 只有 1 份默认实例时不强加颜色
    expect(agents.list().agents.find((a) => a.id === "codex")?.color).toBeUndefined();

    // 添加第 2、第 3 份 Codex 实例时自动给默认槽和新增实例分配互不相同的颜色
    const second = agents.add({
      source: "builtin",
      base: "codex",
      agentId: "codex_work",
      name: "Codex Work",
    });
    const third = agents.add({
      source: "builtin",
      base: "codex",
      agentId: "codex_team",
      name: "Codex Team",
    });
    const listed = agents.list().agents;
    const c1 = listed.find((a) => a.id === "codex")?.color;
    const c2 = second.color;
    const c3 = third.color;
    expect(c1).toMatch(/^#[0-9a-f]{6}$/);
    expect(c2).toMatch(/^#[0-9a-f]{6}$/);
    expect(c3).toMatch(/^#[0-9a-f]{6}$/);
    expect(new Set([c1, c2, c3]).size).toBe(3);

    // 支持用户修改和校验非法颜色
    const edited = agents.setColor("codex_work", "#EC5F9A");
    expect(edited.color).toBe("#ec5f9a");
    expect(() => agents.setColor("codex_work", "red")).toThrow(/Invalid color/);
  });
});
describe("agent icons", () => {
  // 1x1 PNG
  const PNG = `data:image/png;base64,${Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d,
  ]).toString("base64")}`;

  it("stores a built-in brand or a PNG on a custom command and on a default slot, and clears it", () => {
    const agents = registry();
    agents.add({
      source: "command",
      agentId: "mine",
      name: "Mine",
      kind: "acp",
      command: "mine acp",
    });
    expect(agents.list().agents.find((a) => a.id === "mine")?.icon).toBeUndefined();
    expect(agents.setIcon("mine", "brand:claude").icon).toBe("brand:claude");
    expect(agents.setIcon("mine", PNG).icon).toBe(PNG);
    expect(agents.list().agents.find((a) => a.id === "mine")?.icon).toBe(PNG);
    expect(agents.setIcon("mine", null).icon).toBeUndefined();

    expect(agents.setIcon("codex", "brand:pi").icon).toBe("brand:pi");
    expect(agents.list().agents.find((a) => a.id === "codex")?.icon).toBe("brand:pi");
    agents.remove("codex");
    expect(agents.list().agents.find((a) => a.id === "codex")?.icon).toBeUndefined();
  });

  it("rejects anything that is not a brand key or a real PNG", () => {
    const agents = registry();
    for (const bad of [
      "brand:Has Space",
      "https://example.com/a.png",
      "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
      "data:image/png;base64,bm90IGEgcG5n",
      `data:image/png;base64,${Buffer.alloc(70 * 1024, 1).toString("base64")}`,
    ])
      expect(() => agents.setIcon("codex", bad)).toThrow(/Invalid icon/);
    expect(() => agents.setIcon("nope", "brand:pi")).toThrow(/Unknown agent/);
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
