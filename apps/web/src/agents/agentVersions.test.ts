import type { AgentInfo, AgentVersionEntry } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  agentLineOutdated,
  canUpgradeVersionEntry,
  entryFilterBucket,
  formatDisplayPath,
  groupSharedVerified,
  matchesVersionFilter,
  matchesVersionQuery,
  sortVersionEntries,
  splitVerified,
  upgradeCandidates,
  versionFilterCounts,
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

describe("groupSharedVerified", () => {
  const pkg = (
    id: "acp" | "cli",
    key: string,
    patch: Partial<NonNullable<AgentVersionEntry["packages"]>[number]> = {},
  ): NonNullable<AgentVersionEntry["packages"]>[number] => ({
    id,
    package: id === "acp" ? "@agentclientprotocol/claude-agent-acp" : "@anthropic-ai/claude-code",
    product: "Claude Code",
    path: `/usr/local/bin/${id}`,
    key,
    current: "1.0.0",
    latest: "2.0.0",
    status: "outdated",
    method: "npm",
    canUpgrade: true,
    upgrading: false,
    inUse: true,
    ...patch,
  });

  it("merges enabled instances sharing the exact same package keys while preserving distinct installs", () => {
    const agents = new Map([
      ["claude", { id: "claude", name: "Claude Code", installed: true, enabled: true }],
      [
        "claude-work",
        {
          id: "claude-work",
          name: "Claude Work",
          installed: true,
          enabled: true,
          color: "#3b82f6",
        },
      ],
      [
        "claude-custom",
        { id: "claude-custom", name: "Claude Custom", installed: true, enabled: true },
      ],
      ["claude-off", { id: "claude-off", name: "Claude Off", installed: true, enabled: false }],
    ]);
    const entries = [
      entry("claude", { status: "outdated", packages: [pkg("acp", "k-acp"), pkg("cli", "k-cli")] }),
      entry("claude-work", {
        status: "outdated",
        packages: [pkg("acp", "k-acp"), pkg("cli", "k-cli")],
      }),
      entry("claude-custom", {
        status: "outdated",
        packages: [pkg("acp", "k-acp"), pkg("cli", "k-cli-other")],
      }),
      entry("claude-off", {
        status: "unknown",
        packages: [
          pkg("acp", "k-acp", { status: "unknown" }),
          pkg("cli", "k-cli", { status: "unknown" }),
        ],
      }),
    ];
    const groups = groupSharedVerified(entries, agents);
    expect(groups).toHaveLength(3);
    expect(groups[0]!.entry.agentId).toBe("claude");
    expect(groups[0]!.sharedWith).toEqual([
      { id: "claude-work", name: "Claude Work", color: "#3b82f6" },
    ]);
    expect(groups[1]!.entry.agentId).toBe("claude-custom");
    expect(groups[1]!.sharedWith).toEqual([]);
    expect(groups[2]!.entry.agentId).toBe("claude-off");
    expect(groups[2]!.sharedWith).toEqual([]);
  });
});

describe("version filtering and search", () => {
  const pkg = (
    patch: Partial<NonNullable<AgentVersionEntry["packages"]>[number]> = {},
  ): NonNullable<AgentVersionEntry["packages"]>[number] => ({
    id: "cli",
    package: "kiro-cli",
    product: "Kiro",
    path: "/Users/alice/.local/bin/kiro-cli",
    key: "kiro-key",
    current: "1.0.0",
    latest: "1.0.0",
    status: "latest",
    method: "native",
    canUpgrade: false,
    upgrading: false,
    inUse: true,
    ...patch,
  });

  it("classifies entries into outdated, latest, and other buckets with sticky upgrade keys", () => {
    const latestEntry = entry("kiro", { status: "latest", packages: [pkg()] });
    const outdatedEntry = entry("pi", {
      status: "outdated",
      packages: [pkg({ key: "pi-key", status: "outdated", latest: "2.0.0", canUpgrade: true })],
    });
    const missingEntry = entry("fx", {
      status: "unknown",
      packages: [pkg({ key: "fx-key", path: null, status: "unknown", latest: null })],
    });
    const failedEntry = entry("grok", {
      status: "unknown",
      packages: [pkg({ key: "grok-key", status: "unknown", latest: null, message: "timeout" })],
    });
    const on = { installed: true, enabled: true };
    const off = { installed: true, enabled: false };

    expect(entryFilterBucket(latestEntry, on)).toBe("latest");
    expect(entryFilterBucket(outdatedEntry, on)).toBe("outdated");
    expect(entryFilterBucket(missingEntry, on)).toBe("other");
    expect(entryFilterBucket(failedEntry, on)).toBe("other");
    expect(entryFilterBucket(outdatedEntry, off)).toBe("other");
    // 刚升完(在 stickyKeys 里)仍留在 outdated 分组里,避免切换视图时突然消失
    expect(entryFilterBucket(latestEntry, on, new Set(["kiro-key"]))).toBe("outdated");
    expect(matchesVersionFilter(latestEntry, on, "outdated", new Set(["kiro-key"]))).toBe(true);
    expect(matchesVersionFilter(latestEntry, on, "all")).toBe(true);
  });

  it("matches queries across name, sibling names, package, method, and path", () => {
    const item = entry("claude", {
      packages: [
        pkg({ package: "@anthropic-ai/claude-code", product: "Claude Code", method: "homebrew" }),
      ],
    });
    const agent = { name: "Claude Code" };
    const siblings = [{ id: "claude-work", name: "Work Account" }];
    expect(matchesVersionQuery(item, agent, "claude", siblings)).toBe(true);
    expect(matchesVersionQuery(item, agent, "work account", siblings)).toBe(true);
    expect(matchesVersionQuery(item, agent, "homebrew", siblings)).toBe(true);
    expect(matchesVersionQuery(item, agent, "kiro-cli", siblings)).toBe(true);
    expect(matchesVersionQuery(item, agent, "nonexistent", siblings)).toBe(false);
  });

  it("counts filter buckets across verified groups and unverified entries", () => {
    const verifiedGroups = [
      { entry: entry("kiro", { status: "latest", packages: [pkg()] }), sharedWith: [] },
      {
        entry: entry("pi", {
          status: "outdated",
          packages: [pkg({ key: "pi", status: "outdated" })],
        }),
        sharedWith: [],
      },
    ];
    const unverified = [
      entry("custom", { status: "unknown", latest: null }),
      entry("vibe", { status: "outdated" }),
    ];
    const agents = new Map([
      ["kiro", { installed: true, enabled: true }],
      ["pi", { installed: true, enabled: true }],
      ["custom", { installed: true, enabled: true }],
      ["vibe", { installed: true, enabled: true }],
    ]);
    expect(versionFilterCounts(verifiedGroups, unverified, agents)).toEqual({
      all: 4,
      outdated: 2,
      latest: 1,
      other: 1,
    });
  });
});

describe("formatDisplayPath", () => {
  it("shortens unix and windows home prefixes while leaving system paths intact", () => {
    expect(formatDisplayPath("/Users/alice/.local/bin/claude")).toBe("~/.local/bin/claude");
    expect(formatDisplayPath("/home/bob/.nvm/versions/node/v22/bin/pi")).toBe(
      "~/.nvm/versions/node/v22/bin/pi",
    );
    expect(formatDisplayPath("C:\\Users\\alice\\AppData\\npm\\codex.cmd")).toBe(
      "~\\AppData\\npm\\codex.cmd",
    );
    expect(formatDisplayPath("/opt/homebrew/bin/opencode")).toBe("/opt/homebrew/bin/opencode");
  });
});
