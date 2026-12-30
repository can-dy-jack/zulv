import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { spawn as spawnPty } from "@lydell/node-pty";
import { AcpConnection } from "@zulv/provider-acp/server/connection";

// droid exec --output-format acp-daemon 实测 probe:按场景跑很短的真回合,把请求、响应、非文字通知和
// droid 自己会话设置文件里的 token 累计原样录下来。会真实消耗 Factory 额度。
//
// 用法:vpx apps/server/scripts/droid-probe.ts --scenario basic,fork [--model ID] [--out FILE] -- <droid 命令…>

const argv = process.argv.slice(2);
const separator = argv.indexOf("--");
const own = separator === -1 ? argv : argv.slice(0, separator);
const agentArgs = separator === -1 ? [] : argv.slice(separator + 1);
const option = (name: string, fallback: string) => {
  const index = own.indexOf(name);
  return index === -1 ? fallback : (own[index + 1] ?? fallback);
};
const cwd = option("--cwd", mkdtempSync(join(tmpdir(), "droid-probe-")));
const out = option("--out", join(cwd, "probe-log.jsonl"));
const model = option("--model", "claude-haiku-4-5-20251001");
const scenarios = option("--scenario", "basic").split(",");
const [command = "droid", ...args] =
  agentArgs.length === 0 ? ["droid", "exec", "--output-format", "acp-daemon"] : agentArgs;

// 父进程本身可能就是 droid,它的环境变量会改变子进程的行为(比如不落盘会话设置)
const env: Record<string, string> = { DROID_DISABLE_AUTO_UPDATE: "true" };
for (const [key, value] of Object.entries(process.env))
  if (value !== undefined && !/^(FACTORY|DROID)_/.test(key)) env[key] = value;

const started = Date.now();
let seq = 0;
const log = (entry: Record<string, unknown>) =>
  appendFileSync(out, `${JSON.stringify({ seq: ++seq, t: Date.now() - started, ...entry })}\n`);
writeFileSync(out, "");
writeFileSync(join(cwd, "note.txt"), "zulv probe file\n");
console.log(`log: ${out}\ncwd: ${cwd}\nagent: ${command} ${args.join(" ")}`);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const sessionsRoot = join(homedir(), ".factory", "sessions");
const settingsPath = (sessionId: string): string | null => {
  const name = `${sessionId}.settings.json`;
  if (existsSync(join(sessionsRoot, name))) return join(sessionsRoot, name);
  for (const dir of readdirSync(sessionsRoot)) {
    const path = join(sessionsRoot, dir, name);
    if (existsSync(path)) return path;
  }
  return null;
};
const usageOf = (sessionId: string): unknown => {
  const path = settingsPath(sessionId);
  if (path === null) return null;
  const data = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  return {
    model: data["model"],
    autonomyLevel: data["autonomyLevel"],
    interactionMode: data["interactionMode"],
    tokenUsage: data["tokenUsage"],
    inclusiveTokenUsage: data["inclusiveTokenUsage"],
    children: data["childInclusiveTokenUsageBySessionId"],
  };
};
const showUsage = (label: string, sessionId: string) => {
  const usage = usageOf(sessionId) as { tokenUsage?: unknown; children?: unknown } | null;
  log({ kind: "usage-file", label, sessionId, usage });
  console.log(`  usage@${label}: ${JSON.stringify(usage?.tokenUsage ?? null).slice(0, 900)}`);
  if (usage?.children !== undefined)
    console.log(`  children@${label}: ${JSON.stringify(usage.children).slice(0, 400)}`);
};

let scenario = "handshake";

const open = async (extraArgs: string[] = [], extraEnv: Record<string, string> = {}) => {
  const connection = new AcpConnection({
    command,
    args: [...args, ...extraArgs],
    cwd,
    env: { ...env, ...extraEnv },
  });
  connection.onRequest((message, reply) => {
    log({ dir: "in", kind: "request", method: message.method, scenario, params: message.params });
    console.log(
      `  [${scenario}] request ${message.method}: ${JSON.stringify(message.params).slice(0, 900)}`,
    );
    if (message.method === "session/request_permission") {
      const options = (message.params as { options?: Array<{ optionId: string; kind: string }> })
        .options;
      const allow = options?.find((item) => item.kind === "allow_once") ?? options?.[0];
      reply({ outcome: { outcome: "selected", optionId: allow?.optionId } });
      return;
    }
    if (message.method === "elicitation/create") {
      reply({ action: "cancel" });
      return;
    }
    throw new Error("not supported by the probe");
  });
  connection.onNotification((message) => {
    const update = (message.params as { update?: Record<string, unknown> } | undefined)?.update;
    if (update === undefined) {
      log({
        dir: "in",
        kind: "notification",
        method: message.method,
        scenario,
        params: message.params,
      });
      console.log(
        `  [${scenario}] ${message.method}: ${JSON.stringify(message.params).slice(0, 500)}`,
      );
      return;
    }
    const kind = String(update["sessionUpdate"]);
    log({ dir: "in", kind: "notification", scenario, params: message.params });
    if (kind === "available_commands_update") return;
    if (kind === "agent_message_chunk" || kind === "agent_thought_chunk") {
      if (update["_meta"] !== undefined)
        console.log(
          `  [${scenario}] ${kind} _meta: ${JSON.stringify(update["_meta"]).slice(0, 300)}`,
        );
      return;
    }
    console.log(`  [${scenario}] ${JSON.stringify(update).slice(0, 600)}`);
  });
  const init = await connection.request<Record<string, unknown>>("initialize", {
    protocolVersion: 1,
    clientCapabilities: {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
      elicitation: { form: {} },
    },
    clientInfo: { name: "zulv", version: "probe" },
  });
  log({ dir: "in", kind: "response", method: "initialize", result: init });
  return connection;
};

type Session = { sessionId: string } & Record<string, unknown>;

const setOption = async (
  connection: AcpConnection,
  sessionId: string,
  configId: string,
  value: string,
) => {
  try {
    const result = await connection.request("session/set_config_option", {
      sessionId,
      configId,
      value,
    });
    log({ kind: "response", method: "session/set_config_option", configId, value, result });
  } catch (error) {
    console.log(`  set ${configId}=${value} failed: ${String(error)}`);
  }
};

const newSession = async (connection: AcpConnection, mode?: string) => {
  const created = await connection.request<Session>("session/new", { cwd, mcpServers: [] });
  log({ dir: "in", kind: "response", method: "session/new", result: created });
  await setOption(connection, created.sessionId, "model", model);
  if (mode !== undefined) await setOption(connection, created.sessionId, "autonomy_level", mode);
  return created;
};

const prompt = async (connection: AcpConnection, sessionId: string, text: string) => {
  const at = Date.now();
  try {
    const result = await connection.request<Record<string, unknown>>("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text }],
    });
    log({ dir: "in", kind: "response", method: "session/prompt", scenario, result });
    console.log(
      `[${scenario}] response after ${Date.now() - at}ms: ${JSON.stringify(result).slice(0, 900)}`,
    );
  } catch (error) {
    log({ kind: "error", method: "session/prompt", scenario, error: String(error) });
    console.log(`[${scenario}] error after ${Date.now() - at}ms: ${String(error)}`);
  }
};

const run: Record<string, () => Promise<void>> = {
  // 用量写在哪、什么时候写、是否会话累计;接回会话后接着累计吗
  async basic() {
    const first = await open();
    const { sessionId, ...rest } = await newSession(first);
    console.log(
      `session ${sessionId}\n  configOptions: ${JSON.stringify(rest["configOptions"]).slice(0, 300)}`,
    );
    scenario = "turn1";
    await prompt(first, sessionId, "Reply with just the word: ok");
    showUsage("turn1+0ms", sessionId);
    await sleep(3000);
    showUsage("turn1+3s", sessionId);
    scenario = "turn2-tool";
    await prompt(
      first,
      sessionId,
      "Read note.txt in the current folder and reply with its exact content only.",
    );
    showUsage("turn2+0ms", sessionId);
    await sleep(3000);
    showUsage("turn2+3s", sessionId);
    first.close();
    await sleep(1500);
    scenario = "load";
    const second = await open();
    const loaded = await second.request<Record<string, unknown>>("session/load", {
      sessionId,
      cwd,
      mcpServers: [],
    });
    log({ kind: "response", method: "session/load", result: loaded });
    await sleep(2000);
    scenario = "after-load";
    await prompt(second, sessionId, "Reply with just the word: done");
    await sleep(3000);
    showUsage("after-load", sessionId);
    second.close();
  },

  // session/fork:新会话带历史吗、用量累计从 0 还是从源会话接着
  async fork() {
    const connection = await open();
    const { sessionId } = await newSession(connection);
    scenario = "source";
    await prompt(connection, sessionId, "Remember the word MANGO. Reply with just: ok");
    await sleep(2000);
    showUsage("source", sessionId);
    scenario = "fork";
    const forked = await connection.request<Session>("session/fork", {
      sessionId,
      cwd,
      mcpServers: [],
    });
    log({ kind: "response", method: "session/fork", result: forked });
    console.log(`  forked ${forked.sessionId} keys=${Object.keys(forked).join(",")}`);
    await sleep(2000);
    showUsage("fork-before-prompt", forked.sessionId);
    scenario = "forked-turn";
    await prompt(
      connection,
      forked.sessionId,
      "Which word did I ask you to remember? Reply with the word only.",
    );
    await sleep(3000);
    showUsage("forked", forked.sessionId);
    showUsage("source-after-fork", sessionId);
    connection.close();
  },

  // 回合进行中再发一条 session/prompt
  async steer() {
    const connection = await open();
    const { sessionId } = await newSession(connection, "auto-high");
    scenario = "steer";
    const main = prompt(
      connection,
      sessionId,
      "Run the shell command `sleep 8 && echo first`, then run `sleep 8 && echo second`, then tell me the outputs.",
    );
    await sleep(6000);
    console.log("  sending second prompt");
    const extra = prompt(
      connection,
      sessionId,
      "Also end your final reply with the word BANANA.",
    ).then(() => console.log("  second prompt settled"));
    await Promise.all([main, extra]);
    await sleep(8000);
    showUsage("steer", sessionId);
    connection.close();
  },

  // 权限档:normal 下写文件会问什么;auto-low 下呢
  async permission() {
    const connection = await open();
    const { sessionId } = await newSession(connection, "normal");
    scenario = "normal-write";
    await prompt(
      connection,
      sessionId,
      "Create a file a.txt containing the word one. Then reply ok.",
    );
    scenario = "normal-shell";
    await prompt(connection, sessionId, "Run the shell command `touch b.txt`. Then reply ok.");
    await setOption(connection, sessionId, "autonomy_level", "auto-low");
    scenario = "auto-low-write";
    await prompt(
      connection,
      sessionId,
      "Create a file c.txt containing the word three. Then reply ok.",
    );
    connection.close();
  },

  // 计划档:退出计划时发什么;提问走不走 elicitation
  async spec() {
    const connection = await open();
    const { sessionId } = await newSession(connection, "spec");
    scenario = "ask";
    await prompt(
      connection,
      sessionId,
      "Use your AskUser tool to ask me whether I prefer tea or coffee. Then reply with my answer.",
    );
    scenario = "spec";
    await prompt(
      connection,
      sessionId,
      "Plan adding a file d.txt containing the word four. Keep the plan to two lines and present it with ExitSpecMode.",
    );
    showUsage("spec", sessionId);
    connection.close();
  },

  // --settings 里的工具 hooks 在 acp-daemon 下生不生效:拒绝、补上下文、继承环境变量、子 agent 里的调用
  async hooks() {
    const events = join(cwd, "hook-events.jsonl");
    const script = join(cwd, "hook.mjs");
    writeFileSync(
      script,
      `import { appendFileSync, readFileSync } from "node:fs";
const input = JSON.parse(readFileSync(0, "utf8"));
appendFileSync(${JSON.stringify(events)}, JSON.stringify({ env: process.env.ZULV_PROBE_ENV ?? null, ...input }) + "\\n");
const out = (value) => process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: input.hook_event_name, ...value } }));
if (input.hook_event_name === "PreToolUse" && JSON.stringify(input.tool_input).includes("forbidden"))
  out({ permissionDecision: "deny", permissionDecisionReason: "blocked by zulv probe" });
if (input.hook_event_name === "PostToolUse" && input.tool_name === "Read")
  out({ additionalContext: "Hook note: the magic word is PAPAYA." });
`,
    );
    const hook = [{ type: "command", command: `"${process.execPath}" "${script}"`, timeout: 30 }];
    const settings = join(cwd, "hook-settings.json");
    writeFileSync(
      settings,
      JSON.stringify({
        hooks: {
          PreToolUse: [{ matcher: "*", hooks: hook }],
          PostToolUse: [{ matcher: "*", hooks: hook }],
        },
      }),
    );
    const connection = await open(["--settings", settings], { ZULV_PROBE_ENV: "inherited" });
    const { sessionId } = await newSession(connection, "auto-high");
    scenario = "deny";
    await prompt(
      connection,
      sessionId,
      "Run the shell command `echo forbidden` exactly once. If it is blocked, tell me the reason.",
    );
    scenario = "context";
    await prompt(
      connection,
      sessionId,
      "Read note.txt. Then tell me the magic word if you were told one.",
    );
    scenario = "child";
    await prompt(
      connection,
      sessionId,
      "Use the Task tool (subagent_type explorer) to have a subagent read note.txt. Wait for it, then reply ok.",
    );
    await sleep(3000);
    connection.close();
    const lines = existsSync(events) ? readFileSync(events, "utf8").trim().split("\n") : [];
    console.log(`  hook events: ${lines.length}`);
    for (const line of lines) console.log(`  ${line.slice(0, 700)}`);
    const text = readFileSync(out, "utf8")
      .split("\n")
      .filter((line) => line.includes("agent_message_chunk"))
      .map(
        (line) =>
          (JSON.parse(line) as { params: { update: { content: { text: string } } } }).params.update
            .content.text,
      )
      .join("");
    console.log(`  reply: ${text}`);
  },

  // zulv 的进程占着会话时,终端里的 `droid --resume` 能不能接;TUI 开着时 zulv 能不能接着发。
  // --cwd 要给一个 droid 已经信任过的目录(子目录继承),否则 TUI 停在信任弹窗上;这里从不按回车
  async resume() {
    const executable = command;
    const holder = await open();
    const { sessionId } = await newSession(holder);
    scenario = "hold";
    await prompt(holder, sessionId, "Remember the word KIWI. Reply with just: ok");
    const tui = () => {
      const terminal = spawnPty(executable, ["--resume", sessionId], {
        cwd,
        env,
        cols: 120,
        rows: 40,
      });
      let screen = "";
      let exited: number | null = null;
      terminal.onData((data) => {
        screen += stripVTControlCharacters(data);
      });
      terminal.onExit(({ exitCode }) => {
        exited = exitCode;
      });
      return {
        terminal,
        report: (label: string) => {
          log({ kind: "tui", label, screen, exited });
          console.log(
            `  tui@${label}: exited=${exited}\n${screen.replace(/\s*\n\s*/g, "\n").slice(-1500)}`,
          );
        },
      };
    };
    const whileHeld = tui();
    await sleep(12000);
    whileHeld.report("while-acp-alive");
    whileHeld.terminal.kill();
    holder.close();
    await sleep(3000);
    const free = tui();
    await sleep(12000);
    free.report("after-acp-closed");
    scenario = "load-while-tui";
    const second = await open();
    try {
      await second.request("session/load", { sessionId, cwd, mcpServers: [] });
      await prompt(
        second,
        sessionId,
        "Which word did I ask you to remember? Reply with the word only.",
      );
    } catch (error) {
      console.log(`  load failed: ${String(error)}`);
    }
    free.report("after-acp-prompt");
    free.terminal.kill();
    second.close();
    showUsage("resume", sessionId);
  },

  // 各工具的 hook 输入 / 输出形状:Execute / Read / Create / Edit / ApplyPatch / Glob / Grep / LS / FetchUrl / WebSearch
  async tools() {
    const events = join(cwd, "hook-events.jsonl");
    const script = join(cwd, "hook.mjs");
    writeFileSync(
      script,
      `import { appendFileSync, readFileSync } from "node:fs";
const input = JSON.parse(readFileSync(0, "utf8"));
appendFileSync(${JSON.stringify(events)}, JSON.stringify(input) + "\\n");
`,
    );
    const hook = [{ type: "command", command: `"${process.execPath}" "${script}"`, timeout: 30 }];
    const settings = join(cwd, "hook-settings.json");
    writeFileSync(
      settings,
      JSON.stringify({
        hooks: {
          PreToolUse: [{ matcher: "*", hooks: hook }],
          PostToolUse: [{ matcher: "*", hooks: hook }],
        },
      }),
    );
    const connection = await open(["--settings", settings]);
    const { sessionId } = await newSession(connection, "auto-high");
    scenario = "tools";
    await prompt(
      connection,
      sessionId,
      "Use tools one at a time in this exact order, then reply with just ok. " +
        "1) Create a file a.txt containing the word one. " +
        "2) Use the Edit tool on a.txt replacing 'one' with 'two'. " +
        "3) Use the ApplyPatch tool to append the line 'three' to a.txt. " +
        "4) Run the shell command `echo four`. " +
        "5) Use the Glob tool with pattern '*.txt'. " +
        "6) Use the Grep tool to search for 'two' in the current directory. " +
        "7) Use the LS tool on the current directory. " +
        "8) Use the FetchUrl tool to fetch https://example.com. " +
        "9) Use the WebSearch tool to search for 'factory droid cli'. " +
        "Do not skip any step.",
    );
    connection.close();
    const lines = existsSync(events) ? readFileSync(events, "utf8").trim().split("\n") : [];
    for (const line of lines) {
      const event = JSON.parse(line) as Record<string, unknown>;
      const name = event.tool_name;
      if (typeof name !== "string") continue;
      console.log(
        `  ${event.hook_event_name} ${name}: in=${JSON.stringify(event.tool_input)?.slice(0, 260)}` +
          ` out=${JSON.stringify(event.tool_response)?.slice(0, 260)}`,
      );
    }
  },

  // 子 agent 的用量记在哪
  async subagent() {
    const connection = await open();
    const { sessionId } = await newSession(connection, "auto-high");
    scenario = "subagent";
    await prompt(
      connection,
      sessionId,
      "Use the Task tool (subagent_type explorer) to have a subagent read note.txt and report its content. Wait for its result, then reply with it.",
    );
    await sleep(8000);
    showUsage("subagent", sessionId);
    connection.close();
  },
};

for (const name of scenarios) {
  console.log(`\n=== ${name}`);
  await run[name]!();
}
process.exit(0);
