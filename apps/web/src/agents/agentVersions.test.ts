import type { AgentVersionEntry } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { sortVersionEntries, versionVerdict } from "./agentVersions.ts";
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
    expect(versionVerdict(entry("a"), true).kind).toBe("latest");
    expect(versionVerdict(entry("a", { status: "outdated" }), true).kind).toBe("outdated");
    expect(versionVerdict(entry("a", { status: "unknown", latest: null }), true).kind).toBe(
      "unknown",
    );
  });
  it("tells a failed lookup from a version that is simply unknown", () => {
    const failed = entry("a", { status: "unknown", latest: null, message: "npm answered 404" });
    expect(versionVerdict(failed, true).kind).toBe("failed");
  });
  it("reports a missing install no matter what the lookup said", () => {
    expect(versionVerdict(entry("a", { status: "outdated" }), false).kind).toBe("not-installed");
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
    const agents = new Map([["missing", { installed: false }]]);
    expect(sortVersionEntries(entries, agents).map((item) => item.agentId)).toEqual([
      "old1",
      "old2",
      "same1",
      "same2",
      "missing",
    ]);
  });
});
