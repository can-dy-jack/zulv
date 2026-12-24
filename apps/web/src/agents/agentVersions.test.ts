import type { AgentInfo, AgentVersionEntry } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  agentLineOutdated,
  canUpgradeVersionEntry,
  sortVersionEntries,
  splitVerified,
  upgradeCandidates,
  versionVerdict,
} from "./agentVersions.ts";
const entry = (agentId: string, patch: Partial<AgentVersionEntry> = {}): AgentVersionEntry => ({
  agentId,
  current: "1.0.0",
  latest: "1.0.0",
  status: "latest",
  source: "npm",
  ...patch,
});
describe("versionVerdict", () => {
  it("maps statuses to verdicts", () => {
    expect(versionVerdict(entry("a"), undefined).kind).toBe("latest");
    expect(versionVerdict(entry("a", { status: "outdated" }), undefined).kind).toBe("outdated");
    expect(versionVerdict(entry("a", { status: "unknown", latest: null }), undefined).kind).toBe(
      "unknown",
    );
  });
  it("tells a failed lookup from a version that is simply unknown", () => {
    const failed = entry("a", { status: "unknown", latest: null, message: "npm answered 404" });
    expect(versionVerdict(failed, undefined).kind).toBe("failed");
  });
  it("reports a disabled provider as not checked, unless it is also missing", () => {
    expect(versionVerdict(entry("a"), { installed: true, enabled: false }).kind).toBe("disabled");
    expect(versionVerdict(entry("a"), { installed: false, enabled: false }).kind).toBe(
      "not-installed",
    );
  });
  it("reports a missing install no matter what the lookup said", () => {
    expect(
      versionVerdict(entry("a", { status: "outdated" }), { installed: false, enabled: true }).kind,
    ).toBe("not-installed");
  });
});
describe("sortVersionEntries", () => {
  it("puts updates first and uninstalled last, keeping server order within a group", () => {
    const entries = [
      entry("same1"),
      entry("missing", { current: null, status: "unknown" }),
      entry("old1", { status: "outdated" }),
      entry("same2"),
      entry("old2", { status: "outdated" }),
    ];
    const agents = new Map([["missing", { installed: false, enabled: true }]]);
    expect(sortVersionEntries(entries, agents).map((item) => item.agentId)).toEqual([
      "old1",
      "old2",
      "same1",
      "same2",
      "missing",
    ]);
  });
});

describe("agentLineOutdated", () => {
  const adapter = (status: "outdated" | "latest") => ({
    package: "pkg",
    current: "0.1.0",
    latest: "0.2.0",
    status,
  });
  it("marks the agent line only when the agent itself is behind", () => {
    expect(agentLineOutdated(entry("a", { status: "outdated" }))).toBe(true);
    expect(agentLineOutdated(entry("a"))).toBe(false);
    expect(
      agentLineOutdated(
        entry("a", {
          current: "2.1.331",
          latest: "2.1.337",
          status: "outdated",
          adapter: adapter("outdated"),
        }),
      ),
    ).toBe(true);
  });
  it("leaves the agent line alone when only the adapter has an update", () => {
    expect(
      agentLineOutdated(
        entry("a", {
          current: "2.1.337",
          latest: "2.1.337",
          status: "outdated",
          adapter: adapter("outdated"),
        }),
      ),
    ).toBe(false);
  });
});

describe("canUpgradeVersionEntry", () => {
  const managed = {
    installed: true,
    enabled: true,
    setup: {
      installable: true,
      canInstall: true,
      managed: true,
      canUpgrade: true,
      installing: false,
    },
  };
  const unmanaged = {
    installed: true,
    enabled: true,
    setup: {
      installable: false,
      canInstall: false,
      managed: false,
      canUpgrade: false,
      installing: false,
    },
  };
  it("allows upgrading outdated managed providers without an adapter", () => {
    expect(canUpgradeVersionEntry(entry("a", { status: "outdated" }), managed)).toBe(true);
    expect(canUpgradeVersionEntry(entry("a", { status: "latest" }), managed)).toBe(false);
    expect(canUpgradeVersionEntry(entry("a", { status: "outdated" }), unmanaged)).toBe(false);
    expect(
      canUpgradeVersionEntry(entry("a", { status: "outdated" }), { ...managed, enabled: false }),
    ).toBe(false);
  });
  it("checks adapter status when the provider uses a managed ACP adapter", () => {
    const adapterOutdated = entry("claude", {
      status: "outdated",
      adapter: {
        package: "@agentclientprotocol/claude-agent-acp",
        current: "0.113.0",
        latest: "0.117.1",
        status: "outdated",
      },
    });
    const onlyUnderlyingOutdated = entry("claude", {
      current: "2.1.331",
      latest: "2.1.337",
      status: "outdated",
      adapter: {
        package: "@agentclientprotocol/claude-agent-acp",
        current: "0.117.1",
        latest: "0.117.1",
        status: "latest",
      },
    });
    expect(canUpgradeVersionEntry(adapterOutdated, managed)).toBe(true);
    expect(canUpgradeVersionEntry(onlyUnderlyingOutdated, managed)).toBe(false);
  });
});

describe("upgradeCandidates", () => {
  const pkg = (
    id: "acp" | "cli",
    key: string,
    canUpgrade: boolean,
  ): NonNullable<AgentVersionEntry["packages"]>[number] => ({
    id,
    package: id,
    product: "Claude Code",
    path: `/bin/${id}`,
    key,
    current: "1.0.0",
    latest: canUpgrade ? "2.0.0" : "1.0.0",
    status: canUpgrade ? "outdated" : "latest",
    method: "npm",
    canUpgrade,
    upgrading: false,
    inUse: true,
  });
  it("counts each installation once across instances, skipping disabled providers", () => {
    const list = {
      checkedAt: 0,
      versions: [
        entry("claude", {
          status: "outdated",
          packages: [pkg("acp", "k1", true), pkg("cli", "k2", false)],
        }),
        entry("claude-2", {
          status: "outdated",
          packages: [pkg("acp", "k1", true), pkg("cli", "k3", true)],
        }),
        entry("claude-off", { status: "outdated", packages: [pkg("acp", "k4", true)] }),
        entry("codex", { status: "outdated" }),
      ],
    };
    const setup = { canUpgrade: true } as NonNullable<AgentInfo["setup"]>;
    const agents = new Map<string, Pick<AgentInfo, "installed" | "enabled" | "setup">>([
      ["claude-off", { installed: true, enabled: false }],
      ["codex", { installed: true, enabled: true, setup }],
    ]);
    expect(upgradeCandidates(list, agents)).toEqual([
      { key: "k1", agentId: "claude", packageId: "acp" },
      { key: "k3", agentId: "claude-2", packageId: "cli" },
      { key: "agent:codex", agentId: "codex", packageId: null },
    ]);
    expect(upgradeCandidates(null, agents)).toEqual([]);
  });
  it("splits verified providers from the rest", () => {
    const { verified, unverified } = splitVerified([
      entry("claude", { packages: [] }),
      entry("codex"),
    ]);
    expect(verified.map((item) => item.agentId)).toEqual(["claude"]);
    expect(unverified.map((item) => item.agentId)).toEqual(["codex"]);
  });
});
