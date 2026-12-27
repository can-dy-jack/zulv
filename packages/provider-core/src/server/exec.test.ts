import { spawn } from "node:child_process";
import { describe, expect, it } from "vite-plus/test";
import { execCommand } from "./exec.ts";
import { killChildTree } from "./processGroup.ts";

const run = (args: ReadonlyArray<string>, timeout?: number) =>
  new Promise<{ error: (Error & { killed?: boolean }) | null; stdout: string }>((resolve) =>
    execCommand(process.execPath, args, timeout === undefined ? {} : { timeout }, (error, stdout) =>
      resolve({ error, stdout }),
    ),
  );

describe("execCommand", () => {
  it("runs the command and hands back its output", async () => {
    const { error, stdout } = await run(["-e", "process.stdout.write('v1.2.3')"]);
    expect(error).toBeNull();
    expect(stdout).toBe("v1.2.3");
  });

  it("stops a command that runs past the timeout and marks it as killed", async () => {
    const { error } = await run(["-e", "setInterval(() => {}, 1000)"], 200);
    expect(error?.killed).toBe(true);
  });
});

describe("killChildTree", () => {
  it("stops a child that was not started in its own process group", async () => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore",
      windowsHide: true,
    });
    const exited = new Promise((resolve) => child.once("exit", (_code, signal) => resolve(signal)));
    killChildTree(child);
    expect(await exited).toBe("SIGTERM");
  });

  it("does nothing once the child has exited", async () => {
    const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore", windowsHide: true });
    await new Promise((resolve) => child.once("exit", resolve));
    expect(() => killChildTree(child)).not.toThrow();
  });
});
