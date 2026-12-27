import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { externalUrl, isSameOrigin } from "./navigation.ts";
import { DEFAULT_DESKTOP_PORT, desktopPort, portInUseHint } from "./port.ts";
import { extractPath, loadLoginPath } from "./loginShell.ts";
import { parseReadyLine, startServer, type ServerHandle } from "./serverProcess.ts";

const handles: ServerHandle[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(handles.splice(0).map((h) => h.stop()));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const node = (script: string) => ({
  command: process.execPath,
  args: ["-e", script],
  env: process.env,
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
  while (isAlive(pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
  return !isAlive(pid);
}

describe("parseReadyLine", () => {
  it("reads the page address and its origin from the server's open: line", () => {
    expect(parseReadyLine("open: http://127.0.0.1:5000/#token=abc")).toEqual({
      url: "http://127.0.0.1:5000/#token=abc",
      origin: "http://127.0.0.1:5000",
    });
    expect(parseReadyLine("open: https://zulv.example.com/#token=x")?.origin).toBe(
      "https://zulv.example.com",
    );
  });

  it("ignores every other line", () => {
    for (const line of [
      "provider: acp",
      "zulv server: ws://127.0.0.1:1/ws",
      "open: file:///etc/passwd",
      "reopen: http://x",
      "",
    ])
      expect(parseReadyLine(line)).toBeNull();
  });
});

describe("startServer", () => {
  it("resolves once the server reports its address, and keeps running until stopped", async () => {
    const handle = await startServer(
      node(
        `console.log("provider: x"); console.log("open: http://127.0.0.1:1234/#token=t"); setInterval(()=>{},1000)`,
      ),
    );
    handles.push(handle);
    expect(handle.url).toBe("http://127.0.0.1:1234/#token=t");

    await handle.stop();

    expect(await handle.exited).toMatchObject({ signal: "SIGTERM" });
  });

  it("fails with the server's last output when it exits before it is ready", async () => {
    await expect(
      startServer(node(`console.error("Port 1 is already in use"); process.exit(1)`)),
    ).rejects.toThrow(/exited before it was ready[\s\S]*Port 1 is already in use/);
  });

  it("fails and kills the process when it never becomes ready", async () => {
    let pid = 0;
    await expect(
      startServer({
        ...node(`console.log(process.pid); setInterval(()=>{},1000)`),
        readyTimeoutMs: 300,
        onLog: (line) => (pid = Number(line)),
      }),
    ).rejects.toThrow(/not ready/);
    expect(await untilDead(pid)).toBe(true);
  });

  it("escalates to SIGKILL when the server ignores SIGTERM", async () => {
    const handle = await startServer({
      ...node(
        `process.on("SIGTERM", () => {}); console.log("open: http://127.0.0.1:1/#token=t"); setInterval(()=>{},1000)`,
      ),
      killAfterMs: 300,
    });
    handles.push(handle);

    await handle.stop();

    expect(await handle.exited).toMatchObject({ signal: "SIGKILL" });
  });

  it("kill() immediately SIGKILLs the server (used by the main process exit hook)", async () => {
    const handle = await startServer(
      node(`console.log("open: http://127.0.0.1:1/#token=t"); setInterval(()=>{},1000)`),
    );
    handles.push(handle);

    handle.kill();

    expect(await handle.exited).toMatchObject({ signal: "SIGKILL" });
  });

  it("reports an unexpected exit through `exited`", async () => {
    const handle = await startServer(
      node(
        `console.log("open: http://127.0.0.1:1/#token=t"); setTimeout(()=>process.exit(3), 100)`,
      ),
    );
    expect(await handle.exited).toMatchObject({ code: 3 });
  });

  it("on Windows, stops the server by closing the IPC channel (there is no SIGTERM to catch)", async () => {
    const handle = await startServer({
      ...node(
        `process.on("disconnect", () => { console.log("cleaning up"); process.exit(0); }); console.log("open: http://127.0.0.1:1/#token=t"); setInterval(()=>{},1000)`,
      ),
      platform: "win32",
    });
    handles.push(handle);

    await handle.stop();

    expect(await handle.exited).toEqual({ code: 0, signal: null });
  });

  it("on Windows, still kills a server that ignores the closed channel", async () => {
    const handle = await startServer({
      ...node(
        `process.on("disconnect", () => {}); console.log("open: http://127.0.0.1:1/#token=t"); setInterval(()=>{},1000)`,
      ),
      platform: "win32",
      killAfterMs: 300,
    });
    handles.push(handle);

    await handle.stop();

    // 这里不是真的 Windows:没有 taskkill,退回到直接强杀
    expect(await handle.exited).toMatchObject({ signal: "SIGKILL" });
  });
});

describe("the real server under the shell's settings", () => {
  const serverEntry = join(import.meta.dirname, "../../server/src/bin.ts");
  const start = (extra: Record<string, string> = {}, platform?: NodeJS.Platform) => {
    const home = mkdtempSync(join(tmpdir(), "zulv-desktop-"));
    dirs.push(home);
    return startServer({
      command: process.execPath,
      args: ["--disable-warning=ExperimentalWarning", serverEntry],
      env: {
        ...process.env,
        ZULV_HOME: home,
        ZULV_PORT: "0",
        ZULV_EXIT_WITH_PARENT: "1",
        ...extra,
      },
      ...(platform === undefined ? {} : { platform }),
    });
  };

  it("picks a free port for ZULV_PORT=0 and serves it on loopback", async () => {
    const handle = await start();
    handles.push(handle);
    const port = Number(new URL(handle.url).port);
    expect(port).toBeGreaterThan(0);
    expect(port).not.toBe(27182);
    expect(new URL(handle.url).hostname).toBe("127.0.0.1");
    expect(new URL(handle.url).hash).toMatch(/^#token=[0-9a-f]{64}$/);
  });

  it("serves on a fixed port so the page origin (and its localStorage) is stable", async () => {
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const free = (probe.address() as { port: number }).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    const first = await start({ ZULV_PORT: String(free) });
    handles.push(first);
    expect(new URL(first.url).port).toBe(String(free));
    await first.stop();
    const second = await start({ ZULV_PORT: String(free) });
    handles.push(second);
    expect(new URL(second.url).origin).toBe(new URL(first.url).origin);
  });

  it("fails with a clear message when the fixed port is taken", async () => {
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
    const taken = (blocker.address() as { port: number }).port;
    try {
      const error = await start({ ZULV_PORT: String(taken) }).then(
        () => null,
        (reason: unknown) => reason as Error,
      );
      expect(portInUseHint(error?.message ?? "", taken)).not.toBeNull();
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });

  it("shuts down cleanly when the shell closes the IPC channel (how it is stopped on Windows)", async () => {
    const handle = await start({}, "win32");
    handles.push(handle);

    await handle.stop();

    expect(await handle.exited).toEqual({ code: 0, signal: null });
  });

  it("starts two instances side by side on different ports", async () => {
    const [a, b] = await Promise.all([start(), start()]);
    handles.push(a, b);
    expect(new URL(a.url).port).not.toBe(new URL(b.url).port);
  });

  it("exits by itself when the shell is killed, instead of lingering as an orphan", async () => {
    const home = mkdtempSync(join(tmpdir(), "zulv-desktop-"));
    dirs.push(home);
    // 一个"壳"进程:拉起服务端,把服务端的 pid 打印出来,然后等着被杀
    const shellScript = `
      import { spawn } from "node:child_process";
      const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", ${JSON.stringify(serverEntry)}], {
        env: { ...process.env, ZULV_HOME: ${JSON.stringify(home)}, ZULV_PORT: "0", ZULV_EXIT_WITH_PARENT: "1" },
        stdio: ["ignore", "pipe", "inherit"],
      });
      child.stdout.on("data", (d) => { if (String(d).includes("open: ")) console.log("server-pid=" + child.pid); });
      setInterval(() => {}, 1000);
    `;
    const shell = spawn(process.execPath, ["--input-type=module", "-e", shellScript], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    const serverPid = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("server did not start")), 15_000);
      shell.stdout.on("data", (d) => {
        const m = /server-pid=(\d+)/.exec(String(d));
        if (m?.[1] !== undefined) {
          clearTimeout(timer);
          resolve(Number(m[1]));
        }
      });
    });
    expect(isAlive(serverPid)).toBe(true);

    shell.kill("SIGKILL");

    expect(await untilDead(serverPid, 12_000)).toBe(true);
  }, 40_000);
});

describe("navigation policy", () => {
  it("only stays on the server's origin", () => {
    expect(isSameOrigin("http://127.0.0.1:5000/", "http://127.0.0.1:5000")).toBe(true);
    expect(isSameOrigin("http://127.0.0.1:5000/#token=x", "http://127.0.0.1:5000")).toBe(true);
    expect(isSameOrigin("http://127.0.0.1:5001/", "http://127.0.0.1:5000")).toBe(false);
    expect(isSameOrigin("https://evil.example/", "http://127.0.0.1:5000")).toBe(false);
    expect(isSameOrigin("not a url", "http://127.0.0.1:5000")).toBe(false);
  });

  it("hands only http(s) links to the system browser", () => {
    expect(externalUrl("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    for (const bad of [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "data:text/html,x",
      "ssh://host",
      "nope",
    ])
      expect(externalUrl(bad)).toBeNull();
  });
});

describe("loadLoginPath", () => {
  it.skipIf(process.platform === "win32")(
    "asks a real login shell for PATH (the marker must not glue onto the variable name)",
    async () => {
      const path = await loadLoginPath("/bin/sh");
      expect(path).not.toBeNull();
      expect(path).toContain("/usr/bin");
    },
  );
});

describe("extractPath", () => {
  it("finds the PATH between the markers even when rc files print noise", () => {
    expect(extractPath("Welcome!\n__ZULV_PATH__/usr/bin:/opt/x/bin__ZULV_PATH__\nbye")).toBe(
      "/usr/bin:/opt/x/bin",
    );
  });

  it("returns null when the markers are missing or the value is empty", () => {
    expect(extractPath("")).toBeNull();
    expect(extractPath("__ZULV_PATH__")).toBeNull();
    expect(extractPath("__ZULV_PATH____ZULV_PATH__")).toBeNull();
  });
});

describe("desktopPort", () => {
  it("defaults to a fixed port that differs from the CLI default", () => {
    expect(desktopPort({})).toBe(DEFAULT_DESKTOP_PORT);
    expect(DEFAULT_DESKTOP_PORT).not.toBe(27182);
  });

  it("uses a different default port for the dev channel", () => {
    expect(desktopPort({}, "dev")).not.toBe(desktopPort({}, "prod"));
    expect(desktopPort({ ZULV_DESKTOP_PORT: "4000" }, "dev")).toBe(4000);
  });

  it("can be overridden, and rejects invalid values", () => {
    expect(desktopPort({ ZULV_DESKTOP_PORT: "4000" })).toBe(4000);
    for (const bad of ["abc", "0", "70000", "1.5"])
      expect(() => desktopPort({ ZULV_DESKTOP_PORT: bad })).toThrow();
  });
});
