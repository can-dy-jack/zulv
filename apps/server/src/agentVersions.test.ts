import type { AgentInfo } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { compareVersions, createAgentVersions } from "./agentVersions.ts";
import type { AgentRegistry, LatestSource } from "./agents.ts";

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
  readonly latest: LatestSource | null;
}

function stub(agents: AgentInfo[], targets: Target[], registry: Record<string, string> = {}) {
  const refreshed: string[] = [];
  const registryCalls: Array<{ id: string; fresh: boolean | undefined }> = [];
  const result = {
    list: () => ({ agents, defaultAgentId: "a" }),
    versionTargets: () => targets,
    refresh: async (id: string) => {
      refreshed.push(id);
      return { info: agents.find((agent) => agent.id === id)!, deferred: false };
    },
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
      fetch: npmFetch({ "old-pkg": "0.2.0", "same-pkg": "1.0.0", "ahead-pkg": "2.0.0" }),
    });
    const { versions: entries } = await versions.list();
    expect(entries).toEqual([
      { agentId: "old", current: "0.1.0", latest: "0.2.0", status: "outdated", source: "npm" },
      { agentId: "same", current: "1.0.0", latest: "1.0.0", status: "latest", source: "npm" },
      { agentId: "ahead", current: "3.0.0", latest: "2.0.0", status: "latest", source: "npm" },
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
    const versions = createAgentVersions({ agents: registry, fetch: npmFetch({}) });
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
    const versions = createAgentVersions({ agents: registry, fetch: npmFetch({ pkg: "1.0.0" }) });
    const { versions: entries } = await versions.list();
    expect(entries.map((entry) => [entry.agentId, entry.status])).toEqual([
      ["custom", "unknown"],
      ["missing", "unknown"],
      ["odd", "unknown"],
    ]);
    expect(entries[0]).not.toHaveProperty("source");
    expect(entries[1]).toMatchObject({ current: null, latest: "1.0.0" });
  });

  it("keeps the current version and reports the reason when the lookup fails", async () => {
    const { registry } = stub(
      [info("a", { version: "1.0.0" })],
      [{ agentId: "a", latest: { npm: "nope" } }],
    );
    const versions = createAgentVersions({ agents: registry, fetch: npmFetch({}) });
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
    const versions = createAgentVersions({ agents: registry, fetch: npmFetch({}, urls) });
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
    const versions = createAgentVersions({ agents: registry, fetch: npmFetch({}) });
    await versions.list();
    expect(refreshed).toEqual(["never"]);
    await versions.list({ refresh: true });
    expect(refreshed).toEqual(["never", "fresh", "never"]);
  });
});
