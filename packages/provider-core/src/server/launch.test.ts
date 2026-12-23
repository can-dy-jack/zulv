import { describe, expect, it } from "vite-plus/test";
import { launchSpec } from "./launch.ts";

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
