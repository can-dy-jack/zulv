import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  createAgentInstaller,
  platformTarget,
  type InstallSpec,
} from "../src/agents/agentInstall.ts";
import { tempDir } from "./helpers.ts";

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

/** 打一个带可执行文件的 tar.gz,用本机的 http 服务提供,返回装它的 spec。 */
async function setup(options: { sha256?: string; archive?: string } = {}) {
  const src = tempDir("zulv-bin-src-");
  mkdirSync(join(src, "nested"));
  writeFileSync(join(src, "nested", "agent"), "#!/bin/sh\necho hello-agent\n");
  chmodSync(join(src, "nested", "agent"), 0o644);
  const tarball = join(tempDir("zulv-bin-tar-"), "agent.tar.gz");
  execFileSync("tar", ["-czf", tarball, "-C", src, "."]);
  const body = readFileSync(tarball);
  const sha256 = createHash("sha256").update(body).digest("hex");
  const server = createServer((_, response) => response.end(body));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const key = platformTarget() ?? "darwin-aarch64";
  const spec: InstallSpec = {
    package: "agent",
    version: "1.0.0",
    binary: {
      [key]: {
        archive: options.archive ?? `http://127.0.0.1:${port}/agent.tar.gz`,
        sha256: options.sha256 ?? sha256,
        cmd: "./nested/agent",
      },
    },
  };
  const toolsDir = join(tempDir("zulv-tools-"), "tools");
  const installer = createAgentInstaller({
    toolsDir,
    env: { PATH: process.env.PATH ?? "" },
    hasCommand: () => true,
  });
  return { installer, spec, toolsDir };
}

describe.skipIf(process.platform === "win32" || platformTarget() === null)(
  "installing a prebuilt binary",
  () => {
    it("downloads, checks the checksum, unpacks and makes the command executable", async () => {
      const { installer, spec, toolsDir } = await setup();
      expect(installer.managedCommand("agent", spec)).toBeNull();
      await installer.install("agent", spec);
      const command = installer.managedCommand("agent", spec);
      expect(command).toBe(join(toolsDir, "agent", "1.0.0", "nested", "agent"));
      expect(execFileSync(command!, { encoding: "utf8" })).toBe("hello-agent\n");
      expect(readdirSync(join(toolsDir, "agent"))).toEqual(["1.0.0"]);
      expect(existsSync(join(toolsDir, "agent", "1.0.0", ".download"))).toBe(false);
    });

    it("refuses a download that does not match its checksum and leaves nothing behind", async () => {
      const { installer, spec, toolsDir } = await setup({ sha256: "0".repeat(64) });
      await expect(installer.install("agent", spec)).rejects.toThrow(/checksum/);
      expect(installer.managedCommand("agent", spec)).toBeNull();
      expect(readdirSync(join(toolsDir, "agent"))).toEqual([]);
      expect(installer.lastError("agent")).toMatch(/checksum/);
    });

    it("does not trust a folder whose version marker does not match", async () => {
      const { installer, spec } = await setup();
      await installer.install("agent", spec);
      const newer = { ...spec, version: "1.0.1" };
      expect(installer.managedCommand("agent", newer)).toBeNull();
    });

    it("explains why it cannot install here", async () => {
      const { installer, spec } = await setup();
      const other = {
        ...spec,
        binary: { "plan9-mips": spec.binary![Object.keys(spec.binary!)[0]!]! },
      };
      expect(installer.blocked(other)).toMatch(/no build for/);
      const unpackable = {
        ...spec,
        binary: {
          [platformTarget()!]: {
            ...spec.binary![platformTarget()!]!,
            archive: "https://x.test/a.rar",
          },
        },
      };
      expect(installer.blocked(unpackable)).toMatch(/Unsupported archive/);
      expect(installer.blocked(spec)).toBeUndefined();
      await expect(installer.install("agent", other)).rejects.toThrow(/no build for/);
    });

    it("only downloads over https (loopback http is for tests)", async () => {
      const { installer, spec } = await setup({ archive: "http://example.com/agent.tar.gz" });
      await expect(installer.install("agent", spec)).rejects.toThrow(/https/);
    });
  },
);
