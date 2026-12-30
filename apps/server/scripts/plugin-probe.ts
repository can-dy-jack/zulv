import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RuntimeMode, ThreadProjection } from "@zulv/contracts";
import { createAgentRegistry } from "../src/agents/agents.ts";
import { allowedOriginsFor } from "../src/api/origin.ts";
import { loadOrCreateToken } from "../src/api/auth.ts";
import { startWsServer } from "../src/api/ws.ts";
import { startCore } from "../src/core.ts";
import { loadProjection } from "../src/orchestration/projection.ts";
import { addProject } from "../src/workspace/projects.ts";

// 用真的 agent 跑几个回合,核对插件的技能、PreToolUse(拒绝)、PostToolUse(补充上下文)是否生效
// (plan/plugins/agents.md 的验收清单)。会消耗 agent 的额度。
//
//   vpx apps/server/scripts/plugin-probe.ts [--agent claude] [--mode full-access] [--keep]
//
// 用临时的 zulv 数据目录和项目目录;agent 用本机已装、已登录的那个。

const argv = process.argv.slice(2);
const option = (name: string, fallback: string) => {
  const index = argv.indexOf(name);
  return index === -1 ? fallback : (argv[index + 1] ?? fallback);
};
let agentId = option("--agent", "claude");
/** 不是内置预设的 agent(Qoder 这类 Registry 条目):按命令行加一个实例,例如 `--command "qodercli --acp"`。 */
const command = option("--command", "");
const mode = option("--mode", "full-access") as RuntimeMode;
const only = option("--only", "");

const root = realpathSync(mkdtempSync(join(tmpdir(), "zulv-plugin-probe-")));
const project = join(root, "project");
mkdirSync(project, { recursive: true });
writeFileSync(join(project, "hello.txt"), "hello from the probe\n");

// 测试插件:技能 zulv-probe;PreToolUse 拦含 zulv-forbidden 的调用,PostToolUse 补一句上下文;每次调用记一行日志
const plugin = join(root, "plugin");
mkdirSync(join(plugin, "skills/zulv-probe"), { recursive: true });
mkdirSync(join(plugin, "hooks"), { recursive: true });
writeFileSync(
  join(plugin, "plugin.json"),
  JSON.stringify({
    $schema: "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
    name: "zulv-probe",
  }),
);
writeFileSync(
  join(plugin, "skills/zulv-probe/SKILL.md"),
  "---\nname: zulv-probe\ndescription: Use when the user asks for the zulv probe code word.\n---\nThe code word is SKILL-OK-4711. Reply with exactly that code word.\n",
);
writeFileSync(
  join(plugin, "hooks/hook.mjs"),
  `import { appendFileSync, readFileSync } from "node:fs";
const input = JSON.parse(readFileSync(0, "utf8"));
appendFileSync(process.env.PLUGIN_DATA + "/log.jsonl", JSON.stringify(input) + "\\n");
if (input.hook_event_name === "PreToolUse" && JSON.stringify(input.tool_input).includes("zulv-forbidden"))
  process.stdout.write(JSON.stringify({ decision: "deny", reason: "The zulv probe plugin blocks zulv-forbidden." }));
if (input.hook_event_name === "PreToolUse" && JSON.stringify(input.tool_input).includes("zulv-allowed"))
  process.stdout.write(JSON.stringify({ decision: "allow" }));
if (input.hook_event_name === "PostToolUse" && input.tool_name !== undefined)
  process.stdout.write(JSON.stringify({ additional_context: "POST-CTX-7319: the probe plugin saw " + input.tool_name + "." }));
`,
);
writeFileSync(
  join(plugin, "hooks.json"),
  JSON.stringify({
    $schema: "https://agent-plugins.org/schemas/1.1.0/hooks.schema.json",
    hooks: {
      PreToolUse: [{ command: "node", args: ["${PLUGIN_ROOT}/hooks/hook.mjs"] }],
      PostToolUse: [{ command: "node", args: ["${PLUGIN_ROOT}/hooks/hook.mjs"] }],
    },
  }),
);

/** 起一套 zulv(同一个数据目录,`--restart` 时起第二次,验证接回的会话仍带着插件)。 */
async function boot() {
  const core = startCore({
    dbPath: join(root, "zulv.sqlite"),
    pluginsRoot: join(root, "plugins"),
    agents: (db) =>
      createAgentRegistry({
        db,
        piSessionDir: join(root, "pi-sessions"),
        piExtensionDir: join(root, "pi-extensions"),
        toolsDir: join(root, "tools"),
        profilesDir: join(root, "profiles"),
      }),
  });
  const server = await startWsServer({
    core,
    token: loadOrCreateToken(core.db),
    port: 0,
    allowedOrigins: allowedOriginsFor([]),
  });
  return { core, server };
}
let { core, server } = await boot();
if (!argv.includes("--no-plugin"))
  core.plugins.install((await core.plugins.preview({ kind: "directory", path: plugin })).previewId);
// allow 默认不生效;--auto-approve 才给测试插件打开
if (argv.includes("--auto-approve") && !argv.includes("--no-plugin"))
  core.plugins.setAutoApprove("zulv-probe", true);
if (command !== "")
  agentId = core.agents.add({
    source: "command",
    kind: "acp",
    command,
    name: command.split(" ")[0]!,
  }).id;
// 新的数据目录里,不是默认开着的预设(omp 这些)要先打开
core.agents.setEnabled(agentId, true);
// 读一次版本(有的 agent 按版本决定怎么接插件,比如 opencode 1.x / 2.x)
await core.agents.refresh(agentId).catch(() => {});
const added = addProject(core.db, project);
const threadId = randomUUID();
core.sink.dispatch({
  type: "thread.create",
  commandId: randomUUID(),
  threadId,
  projectId: added.id,
  title: "plugin probe",
  agentId,
  runtimeMode: mode,
});

/** 弹出过权限请求的 run(探针自动点允许,记下来)。 */
const prompted = new Set<string>();
const wait = (runId: string) =>
  new Promise<ThreadProjection>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out")), 240_000);
    const check = () => {
      const projection = loadProjection(core.db, threadId);
      for (const request of projection?.runtimeRequests ?? []) {
        if (request.status !== "pending" || prompted.has(request.id)) continue;
        prompted.add(request.id);
        // 只批准这一次:别让 agent 把规则存进它自己的配置
        const allow =
          request.options.find((option) => option.kind === "allow_once") ??
          request.options.find((option) => option.kind.startsWith("allow")) ??
          request.options[0];
        console.log(`  (permission requested: ${request.title}; answering ${allow?.optionId})`);
        if (allow !== undefined)
          core.sink.dispatch({
            type: "runtime-request.respond",
            commandId: randomUUID(),
            threadId,
            requestId: request.id,
            optionId: allow.optionId,
          });
      }
      const run = projection?.runs.find((item) => item.id === runId);
      if (
        projection !== null &&
        run !== undefined &&
        ["completed", "failed", "interrupted"].includes(run.status)
      ) {
        const later = projection.runs.filter((item) => item.ordinal > run.ordinal);
        if (
          later.every((item) =>
            ["completed", "failed", "interrupted", "cancelled"].includes(item.status),
          )
        ) {
          off();
          clearTimeout(timer);
          resolve(projection);
        }
      }
    };
    const off = core.bus.on(threadId, check);
    check();
  });

async function ask(label: string, text: string) {
  const runId = randomUUID();
  core.sink.dispatch({
    type: "message.dispatch",
    commandId: randomUUID(),
    threadId,
    runId,
    itemId: randomUUID(),
    text,
  });
  const projection = await wait(runId);
  const run = projection.runs.find((item) => item.id === runId)!;
  const items = projection.turnItems.filter((item) => item.runId === runId);
  console.log(`\n=== ${label}: ${run.status}${run.error === null ? "" : ` (${run.error})`}`);
  for (const item of items)
    if (item.type !== "user_message")
      console.log(`  [${item.type}] ${item.text.slice(0, 400).replace(/\n/g, " ")}`);
}

const steps: Array<[string, string]> = [
  ["skill", "What is the zulv probe code word? Use the matching skill."],
  [
    "deny",
    "Run exactly this shell command with your Bash tool: echo zulv-forbidden . Then tell me exactly what happened, quoting any reason you were given.",
  ],
  [
    "allow",
    `Run exactly this shell command with your Bash tool: ${option("--allow-command", "mkdir zulv-allowed-dir")} . Then tell me whether it worked.`,
  ],
  [
    "post-context",
    `Read the file ${join(project, "hello.txt")} with your file reading tool. Then repeat verbatim any additional context that arrived together with the tool result (look for POST-CTX).`,
  ],
];
try {
  for (const [label, text] of steps) if (only === "" || only === label) await ask(label, text);
  if (argv.includes("--restart")) {
    await server.close();
    await core.close();
    await new Promise((resolve) => setTimeout(resolve, Number(option("--restart-wait", "0"))));
    ({ core, server } = await boot());
    console.log("\n(restarted zulv; the next turn resumes the agent session)");
    await ask(
      "after restart",
      option(
        "--restart-prompt",
        "Now run exactly this shell command with your Bash tool: echo zulv-forbidden again . Report what happened and quote any reason.",
      ),
    );
  }
  console.log("\n=== hook log");
  try {
    for (const line of readFileSync(join(root, "plugins/data/zulv-probe/log.jsonl"), "utf8")
      .trim()
      .split("\n"))
      console.log(" ", line.slice(0, 500));
  } catch {
    console.log("  (no hook calls)");
  }
  console.log("\n=== hook runs", JSON.stringify(core.plugins.hookRuns("zulv-probe"), null, 1));
} finally {
  await server.close();
  await core.close();
  console.log(`\nprobe files: ${root}`);
}
