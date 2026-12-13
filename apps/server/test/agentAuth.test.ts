import { existsSync } from "node:fs";
import { join } from "node:path";
import type { AgentAuthState } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { createAgentAuth, loginLinkIn, normalizeAuthMethods } from "../src/agents/agentAuth.ts";
import { createAgentRegistry } from "../src/agents/agents.ts";
import { openDatabase } from "../src/persistence/db.ts";
import { FAKE_AGENT, tempDir } from "./helpers.ts";

const COMMAND = `${process.execPath} ${FAKE_AGENT}`;

function setup(env: Record<string, string> = {}, extraArgs = "") {
  const dir = tempDir("zulv-auth-");
  const authFile = join(dir, "signed-in");
  const agents = createAgentRegistry({
    db: openDatabase(":memory:"),
    fakeAgentCommand: [process.execPath, FAKE_AGENT],
    env: { PATH: "" },
  });
  agents.add({
    source: "command",
    agentId: "fake",
    name: "Fake",
    kind: "acp",
    command: `${COMMAND}${extraArgs}`,
    env: { FAKE_AUTH_FILE: authFile, ...env },
  });
  const auth = createAgentAuth({ agents });
  return { agents, auth, authFile };
}

const until = async (
  auth: ReturnType<typeof setup>["auth"],
  done: (state: AgentAuthState) => boolean,
  agentId = "fake",
): Promise<AgentAuthState> => {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const state = await auth.state(agentId);
    if (done(state)) return state;
    if (Date.now() > deadline) throw new Error(`timed out; last state: ${JSON.stringify(state)}`);
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
};

const METHODS = JSON.stringify([
  { id: "login", name: "Sign in", description: "Use your account" },
  {
    id: "key",
    name: "API key",
    type: "env_var",
    vars: [
      { name: "FAKE_TOKEN", label: "Token" },
      { name: "OPT", optional: true, secret: false },
    ],
    link: "https://example.com/keys",
  },
  { id: "term", name: "Terminal", type: "terminal", args: ["--login-terminal"] },
]);

describe("normalizeAuthMethods", () => {
  it("keeps the three kinds and drops malformed entries", () => {
    const methods = normalizeAuthMethods([
      { id: "a", name: "A" },
      { id: "b", name: "B", type: "env_var", vars: [{ name: "K" }, { nope: 1 }], link: "http://x" },
      { id: "c", name: "C", type: "terminal", args: ["x", 1], env: { E: "1", F: 2 } },
      { name: "no id" },
      { id: "x".repeat(200), name: "too long" },
      "junk",
    ]);
    expect(methods.map((entry) => entry.method)).toEqual([
      { id: "a", name: "A", description: null, type: "agent" },
      {
        id: "b",
        name: "B",
        description: null,
        type: "env_var",
        envVars: [{ name: "K", label: "K", secret: true, optional: false }],
      },
      { id: "c", name: "C", description: null, type: "terminal" },
    ]);
    expect(methods[2]).toMatchObject({ args: ["x"], env: { E: "1" } });
    expect(normalizeAuthMethods(undefined)).toEqual([]);
  });
});

describe("loginLinkIn", () => {
  it("finds the latest https link and trims trailing punctuation", () => {
    expect(loginLinkIn("nothing here")).toBeUndefined();
    expect(loginLinkIn("visit \u001b[1mhttps://a.example/x?y=1\u001b[0m.")).toBe(
      "https://a.example/x?y=1",
    );
    expect(loginLinkIn("http://plain.example https://one.example https://two.example/ok")).toBe(
      "https://two.example/ok",
    );
  });
});

describe.skipIf(process.platform === "win32")("signing in to a provider", () => {
  it("offers a link the agent only printed on stderr", async () => {
    const { auth } = setup({
      FAKE_AUTH_METHODS: METHODS,
      FAKE_AUTH_STDERR_LINK: "https://example.com/stderr-login",
    });
    await auth.start("fake", "login");
    const waiting = await until(auth, (state) => state.interaction?.type === "browser");
    expect(waiting.interaction).toMatchObject({
      type: "browser",
      url: "https://example.com/stderr-login",
    });
    const done = await until(auth, (state) => state.phase === "succeeded");
    expect(done.interaction).toBeNull();
  });

  it("treats -32603 with an auth message in error.data as signed out", async () => {
    const { agents } = setup({ FAKE_AUTH_METHODS: METHODS, FAKE_AUTH_ERROR_DATA: "1" });
    await agents.refresh("fake", { deep: true });
    const info = agents.list().agents.find((agent) => agent.id === "fake");
    expect(info).toMatchObject({ auth: "unauthenticated", status: "warning" });
  });

  it("reads the sign-in methods the agent advertises", async () => {
    const { auth } = setup({ FAKE_AUTH_METHODS: METHODS, FAKE_AUTH_LOGOUT: "1" });
    const state = await auth.state("fake");
    expect(state).toMatchObject({ supported: true, phase: "idle", canLogout: true });
    expect(state.methods.map((method) => [method.id, method.type])).toEqual([
      ["login", "agent"],
      ["key", "env_var"],
      ["term", "terminal"],
    ]);
    expect(state.methods[1]).toMatchObject({
      link: "https://example.com/keys",
      envVars: [
        { name: "FAKE_TOKEN", label: "Token", secret: true, optional: false },
        { name: "OPT", label: "OPT", secret: false, optional: true },
      ],
    });
  });

  it("is not available for pi, the demo or an agent that is not installed", async () => {
    const { auth, agents } = setup();
    expect(await auth.state("pi")).toMatchObject({ supported: false, methods: [] });
    expect(await auth.state("demo")).toMatchObject({ supported: false });
    agents.add({ source: "command", agentId: "ghost", name: "Ghost", command: "no-such-cmd" });
    await expect(auth.state("ghost")).rejects.toThrow(/not installed/);
    await expect(auth.state("nope")).resolves.toMatchObject({ supported: false });
    await expect(auth.start("pi", "x")).rejects.toThrow(/cannot sign in/);
  });

  it("signs in through authenticate, then confirms with a real session", async () => {
    const { auth, agents, authFile } = setup({ FAKE_AUTH_METHODS: METHODS });
    await agents.refresh("fake", { deep: true });
    expect(agents.list().agents.find((agent) => agent.id === "fake")?.auth).toBe("unauthenticated");

    const started = await auth.start("fake", "login");
    expect(started.flowId).not.toBeNull();
    const done = await until(auth, (state) => state.phase === "succeeded");
    expect(done.interaction).toBeNull();
    expect(existsSync(authFile)).toBe(true);
    expect(agents.list().agents.find((agent) => agent.id === "fake")?.auth).toBe("authenticated");
  });

  it("asks before opening a link the agent wants to show", async () => {
    const { auth, authFile } = setup({ FAKE_AUTH_METHODS: METHODS, FAKE_AUTH_ELICIT: "1" });
    await auth.start("fake", "login");
    const waiting = await until(auth, (state) => state.interaction?.type === "browser");
    expect(waiting).toMatchObject({
      phase: "waiting",
      interaction: { type: "browser", id: "e1", url: "https://example.com/login" },
    });
    expect(existsSync(authFile)).toBe(false);
    expect(() =>
      auth.respond("fake", waiting.flowId!, "wrong", { type: "browser", action: "accept" }),
    ).toThrow(/no longer waiting/);
    auth.respond("fake", waiting.flowId!, "e1", { type: "browser", action: "accept" });
    await until(auth, (state) => state.phase === "succeeded");
    expect(existsSync(authFile)).toBe(true);
  });

  it("fails when the user declines the link", async () => {
    const { auth, authFile } = setup({ FAKE_AUTH_METHODS: METHODS, FAKE_AUTH_ELICIT: "1" });
    await auth.start("fake", "login");
    const waiting = await until(auth, (state) => state.interaction?.type === "browser");
    auth.respond("fake", waiting.flowId!, "e1", { type: "browser", action: "decline" });
    const failed = await until(auth, (state) => state.phase === "failed");
    expect(failed.message).toMatch(/declined/);
    expect(existsSync(authFile)).toBe(false);
  });

  it("reports an agent that rejects the sign-in", async () => {
    const { auth } = setup({ FAKE_AUTH_METHODS: METHODS, FAKE_AUTH_FAIL: "1" });
    await auth.start("fake", "login");
    const failed = await until(auth, (state) => state.phase === "failed");
    expect(failed.message).toMatch(/Sign-in rejected/);
  });

  it("can be cancelled while waiting", async () => {
    const { auth, authFile } = setup({ FAKE_AUTH_METHODS: METHODS, FAKE_AUTH_ELICIT: "1" });
    await auth.start("fake", "login");
    await until(auth, (state) => state.interaction?.type === "browser");
    expect(auth.cancel("fake")).toMatchObject({ phase: "cancelled", interaction: null });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect((await auth.state("fake")).phase).toBe("cancelled");
    expect(existsSync(authFile)).toBe(false);
    // 取消后可以重新开始
    expect((await auth.start("fake", "login")).phase).toBe("starting");
    auth.cancel("fake");
  });

  it("runs a terminal login in a pty the user can type into", async () => {
    const { auth, authFile } = setup({
      FAKE_AUTH_METHODS: METHODS,
      FAKE_AUTH_REQUIRE_TERMINAL_META: "1",
    });
    const discovered = await auth.state("fake");
    expect(
      discovered.methods.some((method) => method.id === "term" && method.type === "terminal"),
    ).toBe(true);
    await auth.start("fake", "term");
    const waiting = await until(
      auth,
      (state) =>
        state.interaction?.type === "terminal" && state.interaction.output.includes("press enter"),
    );
    expect(waiting.phase).toBe("waiting");
    const interaction = waiting.interaction!;
    expect(interaction.type === "terminal" && interaction.outputOffset).toBeGreaterThan(0);
    auth.respond("fake", waiting.flowId!, "terminal", { type: "terminal", data: "\r" });
    await until(auth, (state) => state.phase === "succeeded");
    expect(existsSync(authFile)).toBe(true);
  });

  it("fails with the last lines when the terminal login exits badly", async () => {
    const { auth, authFile } = setup({ FAKE_AUTH_METHODS: METHODS });
    await auth.start("fake", "term");
    const waiting = await until(auth, (state) => state.interaction?.type === "terminal");
    auth.respond("fake", waiting.flowId!, "terminal", { type: "terminal", data: "fail\r" });
    const failed = await until(auth, (state) => state.phase === "failed");
    expect(failed.message).toMatch(/did not finish successfully/);
    expect(existsSync(authFile)).toBe(false);
  });

  it("verifies credentials that come from environment variables", async () => {
    const { auth, agents } = setup({ FAKE_AUTH_METHODS: METHODS });
    await auth.start("fake", "key");
    const failed = await until(auth, (state) => state.phase === "failed");
    expect(failed.message).toMatch(/still not signed in/);

    agents.setEnv("fake", { ...agents.getEnv("fake"), FAKE_TOKEN: "secret" });
    await auth.start("fake", "key");
    await until(auth, (state) => state.phase === "succeeded");
  });

  it("signs out when the agent supports it", async () => {
    const { auth, agents, authFile } = setup({
      FAKE_AUTH_METHODS: METHODS,
      FAKE_AUTH_LOGOUT: "1",
    });
    await auth.start("fake", "login");
    await until(auth, (state) => state.phase === "succeeded");
    expect(existsSync(authFile)).toBe(true);
    const state = await auth.logout("fake");
    expect(state).toMatchObject({ phase: "idle", supported: true });
    expect(existsSync(authFile)).toBe(false);
    expect(agents.list().agents.find((agent) => agent.id === "fake")?.auth).toBe("unauthenticated");
  });

  it("refuses to sign out when the agent has no logout", async () => {
    const { auth } = setup({ FAKE_AUTH_METHODS: METHODS });
    await expect(auth.logout("fake")).rejects.toThrow(/does not support signing out/);
  });

  it("only runs one sign-in at a time", async () => {
    const { auth } = setup({ FAKE_AUTH_METHODS: METHODS, FAKE_AUTH_ELICIT: "1" });
    const first = await auth.start("fake", "login");
    const second = await auth.start("fake", "login");
    expect(second.flowId).toBe(first.flowId);
    auth.cancel("fake");
  });

  it("closeAll ends flows that are still waiting", async () => {
    const { auth } = setup({ FAKE_AUTH_METHODS: METHODS, FAKE_AUTH_ELICIT: "1" });
    await auth.start("fake", "login");
    await until(auth, (state) => state.interaction?.type === "browser");
    auth.closeAll();
  });
});
