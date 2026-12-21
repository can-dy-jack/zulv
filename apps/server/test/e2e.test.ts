import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { RESTART_MESSAGE } from "../src/core.ts";
import { id, tempDir } from "./helpers.ts";
import { TestClient } from "./wsClient.ts";

const BIN = fileURLToPath(new URL("../src/bin.ts", import.meta.url));

interface RunningServer {
  readonly child: ChildProcess;
  readonly port: number;
  readonly token: string;
  readonly exited: Promise<number | null>;
}

const children: ChildProcess[] = [];
const strayPids: number[] = [];
const clients: TestClient[] = [];

afterEach(() => {
  for (const client of clients.splice(0)) client.close();
  for (const child of children.splice(0)) child.kill("SIGKILL");
  for (const pid of strayPids.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // 已经退出
    }
  }
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
}

async function startServer(home: string, port: number): Promise<RunningServer> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ZULV_HOME: home,
    ZULV_PORT: String(port),
    // 后台检查 Provider 状态会多 spawn 子进程,这里要数的是 agent 的子进程
    ZULV_AGENT_HEALTH: "0",
    ZULV_AUTO_TITLE: "0",
    ZULV_KEEP_AWAKE: "0",
    ZULV_DEMO_AGENT: "1",
  };
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", BIN], {
    env,
    stdio: ["ignore", "pipe", "inherit"],
  });
  children.push(child);
  const exited = new Promise<number | null>((resolve) =>
    child.once("exit", (code) => resolve(code)),
  );
  const token = await new Promise<string>((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => reject(new Error(`server did not start: ${output}`)), 10_000);
    child.stdout!.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      const match = /#token=([0-9a-f]+)/.exec(output);
      if (match?.[1] !== undefined) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    void exited.then(() => reject(new Error(`server exited early: ${output}`)));
  });
  return { child, port, token, exited };
}

async function connect(server: RunningServer): Promise<TestClient> {
  const client = await TestClient.open(server.port, `http://127.0.0.1:${server.port}`);
  clients.push(client);
  await client.request("hello", { token: server.token });
  return client;
}

const childPids = (pid: number): number[] => {
  try {
    return execFileSync("pgrep", ["-P", String(pid)], { encoding: "utf8" })
      .split("\n")
      .filter(Boolean)
      .map(Number);
  } catch {
    return [];
  }
};

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function untilDead(pid: number, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (isAlive(pid) && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 25));
  return !isAlive(pid);
}

/** 加项目、建线程、发一条会让 agent 卡住的消息,并等到流式输出开始。 */
async function startStreamingRun(client: TestClient) {
  const project = await client.request("addProject", { path: tempDir() });
  const threadId = id("thread");
  await client.request("dispatchCommand", {
    type: "thread.create",
    commandId: id("cmd"),
    threadId,
    projectId: project.id,
    title: "t",
    agentId: "demo", // 不依赖这台机器上装了什么
  });
  const sub = await client.subscribe("subscribeThread", { threadId });
  const runId = id("run");
  await client.request("dispatchCommand", {
    type: "message.dispatch",
    commandId: id("cmd"),
    threadId,
    runId,
    itemId: id("item"),
    text: "hang on",
  });
  await client.until(() =>
    client
      .items(sub)
      .find(
        (i) =>
          i.kind === "event" &&
          i.event.type === "turn-item.updated" &&
          i.event.payload.type === "assistant_message",
      ),
  );
  return { threadId, runId };
}

describe("real server process", () => {
  it("explains a port conflict instead of dumping a stack trace", async () => {
    const port = await freePort();
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(port, "127.0.0.1", resolve));
    try {
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        ZULV_HOME: tempDir("ade-home-"),
        ZULV_PORT: String(port),
        ZULV_AGENT_HEALTH: "0",
        ZULV_AUTO_TITLE: "0",
        ZULV_KEEP_AWAKE: "0",
        ZULV_DEMO_AGENT: "1",
      };
      const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", BIN], {
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      children.push(child);
      let stderr = "";
      child.stderr!.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
      const code = await new Promise<number | null>((resolve) =>
        child.once("exit", (c) => resolve(c)),
      );

      expect(code).toBe(1);
      expect(stderr).toContain(`Port ${port} on 127.0.0.1 is already in use`);
      expect(stderr).toContain("lsof");
      expect(stderr).not.toContain("UVExceptionWithHostPort");
    } finally {
      blocker.close();
    }
  });

  it("shuts down gracefully on SIGTERM and leaves no agent subprocess behind", async () => {
    const server = await startServer(tempDir("ade-home-"), await freePort());
    const client = await connect(server);
    await startStreamingRun(client);
    const agents = childPids(server.child.pid!);
    expect(agents.length).toBe(1);
    strayPids.push(...agents);

    server.child.kill("SIGTERM");

    expect(await server.exited).toBe(0);
    expect(await untilDead(agents[0]!)).toBe(true);
  }, 20_000);

  it("recovers after kill -9: reconnectable, run interrupted, nothing stuck running, can send again", async () => {
    const home = tempDir("ade-home-");
    const port = await freePort();
    const first = await startServer(home, port);
    const client = await connect(first);
    const { threadId, runId } = await startStreamingRun(client);
    strayPids.push(...childPids(first.child.pid!));

    first.child.kill("SIGKILL");
    await first.exited;
    await client.closed;

    const second = await startServer(home, port);
    expect(second.token).toBe(first.token);
    const again = await connect(second);
    const sub = await again.subscribe("subscribeThread", { threadId });
    const snapshot = again.items(sub)[0];

    expect(snapshot.kind).toBe("snapshot");
    expect(snapshot.projection.runs.find((r: { id: string }) => r.id === runId)).toMatchObject({
      status: "interrupted",
      error: RESTART_MESSAGE,
    });
    expect(
      snapshot.projection.turnItems.some((i: { status: string }) => i.status === "running"),
    ).toBe(false);

    await again.request("dispatchCommand", {
      type: "message.dispatch",
      commandId: id("cmd"),
      threadId,
      runId: id("run"),
      itemId: id("item"),
      text: "hello again",
    });
    await again.until(() =>
      again
        .items(sub)
        .find(
          (i) =>
            i.kind === "event" &&
            i.event.type === "run.updated" &&
            i.event.payload.status === "completed",
        ),
    );
    // 重启之后接回了 agent 此前的会话(不是开了新的)
    const replies = again
      .items(sub)
      .flatMap((i) =>
        i.kind === "event" &&
        i.event.type === "turn-item.updated" &&
        i.event.payload.type === "assistant_message"
          ? [i.event.payload.text as string]
          : [],
      );
    expect(replies.at(-1)).toBe("echo[resumed]: hello again ");
  }, 20_000);
});
