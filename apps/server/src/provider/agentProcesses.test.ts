import { describe, expect, it } from "vite-plus/test";
import {
  commandLabel,
  createAgentProcesses,
  parseEtime,
  parsePsProcesses,
  pickAgentProcesses,
} from "./agentProcesses.ts";

describe("parseEtime", () => {
  it("reads mm:ss, hh:mm:ss and dd-hh:mm:ss", () => {
    expect(parseEtime("00:07")).toBe(7);
    expect(parseEtime("12:34")).toBe(754);
    expect(parseEtime("01:00:05")).toBe(3605);
    expect(parseEtime("2-03:04:05")).toBe(2 * 86400 + 3 * 3600 + 4 * 60 + 5);
    expect(parseEtime("x")).toBeNull();
  });
});

describe("commandLabel", () => {
  it("takes the -c script", () => {
    expect(commandLabel("/bin/zsh -lc npm run dev")).toBe("npm run dev");
    expect(commandLabel("/bin/bash -c -l sleep 600")).toBe("sleep 600");
  });

  it("unwraps Claude Code's eval wrapper", () => {
    expect(
      commandLabel(
        "/bin/zsh -c -l source /Users/a/.claude/shell-snapshots/snapshot-zsh-1.sh && eval 'npm run dev -- --port 3000' \\< /dev/null && pwd -P >| /tmp/claude-1-cwd",
      ),
    ).toBe("npm run dev -- --port 3000");
    expect(commandLabel("/bin/zsh -c eval 'echo '\\''hi'\\''' < /dev/null")).toBe("echo 'hi'");
  });

  it("shows other commands as they are, with the program's file name", () => {
    expect(commandLabel("/usr/local/bin/node /app/node_modules/.bin/vite --port 3000")).toBe(
      "node /app/node_modules/.bin/vite --port 3000",
    );
  });

  it("falls back to the whole command line and clips long ones", () => {
    expect(commandLabel("-zsh")).toBe("-zsh");
    expect(commandLabel(`/bin/sh -c ${"x".repeat(300)}`)).toHaveLength(200);
  });
});

const ps = [
  "  100     1  10:00 node /usr/local/bin/claude-agent-acp",
  "  101   100  09:59 claude --output-format stream-json",
  "  102   101  09:58 npm exec @scope/mcp-server",
  "  103   102  09:58 sh -c mcp-server",
  "  104   101  05:00 /bin/zsh -c -l source /x/snap.sh && eval 'npm run dev' \\< /dev/null",
  "  105   104  04:59 node vite",
  "  106   105  04:58 /bin/sh -c esbuild --service",
  "  107   100  00:03 /bin/zsh -lc vp test",
  "  108   100  01:00 /usr/local/bin/node /app/vite",
  "  200     1  01:00 /bin/zsh -lc unrelated",
].join("\n");

describe("pickAgentProcesses", () => {
  it("lists the topmost later processes below the agent, looking through the startup ones", () => {
    expect(pickAgentProcesses(parsePsProcesses(ps), 100)).toEqual([
      { pid: 104, command: "npm run dev", elapsedSeconds: 300 },
      { pid: 108, command: "node /app/vite", elapsedSeconds: 60 },
      { pid: 107, command: "vp test", elapsedSeconds: 3 },
    ]);
  });

  it("is empty when the agent is gone", () => {
    expect(pickAgentProcesses(parsePsProcesses(ps), 999)).toEqual([]);
  });
});

describe("createAgentProcesses", () => {
  const run = async () => ps;

  it("is null on Windows and empty without a session", async () => {
    expect(
      await createAgentProcesses({ agentPid: () => 100, platform: "win32", run }).list("t"),
    ).toBeNull();
    expect(
      await createAgentProcesses({ agentPid: () => null, platform: "darwin", run }).list("t"),
    ).toEqual([]);
  });

  it("stops a listed process with its descendants and refuses others", async () => {
    const killed: number[] = [];
    const processes = createAgentProcesses({
      agentPid: () => 100,
      platform: "linux",
      run,
      kill: (pid) => void killed.push(pid),
    });
    expect(await processes.stop("t", 104)).toBe(true);
    expect(killed.toSorted((a, b) => a - b)).toEqual([104, 105, 106]);
    expect(await processes.stop("t", 200)).toBe(false);
    expect(await processes.stop("t", 105)).toBe(false);
  });
});
