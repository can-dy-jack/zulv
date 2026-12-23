import { describe, expect, it } from "vite-plus/test";
import { archiveTool, binShim, platformTarget } from "./agentInstall.ts";

describe("platformTarget", () => {
  it("映射成 Registry 里的平台名", () => {
    expect(platformTarget("darwin", "arm64")).toBe("darwin-aarch64");
    expect(platformTarget("darwin", "x64")).toBe("darwin-x86_64");
    expect(platformTarget("linux", "x64")).toBe("linux-x86_64");
    expect(platformTarget("win32", "x64")).toBe("windows-x86_64");
    expect(platformTarget("win32", "arm64")).toBe("windows-aarch64");
  });

  it("不认识的平台或架构是 null", () => {
    expect(platformTarget("freebsd", "x64")).toBeNull();
    expect(platformTarget("linux", "ia32")).toBeNull();
  });
});

describe("archiveTool", () => {
  it("zip 在 Windows 上用系统自带的 tar(没有 unzip)", () => {
    expect(archiveTool("https://example.com/tool.zip", "win32")).toEqual(["tar", "-xf"]);
    expect(archiveTool("https://example.com/tool.zip", "darwin")).toEqual(["unzip", "-q", "-o"]);
  });

  it("tar 包各平台一样", () => {
    expect(archiveTool("https://example.com/tool.tar.gz", "win32")).toEqual(["tar", "-xzf"]);
    expect(archiveTool("https://example.com/tool.tgz", "linux")).toEqual(["tar", "-xzf"]);
    expect(archiveTool("https://example.com/tool.tar.bz2", "darwin")).toEqual(["tar", "-xjf"]);
  });

  it("不认识的格式是 undefined", () => {
    expect(archiveTool("https://example.com/tool.exe", "win32")).toBeUndefined();
  });
});

describe("binShim", () => {
  it("Windows 的 .bin 里是 .cmd 垫片", () => {
    expect(binShim("claude-agent-acp", "win32")).toBe("claude-agent-acp.cmd");
    expect(binShim("claude-agent-acp", "darwin")).toBe("claude-agent-acp");
    expect(binShim("claude-agent-acp", "linux")).toBe("claude-agent-acp");
  });
});
