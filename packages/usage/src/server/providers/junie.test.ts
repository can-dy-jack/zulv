import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { createJunieQuotaProbe, parseJunieQuota, resolveJunieArgs } from "./junie.ts";

const NOW = 1_800_000_000_000;

/** 这台机器上 `junie --acp=true` 对 `session/prompt "/usage"` 的真实回复(JetBrains AI Pro)。 */
const USAGE_TEXT = [
  "**Junie stats**  ",
  "",
  "**Current session**  ",
  "- Tokens: 0  ",
  "- Code: +0 / -0 lines, 0 files  ",
  "- Tool calls: 0  ",
  "",
  "**All-time (this machine)**  ",
  "- Sessions: 7 (6 completed / 0 failed / 1 interrupted)  ",
  "- Prompts: 11  ",
  "- Total session time: 6m 11s  ",
  "- Tokens: 460.1k  ",
  "- Cost: 0.079 credits  ",
  "",
  "**License & quota**  ",
  "- License: JetBrains AI Pro  ",
  "- Balance left: 9.85 credits  ",
  "- Top-up: https://jb.gg/junie_top_up",
].join("\n");

describe("resolveJunieArgs", () => {
  it("forces ACP mode and the update-check skip, keeping other args", () => {
    expect(resolveJunieArgs(["junie"])).toEqual(["--acp=true", "--skip-update-check"]);
    expect(resolveJunieArgs(["/opt/junie", "--acp=false", "--verbose"])).toEqual([
      "--verbose",
      "--acp=true",
      "--skip-update-check",
    ]);
    expect(resolveJunieArgs(["/opt/junie", "--acp=true", "--skip-update-check"])).toEqual([
      "--acp=true",
      "--skip-update-check",
    ]);
  });
});

describe("parseJunieQuota", () => {
  it("reads the license and the credit balance, not the session stats", () => {
    const quota = parseJunieQuota("junie", "junie", { text: USAGE_TEXT, email: null }, NOW);
    expect(quota).toMatchObject({
      status: "ok",
      accountType: "subscription",
      planType: "JetBrains AI Pro",
      primary: null,
      secondary: null,
      credits: { hasCredits: true, unlimited: false, balance: "9.85 credits" },
    });
  });

  it("keeps the account email", () => {
    const quota = parseJunieQuota(
      "junie",
      "junie",
      { text: USAGE_TEXT, email: "me@example.com" },
      NOW,
    );
    expect(quota.email).toBe("me@example.com");
  });

  it("handles unlimited balances", () => {
    const quota = parseJunieQuota(
      "junie",
      "junie",
      {
        text: USAGE_TEXT.replace("Balance left: 9.85 credits", "Balance left: Unlimited"),
        email: null,
      },
      NOW,
    );
    expect(quota.credits).toMatchObject({ hasCredits: true, unlimited: true, balance: null });
  });

  it("does not take the section heading for the license line", () => {
    const quota = parseJunieQuota(
      "junie",
      "junie",
      {
        text: USAGE_TEXT.replace("- License: JetBrains AI Pro", "- Balance left: 0 credits"),
        email: null,
      },
      NOW,
    );
    expect(quota.planType).toBeUndefined();
    expect(quota.credits).toMatchObject({ balance: "0 credits" });
  });

  it("says unsupported when no balance is reported, and unauthenticated on auth text", () => {
    const trial = parseJunieQuota("junie", "junie", { text: "**Junie stats**", email: null }, NOW);
    expect(trial).toMatchObject({ status: "unsupported" });
    expect(trial.planType).toBeUndefined();
    const signedOut = parseJunieQuota(
      "junie",
      "junie",
      { text: "Error: Not signed in to JetBrains.", email: null },
      NOW,
    );
    expect(signedOut.status).toBe("unauthenticated");
  });
});

describe("createJunieQuotaProbe", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  interface FakeJunieScript {
    /** `session/prompt` 的回复正文(分两个 chunk 发,前半是单个 content 块、后半是数组)。 */
    readonly promptText: string;
    /** `session/new` 直接拒绝(如没登录);不写就是成功。 */
    readonly sessionError?: { readonly code: number; readonly message: string } | undefined;
  }

  /** 假的 `junie --acp=true`:按 `script` 应答;收到 `session/delete` 就写 `marker`。 */
  function fakeJunie(script: FakeJunieScript, marker: string): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), "zulv-junie-quota-"));
    dirs.push(dir);
    const bin = path.join(dir, "junie");
    const source = [
      `#!${process.execPath}`,
      "const args = process.argv.slice(2);",
      'if (!args.includes("--acp=true")) process.exit(9);',
      `const promptText = ${JSON.stringify(script.promptText)};`,
      `const sessionError = ${JSON.stringify(script.sessionError ?? null)};`,
      'const reply = (message) => process.stdout.write(JSON.stringify(message) + "\\n");',
      'const notify = (method, params) => reply({ jsonrpc: "2.0", method, params });',
      'require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {',
      "  const request = JSON.parse(line);",
      '  if (request.method === "initialize") {',
      '    reply({ jsonrpc: "2.0", id: request.id, result: { authMethods: [] } });',
      '  } else if (request.method === "session/new") {',
      "    if (sessionError !== null) {",
      '      reply({ jsonrpc: "2.0", id: request.id, error: sessionError });',
      "      return;",
      "    }",
      '    notify("_auth/status_update", {',
      '      authStatus: { kind: "account", label: "JetBrains AI", account: { email: "me@example.com" } },',
      "    });",
      '    reply({ jsonrpc: "2.0", id: request.id, result: { sessionId: "session-1", configOptions: [] } });',
      '  } else if (request.method === "session/prompt") {',
      '    notify("session/update", {',
      '      sessionId: "session-1",',
      '      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: promptText.slice(0, 20) }, messageId: "m1" },',
      "    });",
      '    notify("session/update", {',
      '      sessionId: "session-1",',
      '      update: { sessionUpdate: "agent_message_chunk", content: [{ type: "text", text: promptText.slice(20) }], messageId: "m1" },',
      "    });",
      '    reply({ jsonrpc: "2.0", id: request.id, result: { stopReason: "end_turn", usage: { inputTokens: 0, outputTokens: 0 } } });',
      '  } else if (request.method === "session/delete") {',
      `    require("node:fs").writeFileSync(${JSON.stringify(marker)}, "deleted");`,
      '    reply({ jsonrpc: "2.0", id: request.id, result: {} });',
      "  }",
      "});",
      "",
    ].join("\n");
    writeFileSync(bin, source);
    chmodSync(bin, 0o755);
    return bin;
  }

  const target = { agentId: "junie", provider: "junie", command: ["junie"] };
  const probeWith = (timeoutMs?: number) =>
    createJunieQuotaProbe(timeoutMs === undefined ? {} : { timeoutMs });

  it("matches junie targets only", () => {
    const probe = createJunieQuotaProbe();
    expect(probe.matches(target)).toBe(true);
    expect(
      probe.matches({
        agentId: "mine",
        provider: "command",
        command: ["/Users/me/.zulv/tools/registry-junie/4289.3.0/junie", "--acp=true"],
      }),
    ).toBe(true);
    expect(probe.matches({ agentId: "kiro", provider: "kiro", command: ["kiro-cli", "acp"] })).toBe(
      false,
    );
  });

  it("opens a session, asks /usage, parses the reply and deletes the session", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "zulv-junie-quota-"));
    dirs.push(dir);
    const marker = path.join(dir, "deleted");
    const bin = fakeJunie({ promptText: USAGE_TEXT }, marker);
    const quota = await probeWith().probe({ ...target, command: [bin] });
    expect(quota).toMatchObject({
      status: "ok",
      planType: "JetBrains AI Pro",
      email: "me@example.com",
      credits: { hasCredits: true, unlimited: false, balance: "9.85 credits" },
    });
    expect(quota.checkedAt).toBeGreaterThan(0);
    // 探测结束时 session/delete 已经回执,不在 ~/.junie/sessions 里留记录
    expect(existsSync(marker)).toBe(true);
  });

  it("maps a rejected session to unauthenticated", async () => {
    const bin = fakeJunie(
      { promptText: "", sessionError: { code: -32000, message: "Authentication required" } },
      path.join(os.tmpdir(), "zulv-junie-unused"),
    );
    const quota = await probeWith().probe({ ...target, command: [bin] });
    expect(quota).toMatchObject({ status: "unauthenticated" });
  });

  it("says unsupported when the reply has no balance line", async () => {
    const bin = fakeJunie(
      { promptText: "**Junie stats**  \n- Tokens: 0" },
      path.join(os.tmpdir(), "zulv-junie-unused"),
    );
    const quota = await probeWith().probe({ ...target, command: [bin] });
    expect(quota.status).toBe("unsupported");
  });

  it("reports a missing binary, a non-ACP start and a timeout as errors", async () => {
    const missing = await probeWith().probe({
      ...target,
      command: [path.join(os.tmpdir(), "zulv-no-such-junie")],
    });
    expect(missing.status).toBe("error");

    const dir = mkdtempSync(path.join(os.tmpdir(), "zulv-junie-quota-"));
    dirs.push(dir);
    // 不认 ACP 的 junie:直接退出
    const quits = path.join(dir, "junie-quit");
    writeFileSync(quits, "#!/bin/sh\nexit 1\n");
    chmodSync(quits, 0o755);
    expect((await probeWith().probe({ ...target, command: [quits] })).message).toContain("exited");

    // 认 ACP 但一直不回话
    const hangs = path.join(dir, "junie-hang");
    writeFileSync(
      hangs,
      [
        `#!${process.execPath}`,
        'require("node:readline").createInterface({ input: process.stdin }).on("line", () => {});',
        "",
      ].join("\n"),
    );
    chmodSync(hangs, 0o755);
    const timedOut = await probeWith(300).probe({ ...target, command: [hangs] });
    expect(timedOut.status).toBe("error");
    expect(timedOut.message).toContain("timed out");
  });
});
