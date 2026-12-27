import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { launchSpec, resolveOnPath } from "./launch.ts";

/** 造一个只有这些命令的 PATH 目录。 */
function fakePath(names: ReadonlyArray<string>): string {
  const dir = mkdtempSync(join(tmpdir(), "zulv-launch-"));
  for (const name of names) {
    const path = join(dir, name);
    writeFileSync(path, "#!/bin/sh\nexit 0\n");
    chmodSync(path, 0o755);
  }
  return dir;
}

describe("launchSpec", () => {
  it("macOS / Linux 原样返回", () => {
    expect(
      launchSpec("/usr/local/bin/claude-agent-acp", ["--stdio"], { platform: "darwin" }),
    ).toEqual({ command: "/usr/local/bin/claude-agent-acp", args: ["--stdio"] });
  });

  it("Windows 的 exe 原样返回", () => {
    expect(launchSpec("C:\\tools\\pi\\pi.exe", ["--mode", "rpc"], { platform: "win32" })).toEqual({
      command: "C:\\tools\\pi\\pi.exe",
      args: ["--mode", "rpc"],
    });
  });

  it("Windows 的 .cmd 换成一行交给 shell,命令路径里的特殊字符转义", () => {
    const spec = launchSpec(
      "C:\\Users\\me\\AppData\\Roaming\\npm\\claude-agent-acp.cmd",
      ["--stdio"],
      {
        platform: "win32",
      },
    );
    expect(spec.shell).toBe(true);
    expect(spec.args).toEqual([]);
    expect(spec.command).toBe(
      String.raw`C:\Users\me\AppData\Roaming\npm\claude-agent-acp.cmd ^"--stdio^"`,
    );
  });

  it("参数里的空格、引号、结尾反斜杠按 cmd 和 CommandLineToArgvW 的规则转义", () => {
    expect(
      launchSpec("C:\\npm\\pi.cmd", ["--cwd", "C:\\a b\\c", 'say "hi"'], { platform: "win32" })
        .command,
    ).toBe(String.raw`C:\npm\pi.cmd ^"--cwd^" ^"C:\a^ b\c^" ^"say^ \^"hi\^"^"`);
    expect(launchSpec("C:\\a b\\x.cmd", ["C:\\dir\\"], { platform: "win32" }).command).toBe(
      String.raw`C:\a^ b\x.cmd ^"C:\dir\\^"`,
    );
  });
});

describe("resolveOnPath:Windows 上同名无扩展名文件的遮盖", () => {
  it("Node 安装目录里 npm(sh 脚本)和 npm.cmd 并存时,选 npm.cmd", () => {
    // 真实布局:C:\Program Files\nodejs\ 下同时有 npm、npm.cmd、npm.ps1
    const dir = fakePath(["npm", "npm.cmd", "npm.ps1"]);
    const env = { PATH: dir, PATHEXT: ".COM;.EXE;.BAT;.CMD" };
    expect(resolveOnPath("npm", env, "win32")).toBe(join(dir, "npm.cmd"));
    const spec = launchSpec("npm", ["install"], { platform: "win32", env });
    expect(spec.shell).toBe(true);
    expect(spec.command.startsWith(join(dir, "npm.cmd"))).toBe(true);
  });

  it("npm 全局目录里 claude-agent-acp(脚本)和 claude-agent-acp.cmd 并存时,选 .cmd", () => {
    const dir = fakePath(["claude-agent-acp", "claude-agent-acp.cmd"]);
    const env = { PATH: dir, PATHEXT: ".CMD" };
    expect(resolveOnPath("claude-agent-acp", env, "win32")).toBe(join(dir, "claude-agent-acp.cmd"));
  });

  it("给了扩展名就按给的找,不再拼别的", () => {
    const dir = fakePath(["tool", "tool.cmd"]);
    const env = { PATH: dir, PATHEXT: ".CMD" };
    expect(resolveOnPath("tool.cmd", env, "win32")).toBe(join(dir, "tool.cmd"));
    expect(resolveOnPath("tool.exe", env, "win32")).toBeNull();
  });
});

describe("resolveOnPath", () => {
  it("Windows 上按 PATHEXT 补扩展名(npm 实际是 npm.cmd)", () => {
    const dir = fakePath(["npm.cmd"]);
    const env = { PATH: dir, PATHEXT: ".COM;.EXE;.BAT;.CMD" };
    expect(resolveOnPath("npm", env, "win32")).toBe(join(dir, "npm.cmd"));
  });

  it("POSIX 上不补扩展名", () => {
    const dir = fakePath(["npm.cmd"]);
    expect(resolveOnPath("npm", { PATH: dir }, "darwin")).toBeNull();
    expect(resolveOnPath("npm.cmd", { PATH: dir }, "darwin")).toBe(join(dir, "npm.cmd"));
  });

  it("找不到是 null", () => {
    expect(resolveOnPath("nothing-here", { PATH: fakePath([]) }, "linux")).toBeNull();
  });

  it("Windows 上 PATH 里加了引号的目录照样找(cmd.exe 会去掉引号)", () => {
    const dir = fakePath(["code.cmd"]);
    expect(resolveOnPath("code", { PATH: `"${dir}"`, PATHEXT: ".CMD" }, "win32")).toBe(
      join(dir, "code.cmd"),
    );
  });
});

describe("launchSpec 的裸命令名", () => {
  it("Windows 上先解析成绝对路径,再交给 cmd.exe", () => {
    const dir = fakePath(["npm.cmd"]);
    const spec = launchSpec("npm", ["install"], {
      platform: "win32",
      env: { PATH: dir, PATHEXT: ".CMD" },
    });
    expect(spec.shell).toBe(true);
    expect(spec.command).toContain("npm.cmd");
    expect(spec.command.endsWith('^"install^"')).toBe(true);
  });

  it("解析不出来就原样交给 spawn(和以前一样报 ENOENT,不吞掉)", () => {
    expect(
      launchSpec("nothing-here", ["x"], { platform: "win32", env: { PATH: fakePath([]) } }),
    ).toEqual({ command: "nothing-here", args: ["x"] });
  });

  it("POSIX 上不做任何解析", () => {
    const dir = fakePath(["npm.cmd"]);
    expect(launchSpec("npm", ["install"], { platform: "darwin", env: { PATH: dir } })).toEqual({
      command: "npm",
      args: ["install"],
    });
  });
});
