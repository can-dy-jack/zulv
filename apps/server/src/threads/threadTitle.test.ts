import type { TurnItem } from "@zulv/contracts";
import type {
  AdapterEvent,
  OpenSessionInput,
  ProviderAdapter,
  ProviderSession,
} from "@zulv/provider-core/server/adapter";
import { describe, expect, it } from "vite-plus/test";
import type { AgentDef, AgentResolver } from "../agents/agents.ts";
import {
  buildTitlePrompt,
  createTitleGenerator,
  isProvisionalTitle,
  firstUserText,
  renderTitleContext,
  sanitizeTitle,
  seedTitle,
  titleModelPicker,
} from "./threadTitle.ts";

const item = (type: TurnItem["type"], text: string, status: TurnItem["status"] = "completed") =>
  ({ id: text, threadId: "t", runId: "r", ordinal: 1, type, status, text, tool: null }) as TurnItem;

describe("seedTitle", () => {
  it("takes the first line with content, squeezed, and cuts long ones on a character boundary", () => {
    expect(seedTitle("\n  fix   the\tlogin bug \nsecond line")).toBe("fix the login bug");
    expect(seedTitle("   \n ")).toBeNull();
    const cut = seedTitle("a".repeat(100));
    expect(cut).toBe(`${"a".repeat(40)}…`);
    // an emoji is one character, never half of one
    expect(seedTitle("👍".repeat(41))).toBe(`${"👍".repeat(40)}…`);
    expect(seedTitle("修复登录页面的问题")).toBe("修复登录页面的问题");
  });
});

describe("sanitizeTitle", () => {
  it.each([
    ["Fix login redirect", "Fix login redirect"],
    ['"Fix login redirect"', "Fix login redirect"],
    ["“修复登录跳转”", "修复登录跳转"],
    ["Title: Fix login redirect.", "Fix login redirect"],
    ["标题:修复登录跳转。", "修复登录跳转"],
    ["# **Fix login redirect**", "Fix login redirect"],
    ['{"title": "Fix login redirect"}', "Fix login redirect"],
    ["```\nFix login redirect\n```", "Fix login redirect"],
    ["\n\nFix login\nBecause the user said so", "Fix login"],
    ["   ", ""],
  ])("%j -> %j", (raw, expected) => {
    expect(sanitizeTitle(raw)).toBe(expected);
  });

  it("caps runaway replies", () => {
    expect(sanitizeTitle("x".repeat(500))).toBe(`${"x".repeat(80)}…`);
  });
});

describe("title context", () => {
  it("uses the first user message for the first title", () => {
    expect(firstUserText([item("assistant_message", "hi"), item("user_message", " do it ")])).toBe(
      "do it",
    );
    expect(firstUserText([])).toBe("");
  });

  it("renders only what the user and agent said, and keeps the first and the latest within budget", () => {
    const items = [
      item("user_message", "u1"),
      item("reasoning", "thinking"),
      item("tool_call", "ls"),
      item("assistant_message", "a1"),
      item("assistant_message", "unfinished", "running"),
      item("user_message", "u2"),
      item("user_message", "u3"),
    ];
    expect(renderTitleContext(items)).toBe("User: u1\n\nAssistant: a1\n\nUser: u2\n\nUser: u3");
    expect(renderTitleContext(items, 20)).toBe("User: u1\n\n(2 messages omitted.)\n\nUser: u3");
    expect(renderTitleContext([item("reasoning", "x")])).toBe("");
  });

  it("builds a prompt per mode, with the previous title only when regenerating", () => {
    const first = buildTitlePrompt({ mode: "initial", text: "fix login" });
    expect(first).toContain("fix login");
    expect(first).not.toContain("previous title");
    const again = buildTitlePrompt({ mode: "regenerate", text: "User: x", previousTitle: "Old" });
    expect(again).toContain('The previous title was "Old"');
    expect(again).toContain("User: x");
  });
});

describe("titleModelPicker", () => {
  const catalog = {
    currentId: "default",
    models: [
      { id: "default", name: "Default" },
      { id: "gpt-5.6-luna", name: "5.6 Luna" },
      { id: "gpt-6-luna", name: "6 Luna" },
      { id: "haiku", name: "Haiku" },
    ],
  };
  it("takes the first pattern that matches, in order", () => {
    expect(titleModelPicker([/^gpt-6-luna$/, /luna/i])(catalog)).toBe("gpt-6-luna");
    expect(titleModelPicker([/luna/i])(catalog)).toBe("gpt-5.6-luna");
    expect(titleModelPicker([/^opus$/, /haiku/i])(catalog)).toBe("haiku");
  });
  it("leaves the choice to the agent when nothing matches or nothing is preferred", () => {
    expect(titleModelPicker([/^opus$/])(catalog)).toBeUndefined();
    expect(titleModelPicker(undefined)(catalog)).toBeUndefined();
    expect(titleModelPicker([/luna/i])({ models: [], currentId: null })).toBeUndefined();
  });
});

interface StubOptions {
  readonly reply?: (session: StubSession) => void;
  readonly openFails?: string;
  readonly hang?: boolean;
}

class StubSession implements ProviderSession {
  readonly nativeSessionId = "stub";
  readonly resumed = false;
  listener: (event: AdapterEvent) => void = () => {};
  closedListener: () => void = () => {};
  prompt = "";
  closed = 0;
  interrupted = 0;
  responded: Array<{ nativeKey: string; optionId: string }> = [];
  private readonly options: StubOptions;
  constructor(options: StubOptions) {
    this.options = options;
  }
  startTurn(input: { runId: string; text: string }) {
    this.prompt = input.text;
    if (!this.options.hang) queueMicrotask(() => this.options.reply?.(this));
  }
  emit(event: AdapterEvent) {
    this.listener(event);
  }
  say(text: string) {
    this.emit({
      type: "item.delta",
      runId: "r",
      nativeKey: "a:1",
      itemType: "assistant_message",
      text,
    });
  }
  end(status: "completed" | "failed" = "completed", error: string | null = null) {
    this.emit({ type: "turn.terminal", runId: "r", status, error });
  }
  interruptTurn() {
    this.interrupted += 1;
  }
  respondToRequest(input: { nativeKey: string; optionId: string }) {
    this.responded.push(input);
  }
  onEvent(listener: (event: AdapterEvent) => void) {
    this.listener = listener;
  }
  setModel() {
    return Promise.resolve();
  }
  setRuntimeMode() {
    return Promise.resolve();
  }

  setContextWindow() {
    return Promise.resolve();
  }
  compaction() {
    return { native: false, instructions: false, automatic: false };
  }
  setThinkingLevel() {
    return Promise.resolve();
  }
  modelState() {
    return { modelId: null, thinking: null };
  }
  onClosed(listener: () => void) {
    this.closedListener = listener;
  }
  close() {
    this.closed += 1;
    return Promise.resolve();
  }
}

function harness(options: StubOptions & { enabled?: boolean; demo?: boolean } = {}) {
  const sessions: StubSession[] = [];
  const opened: OpenSessionInput[] = [];
  const adapter: ProviderAdapter = {
    id: "stub",
    capabilities: { approvals: true },
    openSession: (input) => {
      opened.push(input);
      if (options.openFails !== undefined) return Promise.reject(new Error(options.openFails));
      const session = new StubSession(options);
      sessions.push(session);
      return Promise.resolve(session);
    },
    listModels: () => Promise.resolve({ models: [], currentId: null }),
    inspect: () => Promise.resolve({ version: null, auth: "unknown" }),
  };
  const agent: AgentDef = {
    id: options.demo ? "demo" : "codex",
    name: "x",
    kind: "acp",
    command: [],
    builtin: true,
    source: "builtin",
    env: {},
    enabledByDefault: true,
    titleModels: [/luna/i],
  };
  const agents: AgentResolver = {
    get: (id) => (id === agent.id ? { agent, adapter } : null),
    isEnabled: () => options.enabled !== false,
    defaultId: () => agent.id,
  };
  return { sessions, opened, titles: createTitleGenerator({ agents, timeoutMs: 200 }) };
}

const request = {
  agentId: "codex",
  mode: "initial",
  text: "fix login",
  previousTitle: "t",
} as const;

describe("title generator", () => {
  it("asks the thread's agent in a throwaway session, with its preferred cheap model", async () => {
    const { titles, sessions, opened } = harness({
      reply: (session) => {
        session.say('"Fix login');
        session.say(' redirect."');
        session.end();
      },
    });
    await expect(titles.generate(request)).resolves.toBe("Fix login redirect");
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({ ephemeral: true });
    expect(opened[0]!.threadId).toMatch(/^title-/);
    expect(
      opened[0]!.pickModel?.({
        currentId: null,
        models: [{ id: "gpt-6-luna", name: "Luna" }],
      }),
    ).toBe("gpt-6-luna");
    expect(sessions[0]!.prompt).toContain("fix login");
    expect(sessions[0]!.closed).toBe(1);
  });

  it("takes the last non-empty message of the reply", async () => {
    const { titles } = harness({
      reply: (session) => {
        session.emit({
          type: "item.updated",
          runId: "r",
          nativeKey: "a:1",
          item: {
            type: "assistant_message",
            status: "completed",
            text: "Let me think",
            tool: null,
          },
        });
        session.emit({
          type: "item.updated",
          runId: "r",
          nativeKey: "a:2",
          item: { type: "assistant_message", status: "completed", text: "Real Title", tool: null },
        });
        session.end();
      },
    });
    await expect(titles.generate(request)).resolves.toBe("Real Title");
  });

  it("never grants a tool permission", async () => {
    const { titles, sessions } = harness({
      reply: (session) => {
        session.emit({
          type: "request.opened",
          runId: "r",
          nativeKey: "p:1",
          title: "Run ls",
          options: [
            { optionId: "yes", name: "Allow", kind: "allow_once" },
            { optionId: "no", name: "Reject", kind: "reject_once" },
          ],
        });
        session.say("Title");
        session.end();
      },
    });
    await expect(titles.generate(request)).resolves.toBe("Title");
    expect(sessions[0]!.responded).toEqual([{ nativeKey: "p:1", optionId: "no" }]);
  });

  it("interrupts when a permission has no way to say no", async () => {
    const { titles, sessions } = harness({
      reply: (session) => {
        session.emit({
          type: "request.opened",
          runId: "r",
          nativeKey: "p:1",
          title: "Run ls",
          options: [{ optionId: "yes", name: "Allow", kind: "allow_once" }],
        });
        session.end("failed", "cancelled");
      },
    });
    await expect(titles.generate(request)).rejects.toThrow("cancelled");
    expect(sessions[0]!.interrupted).toBe(1);
    expect(sessions[0]!.responded).toEqual([]);
  });

  it("fails on an empty reply, a failed turn, a session that will not open, and a hang", async () => {
    await expect(
      harness({ reply: (session) => session.end() }).titles.generate(request),
    ).rejects.toThrow("no title");
    await expect(
      harness({ reply: (session) => session.end("failed", "boom") }).titles.generate(request),
    ).rejects.toThrow("boom");
    await expect(harness({ openFails: "not logged in" }).titles.generate(request)).rejects.toThrow(
      "not logged in",
    );
    const hung = harness({ hang: true });
    await expect(hung.titles.generate(request)).rejects.toThrow("Timed out");
    expect(hung.sessions[0]!.closed).toBe(1);
  });

  it("does not call a turned-off or unknown agent, and skips the demo agent", async () => {
    await expect(harness({ enabled: false }).titles.generate(request)).rejects.toThrow(
      "turned off",
    );
    await expect(harness().titles.generate({ ...request, agentId: "nope" })).rejects.toThrow(
      "Unknown agent",
    );
    const demo = harness({ demo: true });
    await expect(demo.titles.generate({ ...request, agentId: "demo" })).resolves.toBeNull();
    expect(demo.opened).toEqual([]);
  });
});

describe("isProvisionalTitle", () => {
  const first = "Please help me design a retry policy for flaky HTTP calls";
  it("treats a truncated or verbatim copy of the first message as a placeholder", () => {
    expect(isProvisionalTitle("Please help me design a retry policy for", first)).toBe(true);
    expect(isProvisionalTitle(first, first)).toBe(true);
    expect(isProvisionalTitle("please  help me design", first)).toBe(true);
    expect(isProvisionalTitle("Design a retry policy for flaky HTTP calls ...", first)).toBe(true);
    expect(isProvisionalTitle("Please help me design a retry policy for flaky…", first)).toBe(true);
    expect(isProvisionalTitle("   ", first)).toBe(true);
  });

  it("accepts a real title", () => {
    expect(isProvisionalTitle("Retry policy for flaky HTTP calls", first)).toBe(false);
    expect(isProvisionalTitle("Retry policy", "")).toBe(false);
  });
});
