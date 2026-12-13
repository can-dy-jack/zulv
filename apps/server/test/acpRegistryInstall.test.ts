import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { createAcpRegistry } from "../src/agents/acpRegistry.ts";
import { pickBin } from "../src/agents/agentInstall.ts";
import { createAgentRegistry } from "../src/agents/agents.ts";
import { openDatabase } from "../src/persistence/db.ts";
import { FAKE_AGENT, tempDir } from "./helpers.ts";

// 假的 npm:装一个带 `bin` 字段的包,入口(.bin/fake-acp)转去跑假的 ACP agent。
const FAKE_NPM = `#!/bin/sh
PATH="$PATH:/usr/bin:/bin"
prefix=""; spec=""; scripts="no"
while [ $# -gt 0 ]; do
  case "$1" in --prefix) prefix="$2"; shift 2;; --ignore-scripts) scripts="ignored"; shift;; --*) shift;; *) spec="$1"; shift;; esac
done
name="\${spec%@*}"; version="\${spec##*@}"
mkdir -p "$prefix/node_modules/$name" "$prefix/node_modules/.bin"
printf '{"name":"%s","version":"%s","bin":{"fake-acp":"cli.js"}}' "$name" "$version" > "$prefix/node_modules/$name/package.json"
printf '#!/bin/sh\\nexec %s "$@"\\n' "$FAKE_BIN_EXEC" > "$prefix/node_modules/.bin/fake-acp"
chmod +x "$prefix/node_modules/.bin/fake-acp"
echo "$scripts" > "$prefix/scripts-flag"
`;

const entry = (id: string, version = "1.2.3") => ({
  id,
  name: `Agent ${id}`,
  version: "1.0.0",
  description: "d",
  website: `https://example.com/${id}`,
  distribution: {
    npx: { package: `@acme/${id}@${version}`, args: ["--acp"], env: { FROM_REGISTRY: "1" } },
  },
});

function setup(
  entries: unknown[] = [entry("alpha"), entry("claude-acp")],
  binExec = `${process.execPath} ${FAKE_AGENT}`,
) {
  const bin = tempDir("zulv-fake-bin-");
  for (const [name, body] of [
    ["npm", FAKE_NPM],
    ["node", "#!/bin/sh\n"],
  ] as const) {
    writeFileSync(join(bin, name), body);
    chmodSync(join(bin, name), 0o755);
  }
  const toolsDir = join(tempDir("zulv-tools-"), "tools");
  const agents = createAgentRegistry({
    db: openDatabase(":memory:"),
    fakeAgentCommand: [process.execPath],
    toolsDir,
    env: { PATH: bin, FAKE_BIN_EXEC: binExec },
    acpRegistry: createAcpRegistry({
      fetch: () => Promise.resolve(new Response(JSON.stringify({ version: "1", agents: entries }))),
    }),
  });
  return { agents, toolsDir };
}

describe("pickBin", () => {
  it("picks the only bin, a known candidate, or the package name", () => {
    expect(pickBin("cli.js", "@acme/tool")).toBe("tool");
    expect(pickBin({ only: "x" }, "tool")).toBe("only");
    expect(pickBin({ a: "x", b: "y" }, "@acme/tool-acp", ["b"])).toBe("b");
    expect(pickBin({ a: "x", tool: "y" }, "@acme/tool")).toBe("tool");
    expect(pickBin({ a: "x", b: "y" }, "tool")).toBeNull();
    expect(pickBin({ "../evil": "x" }, "tool")).toBeNull();
    expect(pickBin(undefined, "tool")).toBeNull();
  });
});

describe.skipIf(process.platform === "win32")("ACP Registry providers", () => {
  it("searches without the presets' own registry entries", async () => {
    const { agents } = setup([entry("alpha"), entry("beta"), entry("claude-acp")]);
    const result = await agents.searchRegistry("", 1);
    expect(result.agents.map((agent) => agent.id)).toEqual(["alpha"]);
    expect(result.total).toBe(2);
    expect(result.agents[0]).toMatchObject({ package: "@acme/alpha@1.2.3", name: "Agent alpha" });
    expect(result.unavailable).toBeUndefined();
  });

  it("lists every provider but puts the verified ones first and marks them", async () => {
    const { agents } = setup([entry("alpha"), entry("factory-droid"), entry("codebuddy-code")]);
    const result = await agents.searchRegistry("");
    expect(result.total).toBe(3);
    expect(result.agents.map((agent) => [agent.id, agent.verified])).toEqual([
      ["codebuddy-code", true],
      ["factory-droid", true],
      ["alpha", false],
    ]);
  });

  it("marks cline as verified too", async () => {
    const { agents } = setup([entry("alpha"), entry("cline")]);
    const result = await agents.searchRegistry("");
    expect(result.agents.map((agent) => [agent.id, agent.verified])).toEqual([
      ["cline", true],
      ["alpha", false],
    ]);
  });

  it("lists entries zulv cannot install yet as unsupported, after the installable ones", async () => {
    const uvx = { ...entry("aaa-uvx"), distribution: { uvx: { package: "aaa==1.0.0" } } };
    const unpinned = {
      ...entry("bbb-unpinned"),
      distribution: { npx: { package: "@acme/bbb@latest" } },
    };
    const { agents } = setup([uvx, unpinned, entry("zzz")]);
    const result = await agents.searchRegistry("");
    expect(result.total).toBe(3);
    expect(
      result.agents.map((agent) => [agent.id, agent.distribution, agent.supported, agent.verified]),
    ).toEqual([
      ["zzz", "npx", undefined, false],
      ["aaa-uvx", "uvx", false, false],
      ["bbb-unpinned", "npx", false, false],
    ]);
    expect(result.unavailable).toBeUndefined();
    await expect(agents.prepareRegistryAgent("aaa-uvx")).rejects.toThrow(/not in the ACP Registry/);
  });

  it("reports when zulv cannot install here", async () => {
    const agents = createAgentRegistry({
      db: openDatabase(":memory:"),
      fakeAgentCommand: [process.execPath],
      env: { PATH: "" },
      acpRegistry: createAcpRegistry({
        fetch: () => Promise.resolve(new Response(JSON.stringify({ agents: [entry("alpha")] }))),
      }),
    });
    expect((await agents.searchRegistry("")).unavailable).toMatch(/npm/);
  });

  it("prepares, then adds an instance that runs the installed command", async () => {
    const { agents, toolsDir } = setup();
    expect(() => agents.add({ source: "registry", base: "alpha" })).toThrow(/Prepare/);

    const prepared = await agents.prepareRegistryAgent("alpha");
    expect(prepared).toEqual({
      registryId: "alpha",
      version: "1.2.3",
      source: "download",
      package: "@acme/alpha",
    });
    // 安装脚本对 Registry 的包是开着的
    const flag = join(toolsDir, "registry-alpha", "1.2.3");
    expect(readFileSync(join(flag, "scripts-flag"), "utf8").trim()).toBe("no");

    const added = agents.add({
      source: "registry",
      base: "alpha",
      agentId: "alpha",
      env: { K: "v" },
    });
    expect(added).toMatchObject({
      id: "alpha",
      name: "Agent alpha",
      source: "registry",
      base: "alpha",
      kind: "acp",
      builtin: false,
      listed: true,
      installed: true,
      envNames: ["K"],
      setup: {
        managed: true,
        package: "@acme/alpha",
        version: "1.2.3",
        documentationUrl: "https://example.com/alpha",
      },
    });
    expect(added.command[0]).toBe(join(flag, "node_modules", ".bin", "fake-acp"));
    expect(added.command.slice(1)).toEqual(["--acp"]);

    // 真的能起来:走 ACP 握手读到假 agent 的版本
    const checked = await agents.refresh("alpha", { deep: false });
    expect(checked.info).toMatchObject({ status: "ready", version: "9.9.9" });

    // 同一 Registry 条目支持添加多份实例(如第二个账号),共用同一份安装
    const second = agents.add({
      source: "registry",
      base: "alpha",
      agentId: "alpha_2",
      name: "Alpha Work",
    });
    expect(second).toMatchObject({
      id: "alpha_2",
      name: "Alpha Work",
      source: "registry",
      base: "alpha",
      installed: true,
    });
    expect(second.command).toEqual(added.command);
  });

  it("does not keep an install that cannot start, and reports why", async () => {
    const { agents, toolsDir } = setup(
      [entry("alpha")],
      "sh -c 'echo Missing optional dependency >&2; exit 1'",
    );
    await expect(agents.prepareRegistryAgent("alpha")).rejects.toThrow(/could not start/);
    expect(existsSync(join(toolsDir, "registry-alpha", "1.2.3"))).toBe(false);
    expect(() => agents.add({ source: "registry", base: "alpha" })).toThrow(/Prepare/);
  });

  it("derives an id and refuses unknown or clashing ones", async () => {
    const { agents } = setup([entry("alpha"), entry("2fast")]);
    await agents.prepareRegistryAgent("2fast");
    expect(agents.add({ source: "registry", base: "2fast" }).id).toBe("acp_2fast");
    await agents.prepareRegistryAgent("alpha");
    expect(() => agents.add({ source: "registry", base: "alpha", agentId: "claude" })).toThrow(
      /already exists/,
    );
    await expect(agents.prepareRegistryAgent("nope")).rejects.toThrow(/not in the ACP Registry/);
  });

  it("removes the installed copy with its last instance", async () => {
    const { agents, toolsDir } = setup();
    await agents.prepareRegistryAgent("alpha");
    agents.add({ source: "registry", base: "alpha", agentId: "alpha" });
    agents.add({ source: "registry", base: "alpha", agentId: "alpha_2", name: "Alpha 2" });
    expect(existsSync(join(toolsDir, "registry-alpha"))).toBe(true);
    // 删掉第一份时还有另一份在用:保留安装目录
    agents.remove("alpha");
    expect(agents.get("alpha")).toBeNull();
    expect(existsSync(join(toolsDir, "registry-alpha"))).toBe(true);
    // 删掉最后一份才清理安装目录
    agents.remove("alpha_2");
    expect(agents.get("alpha_2")).toBeNull();
    expect(existsSync(join(toolsDir, "registry-alpha"))).toBe(false);
  });

  it("only lets the name of a registry instance change", async () => {
    const { agents } = setup();
    await agents.prepareRegistryAgent("alpha");
    const added = agents.add({ source: "registry", base: "alpha", agentId: "alpha" });
    const saved = agents.save({
      agentId: "alpha",
      name: "Renamed",
      kind: "acp",
      command: "ignored",
    });
    expect(saved).toMatchObject({ name: "Renamed", command: added.command });
  });

  it("upgrades a registry provider to the latest version and prunes the previous one", async () => {
    let version = "1.2.3";
    const bin = tempDir("zulv-fake-bin-");
    for (const [name, body] of [
      ["npm", FAKE_NPM],
      ["node", "#!/bin/sh\n"],
    ] as const) {
      writeFileSync(join(bin, name), body);
      chmodSync(join(bin, name), 0o755);
    }
    const db = openDatabase(":memory:");
    const toolsDir = join(tempDir("zulv-tools-"), "tools");
    const agents = createAgentRegistry({
      db,
      fakeAgentCommand: [process.execPath],
      toolsDir,
      env: { PATH: bin, FAKE_BIN_EXEC: `${process.execPath} ${FAKE_AGENT}` },
      acpRegistry: createAcpRegistry({
        fetch: () =>
          Promise.resolve(
            new Response(JSON.stringify({ version: "1", agents: [entry("alpha", version)] })),
          ),
      }),
    });
    await agents.prepareRegistryAgent("alpha");
    const added = agents.add({ source: "registry", base: "alpha", agentId: "alpha" });
    expect(added.setup).toMatchObject({ managed: true, canUpgrade: true, version: "1.2.3" });

    version = "1.3.0";
    const result = await agents.upgrade("alpha");
    expect(result).toMatchObject({ upgraded: true, version: "1.3.0" });
    expect(result.info.setup).toMatchObject({ managed: true, canUpgrade: true, version: "1.3.0" });
    expect(existsSync(join(toolsDir, "registry-alpha", "1.3.0"))).toBe(true);
    expect(existsSync(join(toolsDir, "registry-alpha", "1.2.3"))).toBe(false);

    // 已经是最新版时不再重装
    expect(await agents.upgrade("alpha")).toMatchObject({ upgraded: false, version: "1.3.0" });
  });
});
