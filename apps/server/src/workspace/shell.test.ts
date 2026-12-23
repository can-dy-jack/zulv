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
    expect(interactiveShell("win32", {})).toEqual({
      command: "powershell.exe",
      args: ["-NoLogo"],
    });
    expect(
      interactiveShell("win32", { SHELL: "C:\\Program Files\\PowerShell\\7\\pwsh.exe" }),
    ).toEqual({ command: "C:\\Program Files\\PowerShell\\7\\pwsh.exe", args: [] });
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
