import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { tempDir } from "./helpers.ts";

const SUPERVISOR = fileURLToPath(new URL("../../../scripts/dev-supervisor.ts", import.meta.url));
const procs: ChildProcess[] = [];
const strayPids: number[] = [];

afterEach(() => {
  for (const proc of procs.splice(0)) proc.kill("SIGKILL");
  for (const pid of strayPids.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // 已经退出
    }
  }
});

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function untilDead(pid: number, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (isAlive(pid) && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 25));
  return !isAlive(pid);
}

/** 受监督的子进程:打印自己的 pid,收到 SIGTERM 就退出。 */
function setup(
  childSource = 'console.log("child started", process.pid); setInterval(() => {}, 1000); process.on("SIGTERM", () => process.exit(0));',
) {
  const dir = tempDir("ade-dev-");
  writeFileSync(join(dir, "child.mjs"), childSource);
  writeFileSync(join(dir, "src.ts"), "export {};\n");
  return {
    dir,
    args: [SUPERVISOR, "--watch", dir, "--", process.execPath, join(dir, "child.mjs")],
  };
}

/** 收集进程的 stdout,按条件等待。 */
function output(proc: ChildProcess) {
  let text = "";
  const waiters = new Set<() => void>();
  proc.stdout!.on("data", (chunk: Buffer) => {
    text += chunk.toString();
    for (const waiter of [...waiters]) waiter();
  });
  return {
    get text() {
      return text;
    },
    until<T>(probe: (text: string) => T | false | undefined, timeoutMs = 10_000): Promise<T> {
      return new Promise((resolve, reject) => {
        const check = () => {
          const value = probe(text);
          if (value !== undefined && value !== false) {
            waiters.delete(check);
            clearTimeout(timer);
            resolve(value);
          }
        };
        const timer = setTimeout(() => {
          waiters.delete(check);
          reject(new Error(`timed out; output: ${text}`));
        }, timeoutMs);
        waiters.add(check);
        check();
      });
    },
  };
}

const startedPids = (text: string) =>
  [...text.matchAll(/child started (\d+)/g)].map((m) => Number(m[1]));

describe("dev-supervisor", () => {
  it("restarts the child when a watched file changes", async () => {
    const { dir, args } = setup();
    const supervisor = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "inherit"] });
    procs.push(supervisor);
    const out = output(supervisor);
    const [first] = await out.until((t) => startedPids(t).length >= 1 && startedPids(t));

    writeFileSync(join(dir, "src.ts"), "export const changed = true;\n");
    const pids = await out.until((t) => startedPids(t).length >= 2 && startedPids(t));

    expect(pids[1]).not.toBe(first);
    expect(await untilDead(first!)).toBe(true);
    strayPids.push(...pids);
  });

  it("ignores test files", async () => {
    const { dir, args } = setup();
    const supervisor = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "inherit"] });
    procs.push(supervisor);
    const out = output(supervisor);
    await out.until((t) => startedPids(t).length >= 1);

    writeFileSync(join(dir, "thing.test.ts"), "export {};\n");
    writeFileSync(join(dir, "src.ts"), "export const second = 1;\n");
    await out.until((t) => startedPids(t).length >= 2);
    // 只因为 src.ts 重启了一次
    expect(startedPids(out.text)).toHaveLength(2);
    strayPids.push(...startedPids(out.text));
  });

  it("waits for changes after the child crashes, then starts it again", async () => {
    const { dir, args } = setup('console.log("child started", process.pid); process.exit(1);');
    const supervisor = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "inherit"] });
    procs.push(supervisor);
    const out = output(supervisor);
    await out.until((t) => t.includes("waiting for file changes"));
    expect(startedPids(out.text)).toHaveLength(1);

    writeFileSync(join(dir, "src.ts"), "export const x = 1;\n");
    await out.until((t) => startedPids(t).length >= 2);
  });

  it("stops the child and exits when it receives SIGTERM", async () => {
    const { args } = setup();
    const supervisor = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "inherit"] });
    procs.push(supervisor);
    const exited = new Promise<number | null>((resolve) =>
      supervisor.once("exit", (code) => resolve(code)),
    );
    const out = output(supervisor);
    const [pid] = await out.until((t) => startedPids(t).length >= 1 && startedPids(t));
    strayPids.push(pid!);

    supervisor.kill("SIGTERM");

    expect(await exited).toBe(0);
    expect(await untilDead(pid!)).toBe(true);
  });

  it("does not leave orphans when its parent is killed, even through an intermediate sh", async () => {
    const { args } = setup();
    // 中间进程充当 `vp run`:它拉起一个 sh(像 vp 那样),sh 再拉起 supervisor。
    // 强杀中间进程后,supervisor 的直接父进程 sh 仍然活着,只能靠祖先检测发现。
    const middle = spawn(
      process.execPath,
      [
        "-e",
        `const { spawn } = require("node:child_process");
         const line = [process.execPath, ...${JSON.stringify(args)}].map((a) => JSON.stringify(a)).join(" ");
         const sh = spawn("/bin/sh", ["-c", line + "; exit $?"], { stdio: ["ignore", "pipe", "inherit"] });
         sh.stdout.on("data", (d) => process.stdout.write(d));
         console.log("sh", sh.pid);
         setInterval(() => {}, 1000);`,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    procs.push(middle);
    const out = output(middle);
    const shPid = await out.until((t) => {
      const match = /sh (\d+)/.exec(t);
      return match?.[1] !== undefined && startedPids(t).length >= 1 ? Number(match[1]) : undefined;
    });
    const [childPid] = startedPids(out.text);
    const supervisorPid = Number(
      execFileSync("pgrep", ["-P", String(shPid)], { encoding: "utf8" })
        .trim()
        .split("\n")[0],
    );
    strayPids.push(shPid, supervisorPid, childPid!);

    middle.kill("SIGKILL");

    expect(await untilDead(supervisorPid)).toBe(true);
    expect(await untilDead(childPid!)).toBe(true);
  });
});

describe("dev-supervisor with a shim in front of the real process", () => {
  it("stops the real process behind an sh wrapper before starting the next one", async () => {
    const { dir } = setup();
    const portProbe = createServer();
    const port = await new Promise<number>((resolve) =>
      portProbe.listen(0, "127.0.0.1", () => {
        const { port } = portProbe.address() as { port: number };
        portProbe.close(() => resolve(port));
      }),
    );
    writeFileSync(
      join(dir, "server.mjs"),
      `import { createServer } from "node:net";
       const server = createServer();
       server.on("error", (e) => { console.log("child failed", e.code); process.exit(1); });
       server.listen(${port}, "127.0.0.1", () => console.log("child started", process.pid));
       process.on("SIGTERM", () => server.close(() => process.exit(0)));`,
    );
    // pnpm 的 node_modules/.bin/node 就是这样的包装:sh 里再起真正的 node
    const wrapper = `${JSON.stringify(process.execPath)} ${JSON.stringify(join(dir, "server.mjs"))}; exit $?`;
    const supervisor = spawn(
      process.execPath,
      [SUPERVISOR, "--watch", dir, "--", "/bin/sh", "-c", wrapper],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    procs.push(supervisor);
    const out = output(supervisor);
    const [first] = await out.until((t) => startedPids(t).length >= 1 && startedPids(t));

    for (let round = 2; round <= 3; round += 1) {
      writeFileSync(join(dir, "src.ts"), `export const round = ${round};\n`);
      await out.until((t) => startedPids(t).length >= round || t.includes("child failed"));
    }

    expect(out.text).not.toContain("child failed");
    expect(startedPids(out.text)).toHaveLength(3);
    expect(await untilDead(first!)).toBe(true);
    strayPids.push(...startedPids(out.text));
  });
});
