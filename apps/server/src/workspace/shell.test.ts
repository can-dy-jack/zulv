import { describe, expect, it } from "vite-plus/test";
import { commandShell, interactiveShell } from "./shell.ts";

describe("interactiveShell", () => {
  it("macOS / Linux 用 $SHELL,带 -l", () => {
    expect(interactiveShell("darwin", { SHELL: "/bin/zsh" })).toEqual({
      command: "/bin/zsh",
      args: ["-l"],
    });
    expect(interactiveShell("linux", { SHELL: "/usr/bin/fish" })).toEqual({
      command: "/usr/bin/fish",
      args: ["-l"],
    });
  });

  it("没有 $SHELL 时退回 /bin/sh", () => {
    expect(interactiveShell("linux", {})).toEqual({ command: "/bin/sh", args: ["-l"] });
  });

  it("Windows 用 PowerShell($SHELL 设了就按它)", () => {
    const none = () => null;
    expect(interactiveShell("win32", {}, none)).toEqual({
      command: "powershell.exe",
      args: ["-NoLogo"],
    });
    const pwsh7 = "C:\\Program Files\\PowerShell\\7\\pwsh.exe";
    expect(
      interactiveShell("win32", { SHELL: pwsh7 }, (command) => (command === pwsh7 ? pwsh7 : null)),
    ).toEqual({ command: pwsh7, args: [] });
  });

  it("Windows 装了 PowerShell 7 就用 pwsh", () => {
    const pwsh7 = "C:\\Program Files\\PowerShell\\7\\pwsh.exe";
    expect(interactiveShell("win32", {}, (command) => (command === "pwsh" ? pwsh7 : null))).toEqual(
      { command: pwsh7, args: ["-NoLogo"] },
    );
  });

  it("Windows 上找不到的 $SHELL(Git Bash 设的 /usr/bin/bash)当没设", () => {
    const seen: string[] = [];
    expect(
      interactiveShell("win32", { SHELL: "/usr/bin/bash" }, (command) => {
        seen.push(command);
        return null;
      }),
    ).toEqual({ command: "powershell.exe", args: ["-NoLogo"] });
    expect(seen).toEqual(["/usr/bin/bash", "pwsh"]);
  });
});

describe("commandShell", () => {
  it("POSIX 走登录 shell,命令作为参数原样传", () => {
    expect(
      commandShell("pnpm install && cp .env .env.local", "darwin", { SHELL: "/bin/zsh" }),
    ).toEqual({ command: "/bin/zsh", args: ["-lc", "pnpm install && cp .env .env.local"] });
  });

  it("Windows 把整条命令交给 cmd.exe(引号和 && 原样保留)", () => {
    expect(commandShell('npm ci && copy ".env" ".env.local"', "win32")).toEqual({
      command: 'npm ci && copy ".env" ".env.local"',
      args: [],
      shell: true,
    });
  });
});
