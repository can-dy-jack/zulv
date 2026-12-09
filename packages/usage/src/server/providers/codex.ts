import path from "node:path";
import type { AgentQuotaSnapshot } from "../../types.ts";
import type { QuotaProbe, QuotaProbeTarget } from "../probe.ts";

function commandName(command: ReadonlyArray<string>): string {
  const bin = command[0];
  if (bin === undefined || bin === "") return "";
  return path.basename(bin).toLowerCase();
}

function isCodexTarget(target: QuotaProbeTarget): boolean {
  if (target.provider === "codex") return true;
  const bin = commandName(target.command);
  return bin === "codex" || bin === "codex-acp" || bin.startsWith("codex-acp.");
}

/**
 * Codex quota/rate-limit probe.
 *
 * TODO: Implement via `codex app-server --stdio` (or `codex-acp cli app-server --stdio`)
 * calling `initialize`, `account/read`, and `account/rateLimits/read`.
 */
export const codexQuotaProbe: QuotaProbe = {
  id: "codex",
  matches: isCodexTarget,
  probe: async (target): Promise<AgentQuotaSnapshot> => ({
    agentId: target.agentId,
    provider: target.provider,
    status: "unsupported",
    accountType: "unknown",
    checkedAt: Date.now(),
    message: "Codex quota probe is not implemented yet.",
  }),
};
