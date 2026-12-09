import { describe, expect, it } from "vite-plus/test";
import { createCodexQuotaProbe, resolveCodexAppServerCommand } from "./codex.ts";

function fakeAppServerCommand(
  accountResult: unknown,
  rateLimitsResult: unknown,
): ReadonlyArray<string> {
  const script = `
    let buf = "";
    process.stdin.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const lines = buf.split("\\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }) + "\\n");
        } else if (msg.method === "account/read") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: ${JSON.stringify(accountResult)} }) + "\\n");
        } else if (msg.method === "account/rateLimits/read") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: ${JSON.stringify(rateLimitsResult)} }) + "\\n");
        }
      }
    });
  `;
  return [process.execPath, "-e", script];
}

describe("resolveCodexAppServerCommand", () => {
  it("resolves codex, codex-acp, managed path, and node wrapper commands", () => {
    expect(resolveCodexAppServerCommand(["codex"])).toEqual(["codex", "app-server", "--stdio"]);
    expect(resolveCodexAppServerCommand(["/usr/local/bin/codex"])).toEqual([
      "/usr/local/bin/codex",
      "app-server",
      "--stdio",
    ]);
    expect(resolveCodexAppServerCommand(["codex-acp"])).toEqual([
      "codex-acp",
      "cli",
      "app-server",
      "--stdio",
    ]);
    expect(
      resolveCodexAppServerCommand(["/Users/me/.zulv/tools/codex/2.13.0/bin/codex-acp"]),
    ).toEqual(["/Users/me/.zulv/tools/codex/2.13.0/bin/codex-acp", "cli", "app-server", "--stdio"]);
    expect(resolveCodexAppServerCommand(["node", "/path/to/codex-acp/dist/index.js"])).toEqual([
      "node",
      "/path/to/codex-acp/dist/index.js",
      "cli",
      "app-server",
      "--stdio",
    ]);
  });
});

describe("createCodexQuotaProbe", () => {
  it("parses ChatGPT subscription windows, credits, plan, and email", async () => {
    const cmd = fakeAppServerCommand(
      {
        account: {
          type: "chatgpt",
          email: "user@example.com",
          planType: "plus",
          workspaceName: null,
        },
        requiresOpenaiAuth: true,
      },
      {
        ordinaryUsageAllowed: true,
        rateLimits: {
          limitId: "codex",
          primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1800000000 },
          secondary: { usedPercent: 15, windowDurationMins: 10080, resetsAt: 1800500000 },
          credits: { hasCredits: true, unlimited: false, balance: "12.50" },
          planType: "plus",
        },
        rateLimitsByLimitId: {
          codex: {
            limitId: "codex",
            primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1800000000 },
            secondary: { usedPercent: 15, windowDurationMins: 10080, resetsAt: 1800500000 },
            credits: { hasCredits: true, unlimited: false, balance: "12.50" },
            planType: "plus",
          },
        },
      },
    );

    const probe = createCodexQuotaProbe({ resolveCommand: () => cmd });
    const snapshot = await probe.probe({
      agentId: "codex",
      provider: "codex",
      command: ["codex-acp"],
    });

    expect(snapshot.status).toBe("ok");
    expect(snapshot.accountType).toBe("subscription");
    expect(snapshot.planType).toBe("plus");
    expect(snapshot.email).toBe("user@example.com");
    expect(snapshot.ordinaryUsageAllowed).toBe(true);
    expect(snapshot.primary).toEqual({
      usedPercent: 42,
      windowDurationMins: 300,
      resetsAt: 1800000000,
    });
    expect(snapshot.secondary).toEqual({
      usedPercent: 15,
      windowDurationMins: 10080,
      resetsAt: 1800500000,
    });
    expect(snapshot.credits).toEqual({ hasCredits: true, unlimited: false, balance: "12.50" });
  });

  it("handles apiKey accounts without subscription windows", async () => {
    const cmd = fakeAppServerCommand(
      { account: { type: "apiKey" }, requiresOpenaiAuth: true },
      { ordinaryUsageAllowed: null, rateLimits: null, rateLimitsByLimitId: null },
    );

    const probe = createCodexQuotaProbe({ resolveCommand: () => cmd });
    const snapshot = await probe.probe({ agentId: "codex", provider: "codex", command: ["codex"] });

    expect(snapshot.status).toBe("ok");
    expect(snapshot.accountType).toBe("apiKey");
    expect(snapshot.planType).toBeNull();
    expect(snapshot.primary).toBeNull();
    expect(snapshot.secondary).toBeNull();
  });

  it("handles unauthenticated accounts", async () => {
    const cmd = fakeAppServerCommand(
      { account: null, requiresOpenaiAuth: true },
      { ordinaryUsageAllowed: null, rateLimits: null, rateLimitsByLimitId: null },
    );

    const probe = createCodexQuotaProbe({ resolveCommand: () => cmd });
    const snapshot = await probe.probe({ agentId: "codex", provider: "codex", command: ["codex"] });

    expect(snapshot.status).toBe("unauthenticated");
    expect(snapshot.accountType).toBe("unknown");
  });

  it("returns error status when executable is missing", async () => {
    const probe = createCodexQuotaProbe({
      resolveCommand: () => ["/nonexistent-codex-binary-12345", "app-server", "--stdio"],
    });
    const snapshot = await probe.probe({ agentId: "codex", provider: "codex", command: ["codex"] });

    expect(snapshot.status).toBe("error");
    expect(snapshot.accountType).toBe("unknown");
    expect(snapshot.message).toBeTruthy();
  });
});
