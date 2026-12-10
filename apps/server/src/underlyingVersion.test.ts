import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { readBinaryVersion, readDependencyVersion } from "./underlyingVersion.ts";
const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "zulv-underlying-")));
function writeJson(file: string, value: unknown): void {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
}
/** 照 npm 的布局装一个适配器:`.bin/<bin>` 是指向包里入口的链接。 */
function adapter(prefix: string, name: string, bin: string): string {
  const root = join(prefix, "node_modules", name);
  writeJson(join(root, "package.json"), { name, version: "0.113.0" });
  mkdirSync(join(root, "dist"), { recursive: true });
  writeFileSync(join(root, "dist", "index.js"), "");
  mkdirSync(join(prefix, "node_modules", ".bin"), { recursive: true });
  const link = join(prefix, "node_modules", ".bin", bin);
  symlinkSync(join(root, "dist", "index.js"), link);
  return link;
}
describe("readDependencyVersion", () => {
  it("reads a dependency hoisted next to the adapter, through the .bin link", () => {
    const prefix = temp();
    const link = adapter(prefix, "@agentclientprotocol/claude-agent-acp", "claude-agent-acp");
    writeJson(join(prefix, "node_modules", "@anthropic-ai", "claude-agent-sdk", "package.json"), {
      version: "0.3.331",
      claudeCodeVersion: "2.1.331",
    });
    expect(readDependencyVersion(link, "@anthropic-ai/claude-agent-sdk", "claudeCodeVersion")).toBe(
      "2.1.331",
    );
    // 默认读 version 字段,而不是适配器的 0.113.0
    expect(readDependencyVersion(link, "@anthropic-ai/claude-agent-sdk")).toBe("0.3.331");
  });
  it("reads a dependency nested inside the adapter, which wins over a hoisted one", () => {
    const prefix = temp();
    const link = adapter(prefix, "codex-acp", "codex-acp");
    writeJson(join(prefix, "node_modules", "@openai", "codex", "package.json"), {
      version: "0.1.0",
    });
    writeJson(
      join(prefix, "node_modules", "codex-acp", "node_modules", "@openai", "codex", "package.json"),
      { version: "0.172.0" },
    );
    expect(readDependencyVersion(link, "@openai/codex")).toBe("0.172.0");
  });
  it("is null when the dependency or the command is missing", () => {
    const prefix = temp();
    const link = adapter(prefix, "codex-acp", "codex-acp");
    expect(readDependencyVersion(link, "@openai/codex")).toBeNull();
    expect(readDependencyVersion(join(prefix, "nope"), "@openai/codex")).toBeNull();
    writeJson(join(prefix, "node_modules", "@openai", "codex", "package.json"), { name: "x" });
    expect(readDependencyVersion(link, "@openai/codex")).toBeNull();
  });
});
describe("readBinaryVersion", () => {
  it("returns the first line the program prints for --version", async () => {
    const dir = temp();
    const file = join(dir, "claude");
    writeFileSync(file, '#!/bin/sh\necho "2.1.334 (Claude Code)"\necho more\n');
    chmodSync(file, 0o755);
    expect(await readBinaryVersion(file)).toBe("2.1.334 (Claude Code)");
  });
  it("is null when the program is missing or fails", async () => {
    const dir = temp();
    const file = join(dir, "bad");
    writeFileSync(file, "#!/bin/sh\nexit 3\n");
    chmodSync(file, 0o755);
    expect(await readBinaryVersion(join(dir, "missing"))).toBeNull();
    expect(await readBinaryVersion(file)).toBeNull();
  });
});
