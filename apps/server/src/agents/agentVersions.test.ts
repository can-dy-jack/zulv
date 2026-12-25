import type { AgentInfo } from "@zulv/contracts";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  compareVersions,
  createAgentVersions,
  normalizeVersion,
  NpmUnavailableError,
  type NpmRunner,
} from "./agentVersions.ts";
import type { AgentRegistry, LatestResolver, LatestSource, PackageTarget } from "./agents.ts";
import { CLAUDE_PACKAGES, type UpgradePackageSpec, type UpgradePlan } from "./packageUpgrade.ts";
import { FX_PACKAGES, HERMES_PACKAGES, KIRO_PACKAGES } from "./providerPackages.ts";

const info = (id: string, patch: Partial<AgentInfo> = {}): AgentInfo => ({
  id,
  name: id,
  kind: "acp",
  command: [id],
  builtin: false,
  source: "command",
  listed: true,
  envNames: [],
  installed: true,
  enabled: true,
  status: "ready",
  auth: "unknown",
  version: null,
  checkedAt: "2025-01-01T00:00:00.000Z",
  capabilities: { approvals: true },
  models: [],
  favoriteModels: [],
  ...patch,
});

interface Target {
  readonly agentId: string;
  readonly latest: LatestSource | LatestResolver | null;
  readonly underlying?: boolean;
  readonly adapterPackage?: string;
}

function stub(
  agents: AgentInfo[],
  targets: Target[],
  registry: Record<string, string> = {},
  underlying: Record<string, string | null> = {},
) {
  const refreshed: string[] = [];
  const registryCalls: Array<{ id: string; fresh: boolean | undefined }> = [];
  const result = {
    list: () => ({ agents, defaultAgentId: "a" }),
    versionTargets: () => targets,
    refresh: async (id: string) => {
      refreshed.push(id);
      return { info: agents.find((agent) => agent.id === id)!, deferred: false };
    },
    underlyingVersion: async (id: string) => underlying[id] ?? null,
    packageTargets: () => [],
    registryVersion: async (id: string, options?: { fresh?: boolean }) => {
      registryCalls.push({ id, fresh: options?.fresh });
      return registry[id] ?? null;
    },
  } as unknown as AgentRegistry;
  return { registry: result, refreshed, registryCalls };
}

function npmFetch(versions: Record<string, string>, urls: string[] = []) {
  return async (url: string): Promise<Response> => {
    urls.push(url);
    const name = decodeURIComponent(url.replace("https://registry.npmjs.org/", "")).replace(
      /\/latest$/,
      "",
    );
    const version = versions[name];
    return version === undefined
      ? new Response("{}", { status: 404 })
      : new Response(JSON.stringify({ name, version }));
  };
}

describe("compareVersions", () => {
  it("compares numerically, not as strings", () => {
    expect(compareVersions("1.9.0", "1.10.0")).toBeLessThan(0);
    expect(compareVersions("2.0.0", "1.99.99")).toBeGreaterThan(0);
    expect(compareVersions("v1.2.3", "1.2.3")).toBe(0);
  });
  it("ranks a prerelease below its release and orders prerelease identifiers", () => {
    expect(compareVersions("1.0.0-beta.1", "1.0.0")).toBeLessThan(0);
    expect(compareVersions("1.0.0-beta.2", "1.0.0-beta.10")).toBeLessThan(0);
    expect(compareVersions("1.0.0-alpha", "1.0.0-alpha.1")).toBeLessThan(0);
    expect(compareVersions("1.0.0-1", "1.0.0-alpha")).toBeLessThan(0);
  });
  it("ignores build metadata", () => {
    expect(compareVersions("1.0.0+abc", "1.0.0+def")).toBe(0);
  });
  it("returns null when either side is not semver", () => {
    expect(compareVersions("2025.01", "1.0.0")).toBeNull();
    expect(compareVersions("1.0.0", "latest")).toBeNull();
  });
});

describe("normalizeVersion", () => {
  it("keeps clean semver and pulls the version out of a banner", () => {
    expect(normalizeVersion("1.2.3")).toBe("1.2.3");
    expect(normalizeVersion("v2.4.4")).toBe("v2.4.4");
    expect(normalizeVersion("opencode v2.4.4")).toBe("2.4.4");
    expect(normalizeVersion("grok 1.0.104 (c886b8920efa)")).toBe("1.0.104");
    expect(normalizeVersion("pi 1.9.0-beta.2")).toBe("1.9.0-beta.2");
  });
  it("uses the build number in parentheses (Junie), matching what the ACP Registry publishes", () => {
    expect(normalizeVersion("26.12.1 (4289.3)")).toBe("4289.3.0");
    expect(compareVersions(normalizeVersion("26.12.1 (4289.3)")!, "4289.3.0")).toBe(0);
  });
  it("leaves what it cannot read alone, and maps empty to null", () => {
    expect(normalizeVersion("2025.01")).toBe("2025.01");
    expect(normalizeVersion("  ")).toBeNull();
    expect(normalizeVersion(null)).toBeNull();
  });
});
describe("createAgentVersions", () => {
  it("reports outdated, latest and ahead-of-latest agents", async () => {
    const { registry } = stub(
      [
        info("old", { version: "0.1.0" }),
        info("same", { version: "1.0.0" }),
        info("ahead", { version: "3.0.0" }),
      ],
      [
        { agentId: "old", latest: { npm: "old-pkg" } },
        { agentId: "same", latest: { npm: "same-pkg" } },
        { agentId: "ahead", latest: { npm: "ahead-pkg" } },
      ],
    );
    const versions = createAgentVersions({
      agents: registry,
      npm: null,
      fetch: npmFetch({ "old-pkg": "0.2.0", "same-pkg": "1.0.0", "ahead-pkg": "2.0.0" }),
    });
    const { versions: entries } = await versions.list();
    expect(entries).toEqual([
      { agentId: "old", current: "0.1.0", latest: "0.2.0", status: "outdated", source: "npm" },
      { agentId: "same", current: "1.0.0", latest: "1.0.0", status: "latest", source: "npm" },
      { agentId: "ahead", current: "3.0.0", latest: "2.0.0", status: "latest", source: "npm" },
    ]);
  });

  it("compares Junie by build number but keeps its reported version for display", async () => {
    const { registry } = stub(
      [info("junie", { version: "26.12.1 (4289.3)" })],
      [{ agentId: "junie", latest: { registry: "junie" } }],
      { junie: "4289.3.0" },
    );
    const { versions: entries } = await createAgentVersions({ agents: registry, npm: null }).list();
    expect(entries).toEqual([
      {
        agentId: "junie",
        current: "4289.3.0",
        currentLabel: "26.12.1 (4289.3)",
        latest: "4289.3.0",
        status: "latest",
        source: "registry",
      },
    ]);
  });

  it("builds the npm URL for scoped packages and queries a shared source once", async () => {
    const urls: string[] = [];
    const { registry } = stub(
      [info("a", { version: "1.0.0" }), info("b", { version: "1.0.0" })],
      [
        { agentId: "a", latest: { npm: "@scope/pkg" } },
        { agentId: "b", latest: { npm: "@scope/pkg" } },
      ],
    );
    const versions = createAgentVersions({
      agents: registry,
      npm: null,
      fetch: npmFetch({ "@scope/pkg": "1.1.0" }, urls),
    });
    await versions.list();
    expect(urls).toEqual(["https://registry.npmjs.org/@scope%2Fpkg/latest"]);
  });

  it("reads binary-distributed agents from the ACP Registry", async () => {
    const { registry, registryCalls } = stub(
      [info("kiro", { version: "3.8.2" })],
      [{ agentId: "kiro", latest: { registry: "kiro" } }],
      { kiro: "3.10.0" },
    );
    const versions = createAgentVersions({ agents: registry, npm: null, fetch: npmFetch({}) });
    const { versions: entries } = await versions.list({ refresh: true });
    expect(entries[0]).toMatchObject({ latest: "3.10.0", status: "outdated", source: "registry" });
    expect(registryCalls).toEqual([{ id: "kiro", fresh: true }]);
  });

  it("is unknown without a source, without a current version, or when versions are not comparable", async () => {
    const { registry } = stub(
      [
        info("custom", { version: "1.0.0" }),
        info("missing", { installed: false }),
        info("odd", { version: "2025.01" }),
      ],
      [
        { agentId: "custom", latest: null },
        { agentId: "missing", latest: { npm: "pkg" } },
        { agentId: "odd", latest: { npm: "pkg" } },
      ],
    );
    const versions = createAgentVersions({
      agents: registry,
      npm: null,
      fetch: npmFetch({ pkg: "1.0.0" }),
    });
    const { versions: entries } = await versions.list();
    expect(entries.map((entry) => [entry.agentId, entry.status])).toEqual([
      ["custom", "unknown"],
      ["missing", "unknown"],
      ["odd", "unknown"],
    ]);
    expect(entries[0]).not.toHaveProperty("source");
    // 没装的不查最新版本
    expect(entries[1]).toMatchObject({ current: null, latest: null });
  });

  it("keeps the current version and reports the reason when the lookup fails", async () => {
    const { registry } = stub(
      [info("a", { version: "1.0.0" })],
      [{ agentId: "a", latest: { npm: "nope" } }],
    );
    const versions = createAgentVersions({ agents: registry, npm: null, fetch: npmFetch({}) });
    const { versions: entries } = await versions.list();
    expect(entries[0]).toMatchObject({
      current: "1.0.0",
      latest: null,
      status: "unknown",
      source: "npm",
    });
    expect(entries[0]!.message).toContain("404");
  });

  it("rejects package names that could escape the registry path", async () => {
    const urls: string[] = [];
    const { registry } = stub(
      [info("a", { version: "1.0.0" })],
      [{ agentId: "a", latest: { npm: "../evil?x=1" } }],
    );
    const versions = createAgentVersions({
      agents: registry,
      npm: null,
      fetch: npmFetch({}, urls),
    });
    const { versions: entries } = await versions.list();
    expect(urls).toEqual([]);
    expect(entries[0]!.status).toBe("unknown");
  });

  it("reuses the cached latest version until refresh or expiry", async () => {
    const urls: string[] = [];
    let clock = 0;
    const { registry } = stub(
      [info("a", { version: "1.0.0" })],
      [{ agentId: "a", latest: { npm: "pkg" } }],
    );
    const versions = createAgentVersions({
      agents: registry,
      npm: null,
      fetch: npmFetch({ pkg: "1.0.0" }, urls),
      ttlMs: 1000,
      now: () => clock,
    });
    await versions.list();
    clock = 500;
    await versions.list();
    expect(urls).toHaveLength(1);
    await versions.list({ refresh: true });
    expect(urls).toHaveLength(2);
    clock = 2000;
    await versions.list();
    expect(urls).toHaveLength(3);
  });

  it("only handshakes agents that were never checked, unless refreshing", async () => {
    const { registry, refreshed } = stub(
      [info("fresh", { version: "1.0.0" }), info("never", { checkedAt: null })],
      [
        { agentId: "fresh", latest: null },
        { agentId: "never", latest: null },
      ],
    );
    const versions = createAgentVersions({ agents: registry, npm: null, fetch: npmFetch({}) });
    await versions.list();
    expect(refreshed).toEqual(["never"]);
    await versions.list({ refresh: true });
    expect(refreshed).toEqual(["never", "fresh", "never"]);
  });
  it("does not look up agents that are disabled, not installed, or have no readable version", async () => {
    const urls: string[] = [];
    const { registry } = stub(
      [
        info("off", { version: "1.0.0", enabled: false }),
        info("missing", { installed: false, version: "1.0.0" }),
        info("blank", { version: null }),
        info("on", { version: "1.0.0" }),
      ],
      ["off", "missing", "blank", "on"].map((agentId) => ({ agentId, latest: { npm: "pkg" } })),
    );
    const versions = createAgentVersions({
      agents: registry,
      npm: null,
      fetch: npmFetch({ pkg: "1.1.0" }, urls),
    });
    const { versions: entries } = await versions.list();
    expect(urls).toHaveLength(1);
    expect(entries.map((entry) => [entry.agentId, entry.latest, entry.status])).toEqual([
      ["off", null, "unknown"],
      ["missing", null, "unknown"],
      ["blank", null, "unknown"],
      ["on", "1.1.0", "outdated"],
    ]);
    // 没查的不是失败:没有 message
    expect(entries.every((entry) => entry.message === undefined)).toBe(true);
  });
  it("compares a version printed inside a banner", async () => {
    const { registry } = stub(
      [info("a", { version: "grok 1.0.104 (c886b89)" })],
      [{ agentId: "a", latest: { npm: "pkg" } }],
    );
    const versions = createAgentVersions({
      agents: registry,
      npm: null,
      fetch: npmFetch({ pkg: "1.0.106" }),
    });
    const { versions: entries } = await versions.list();
    expect(entries[0]).toMatchObject({ current: "1.0.104", latest: "1.0.106", status: "outdated" });
  });
  it("picks the source from the installed version (opencode 1.x and 2.x ship in different packages)", async () => {
    const urls: string[] = [];
    const pick: LatestResolver = (current) => ({
      npm: Number(current?.split(".")[0]) >= 2 ? "v2-pkg" : "v1-pkg",
    });
    const { registry } = stub(
      [info("old", { version: "1.4.0" }), info("new", { version: "2.4.4" })],
      [
        { agentId: "old", latest: pick },
        { agentId: "new", latest: pick },
      ],
    );
    const versions = createAgentVersions({
      agents: registry,
      npm: null,
      fetch: npmFetch({ "v1-pkg": "1.19.6", "v2-pkg": "2.5.1" }, urls),
    });
    const { versions: entries } = await versions.list();
    expect(entries.map((entry) => [entry.agentId, entry.latest, entry.status])).toEqual([
      ["old", "1.19.6", "outdated"],
      ["new", "2.5.1", "outdated"],
    ]);
  });
  describe("npm", () => {
    const one = () =>
      stub([info("a", { version: "1.0.0" })], [{ agentId: "a", latest: { npm: "@scope/pkg" } }]);
    it("asks `npm view` so the user's registry config applies, and does not touch the network itself", async () => {
      const calls: ReadonlyArray<string>[] = [];
      const npm: NpmRunner = async (args) => {
        calls.push(args);
        return '"1.2.0"\n';
      };
      const urls: string[] = [];
      const versions = createAgentVersions({
        agents: one().registry,
        npm,
        fetch: npmFetch({}, urls),
      });
      const { versions: entries } = await versions.list();
      expect(calls).toEqual([["view", "@scope/pkg@latest", "version", "--json"]]);
      expect(urls).toEqual([]);
      expect(entries[0]).toMatchObject({ latest: "1.2.0", status: "outdated", source: "npm" });
    });
    it("takes the last entry when npm answers with a list", async () => {
      const versions = createAgentVersions({
        agents: one().registry,
        npm: async () => '["1.1.0","1.3.0"]',
        fetch: npmFetch({}),
      });
      expect((await versions.list()).versions[0]).toMatchObject({ latest: "1.3.0" });
    });
    it("falls back to the registry only when npm is not installed", async () => {
      const urls: string[] = [];
      const versions = createAgentVersions({
        agents: one().registry,
        npm: async () => {
          throw new NpmUnavailableError();
        },
        fetch: npmFetch({ "@scope/pkg": "1.5.0" }, urls),
      });
      expect((await versions.list()).versions[0]).toMatchObject({ latest: "1.5.0" });
      expect(urls).toHaveLength(1);
    });
    it("reports an npm failure as is instead of bypassing the user's config via the public registry", async () => {
      const urls: string[] = [];
      const versions = createAgentVersions({
        agents: one().registry,
        npm: async () => {
          throw new Error("E401 unauthorized");
        },
        fetch: npmFetch({ "@scope/pkg": "9.9.9" }, urls),
      });
      const [entry] = (await versions.list()).versions;
      expect(entry).toMatchObject({
        latest: null,
        status: "unknown",
        message: "E401 unauthorized",
      });
      expect(urls).toEqual([]);
    });
  });
  it("caches a failed lookup briefly so an offline machine is not retried on every open", async () => {
    let calls = 0;
    let clock = 0;
    const { registry } = stub(
      [info("a", { version: "1.0.0" })],
      [{ agentId: "a", latest: { npm: "pkg" } }],
    );
    const versions = createAgentVersions({
      agents: registry,
      npm: async () => {
        calls += 1;
        if (calls === 1) throw new Error("ETIMEDOUT");
        return '"1.1.0"';
      },
      ttlMs: 10_000,
      failureTtlMs: 100,
      now: () => clock,
    });
    expect((await versions.list()).versions[0]).toMatchObject({ message: "ETIMEDOUT" });
    clock = 50;
    expect((await versions.list()).versions[0]).toMatchObject({ message: "ETIMEDOUT" });
    expect(calls).toBe(1);
    clock = 150;
    expect((await versions.list()).versions[0]).toMatchObject({ latest: "1.1.0" });
    expect(calls).toBe(2);
    // 手动检查不看缓存
    await versions.list({ refresh: true });
    expect(calls).toBe(3);
  });
  it("shares one in-flight lookup between concurrent callers", async () => {
    let calls = 0;
    const { registry } = stub(
      [info("a", { version: "1.0.0" })],
      [{ agentId: "a", latest: { npm: "pkg" } }],
    );
    const versions = createAgentVersions({
      agents: registry,
      npm: async () => {
        calls += 1;
        await new Promise((resolve) => setTimeout(resolve, 10));
        return '"1.0.0"';
      },
    });
    await Promise.all([versions.list(), versions.list(), versions.list()]);
    expect(calls).toBe(1);
  });
  describe("adapters", () => {
    const claude = (version: string | null, underlying: Record<string, string | null>) =>
      stub(
        [info("claude", { version })],
        [
          {
            agentId: "claude",
            latest: { npm: "claude-code" },
            underlying: true,
            adapterPackage: "claude-agent-acp",
          },
        ],
        {},
        underlying,
      );
    it("compares the program behind the adapter, and the adapter package on its own", async () => {
      const { registry } = claude("0.113.0", { claude: "2.1.331" });
      const versions = createAgentVersions({
        agents: registry,
        npm: null,
        fetch: npmFetch({ "claude-code": "2.1.337", "claude-agent-acp": "0.116.0" }),
      });
      const [entry] = (await versions.list()).versions;
      expect(entry).toEqual({
        agentId: "claude",
        current: "2.1.331",
        latest: "2.1.337",
        status: "outdated",
        source: "npm",
        adapter: {
          package: "claude-agent-acp",
          current: "0.113.0",
          latest: "0.116.0",
          status: "outdated",
        },
      });
    });
    it("counts a newer adapter as an update even when the program itself is current", async () => {
      const { registry } = claude("0.113.0", { claude: "2.1.337" });
      const versions = createAgentVersions({
        agents: registry,
        npm: null,
        fetch: npmFetch({ "claude-code": "2.1.337", "claude-agent-acp": "0.116.0" }),
      });
      const [entry] = (await versions.list()).versions;
      expect(entry).toMatchObject({ latest: "2.1.337", status: "outdated" });
      expect(entry!.adapter).toMatchObject({ status: "outdated" });
    });
    it("keeps the program's verdict when the adapter lookup fails", async () => {
      const { registry } = claude("0.113.0", { claude: "2.1.331" });
      const versions = createAgentVersions({
        agents: registry,
        npm: null,
        fetch: npmFetch({ "claude-code": "2.1.337" }),
      });
      const [entry] = (await versions.list()).versions;
      expect(entry).toMatchObject({ status: "outdated", latest: "2.1.337" });
      expect(entry!.message).toBeUndefined();
      expect(entry!.adapter).toMatchObject({
        current: "0.113.0",
        latest: null,
        status: "unknown",
      });
      expect(entry!.adapter!.message).toContain("404");
    });
    it("does not compare the adapter version when the program's own version cannot be read", async () => {
      const urls: string[] = [];
      const { registry } = claude("0.113.0", {});
      const versions = createAgentVersions({
        agents: registry,
        npm: null,
        fetch: npmFetch({ "claude-code": "2.1.337", "claude-agent-acp": "0.113.0" }, urls),
      });
      const [entry] = (await versions.list()).versions;
      expect(entry).toMatchObject({ current: null, latest: null, status: "unknown" });
      // 适配器本身还是查的
      expect(entry!.adapter).toMatchObject({
        current: "0.113.0",
        latest: "0.113.0",
        status: "latest",
      });
      expect(urls.some((url) => url.includes("claude-code"))).toBe(false);
    });
    it("has no adapter section for agents that are not behind an adapter", async () => {
      const { registry } = stub(
        [info("pi", { version: "1.9.0" })],
        [{ agentId: "pi", latest: { npm: "pi-pkg" } }],
      );
      const versions = createAgentVersions({
        agents: registry,
        npm: null,
        fetch: npmFetch({ "pi-pkg": "1.9.0" }),
      });
      expect((await versions.list()).versions[0]).not.toHaveProperty("adapter");
    });
    it("does not look anything up for a disabled adapter-backed agent", async () => {
      const urls: string[] = [];
      const { registry } = stub(
        [info("claude", { version: "0.113.0", enabled: false })],
        [
          {
            agentId: "claude",
            latest: { npm: "claude-code" },
            underlying: true,
            adapterPackage: "claude-agent-acp",
          },
        ],
        {},
        { claude: "2.1.331" },
      );
      const versions = createAgentVersions({
        agents: registry,
        npm: null,
        fetch: npmFetch({}, urls),
      });
      const [entry] = (await versions.list()).versions;
      expect(urls).toEqual([]);
      expect(entry!.adapter).toMatchObject({ current: "0.113.0", latest: null, status: "unknown" });
    });
  });
});

describe("package upgrades", () => {
  const acpSpec = CLAUDE_PACKAGES.find((spec) => spec.id === "acp")!;
  const cliSpec = CLAUDE_PACKAGES.find((spec) => spec.id === "cli")!;
  /** 磁盘上搭一个 nvm 式的 npm 全局适配器和一个原生安装的 claude。 */
  function layout() {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "zulv-pkg-upgrade-")));
    const prefix = join(root, "node");
    const pkg = join(prefix, "lib", "node_modules", "@agentclientprotocol", "claude-agent-acp");
    mkdirSync(join(pkg, "dist"), { recursive: true });
    mkdirSync(join(prefix, "bin"), { recursive: true });
    const writeAcp = (version: string) =>
      writeFileSync(
        join(pkg, "package.json"),
        JSON.stringify({ name: "@agentclientprotocol/claude-agent-acp", version }),
      );
    writeAcp("0.119.0");
    writeFileSync(join(pkg, "dist", "index.js"), "");
    symlinkSync(join(pkg, "dist", "index.js"), join(prefix, "bin", "claude-agent-acp"));
    // 前缀自带的 npm(nvm 那样);升级时用它
    writeFileSync(join(prefix, "bin", "npm"), "#!/bin/sh\n", { mode: 0o755 });
    const versions = join(root, ".local", "share", "claude", "versions");
    mkdirSync(versions, { recursive: true });
    mkdirSync(join(root, ".local", "bin"), { recursive: true });
    const claude = join(root, ".local", "bin", "claude");
    const pointClaude = (version: string) => {
      writeFileSync(join(versions, version), "");
      rmSync(claude, { force: true });
      symlinkSync(join(versions, version), claude);
    };
    pointClaude("2.1.351");
    return { acp: join(prefix, "bin", "claude-agent-acp"), claude, prefix, writeAcp, pointClaude };
  }
  function setup(disk: ReturnType<typeof layout>, nativeLatest = "2.1.358") {
    const cli = { ...cliSpec, native: { ...cliSpec.native!, latest: async () => nativeLatest } };
    const targets: PackageTarget[] = [
      {
        spec: acpSpec,
        command: disk.acp,
        managed: false,
        inUse: true,
        bundled: "2.1.355",
        env: {},
      },
      { spec: cli, command: disk.claude, managed: false, inUse: false, env: {} },
    ];
    const { registry, refreshed } = stub(
      [info("claude", { version: "0.119.0" })],
      [{ agentId: "claude", latest: { npm: "@anthropic-ai/claude-code" }, underlying: true }],
      {},
      { claude: "2.1.355" },
    );
    (registry as { packageTargets: unknown }).packageTargets = () => targets;
    const plans: UpgradePlan[] = [];
    return { registry, refreshed, plans };
  }
  const fetch = npmFetch({
    "@agentclientprotocol/claude-agent-acp": "0.120.0",
    "@anthropic-ai/claude-code": "2.1.358",
  });

  it("lists each package with how it was installed and how it would be upgraded", async () => {
    const disk = layout();
    const { registry } = setup(disk);
    const versions = createAgentVersions({ agents: registry, npm: null, fetch });
    const [entry] = (await versions.list()).versions;
    expect(entry!.status).toBe("outdated");
    expect(entry!.packages).toMatchObject([
      {
        id: "acp",
        method: "npm",
        current: "0.119.0",
        latest: "0.120.0",
        status: "outdated",
        canUpgrade: true,
        inUse: true,
        bundled: "2.1.355",
      },
      {
        id: "cli",
        method: "native",
        current: "2.1.351",
        latest: "2.1.358",
        status: "outdated",
        canUpgrade: true,
        inUse: false,
        command: `${disk.claude} update`,
      },
    ]);
    expect(entry!.packages![0]!.command).toBe(
      `${disk.prefix}/bin/npm install -g --prefix ${disk.prefix} --no-fund --no-audit --include=optional @agentclientprotocol/claude-agent-acp@latest`,
    );
  });

  it("runs the plan, checks the version moved and re-handshakes the provider", async () => {
    const disk = layout();
    const { registry, refreshed, plans } = setup(disk);
    const versions = createAgentVersions({
      agents: registry,
      npm: null,
      fetch,
      runPlan: async (plan) => {
        plans.push(plan);
        if (plan.args[0] === "update") disk.pointClaude("2.1.358");
        else disk.writeAcp("0.120.0");
      },
    });
    await expect(versions.upgradePackage("claude", "cli")).resolves.toEqual({
      upgraded: true,
      version: "2.1.358",
    });
    await expect(versions.upgradePackage("claude", "acp")).resolves.toEqual({
      upgraded: true,
      version: "0.120.0",
    });
    expect(plans.map((plan) => plan.args[0])).toEqual(["update", "install"]);
    expect(refreshed).toContain("claude");
    const [entry] = (await versions.list()).versions;
    expect(entry!.packages!.map((item) => item.status)).toEqual(["latest", "latest"]);
  });

  it("fails when the command exits cleanly but nothing changed", async () => {
    const disk = layout();
    const { registry } = setup(disk);
    const versions = createAgentVersions({
      agents: registry,
      npm: null,
      fetch,
      runPlan: async () => {},
    });
    await expect(versions.upgradePackage("claude", "cli")).rejects.toThrow(/still 2\.1\.351/);
  });

  it("does nothing when already on the latest version", async () => {
    const disk = layout();
    const { registry, plans } = setup(disk, "2.1.351");
    const versions = createAgentVersions({
      agents: registry,
      npm: null,
      fetch,
      runPlan: async (plan) => void plans.push(plan),
    });
    await expect(versions.upgradePackage("claude", "cli")).resolves.toEqual({
      upgraded: false,
      version: "2.1.351",
    });
    expect(plans).toEqual([]);
  });
});

describe("package upgrades of providers that are not on npm", () => {
  const fxSpec = FX_PACKAGES[0]!;
  const kiroSpec = KIRO_PACKAGES[0]!;
  const hermesSpec = HERMES_PACKAGES[0]!;
  /** 一个官方安装器装的单文件二进制(fx、kiro-cli 那样),版本只能问 `--version`。 */
  function binary(name: string) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "zulv-native-upgrade-")));
    mkdirSync(join(root, "bin"), { recursive: true });
    const path = join(root, "bin", name);
    writeFileSync(path, "", { mode: 0o755 });
    return path;
  }
  function setup(targets: PackageTarget[], agentLatest: LatestSource | null = null) {
    const { registry } = stub(
      [info("a", { version: "1.0.0" })],
      [{ agentId: "a", latest: agentLatest }],
      { kiro: "3.13.0" },
    );
    (registry as { packageTargets: unknown }).packageTargets = () => targets;
    return registry;
  }
  const withLatest = (spec: UpgradePackageSpec, version: string): UpgradePackageSpec => ({
    ...spec,
    native: { ...spec.native!, latest: async () => version },
  });

  it("reads a dev build's version without its commit, and asks the official release line", async () => {
    const fx = binary("fx");
    const registry = setup([
      { spec: withLatest(fxSpec, "0.0.22"), command: fx, managed: false, inUse: true, env: {} },
    ]);
    const versions = createAgentVersions({
      agents: registry,
      npm: null,
      fetch: npmFetch({}),
      binaryVersion: async () => "0.0.21-4a9d0f8 (dev)",
    });
    const [entry] = (await versions.list()).versions;
    expect(entry!.packages).toMatchObject([
      {
        method: "native",
        current: "0.0.21",
        latest: "0.0.22",
        status: "outdated",
        canUpgrade: true,
        command: `${fx} upgrade --json`,
      },
    ]);
  });

  it("passes on what the tool said when it exits cleanly without upgrading", async () => {
    const fx = binary("fx");
    const registry = setup([
      { spec: withLatest(fxSpec, "0.0.22"), command: fx, managed: false, inUse: true, env: {} },
    ]);
    const versions = createAgentVersions({
      agents: registry,
      npm: null,
      fetch: npmFetch({}),
      binaryVersion: async () => "0.0.21",
      runPlan: async () => "Another update is already in progress; skipping.",
    });
    await expect(versions.upgradePackage("a", "cli")).rejects.toThrow(
      /still 0\.0\.21\. It said: Another update is already in progress; skipping\./,
    );
  });

  it("compares zulv's own copy with the provider's source, not npm", async () => {
    const kiro = binary("kiro-cli");
    const urls: string[] = [];
    const registry = setup(
      [{ spec: kiroSpec, command: kiro, managed: true, inUse: true, env: {} }],
      { registry: "kiro" },
    );
    const versions = createAgentVersions({
      agents: registry,
      npm: null,
      fetch: npmFetch({}, urls),
      binaryVersion: async () => "kiro-cli 3.8.2",
    });
    const [entry] = (await versions.list()).versions;
    expect(entry!.packages).toMatchObject([
      { method: "managed", current: "3.8.2", latest: "3.13.0", status: "outdated" },
    ]);
    expect(urls).toEqual([]);
  });

  it("only suggests a command when zulv will not run it and has nothing to compare with", async () => {
    const hermes = binary("hermes");
    const registry = setup([
      { spec: hermesSpec, command: hermes, managed: false, inUse: true, env: {} },
    ]);
    const versions = createAgentVersions({
      agents: registry,
      npm: null,
      fetch: npmFetch({}),
      binaryVersion: async () => "Hermes Agent v1.0.4 (2026.9.24) · stable",
    });
    const [entry] = (await versions.list()).versions;
    const [item] = entry!.packages!;
    expect(item).toMatchObject({
      method: "manual",
      current: "1.0.4",
      latest: null,
      status: "unknown",
      canUpgrade: false,
      command: "hermes update",
    });
    expect(item!.message).toBeUndefined();
  });
});
