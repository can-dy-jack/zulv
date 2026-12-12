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
import { createAcpRegistry } from "../src/agents/acpRegistry.ts";
import {
  createAgentInstaller,
  platformTarget,
  type InstallSpec,
} from "../src/agents/agentInstall.ts";
import { createAgentRegistry } from "../src/agents/agents.ts";
import { openDatabase } from "../src/persistence/db.ts";
import { FAKE_AGENT, tempDir } from "./helpers.ts";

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

    it("reports download progress while installing", async () => {
      const src = tempDir("zulv-bin-src-");
      writeFileSync(join(src, "agent"), `#!/bin/sh\n${"# padding\n".repeat(20000)}echo hi\n`);
      chmodSync(join(src, "agent"), 0o755);
      const tarball = join(tempDir("zulv-bin-tar-"), "agent.tar.gz");
      execFileSync("tar", ["-czf", tarball, "-C", src, "."]);
      const body = readFileSync(tarball);
      const half = Math.max(1, Math.floor(body.length / 2));
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => (release = resolve));
      const server = createServer((_, response) => {
        response.writeHead(200, { "content-length": body.length });
        response.write(body.subarray(0, half));
        void gate.then(() => response.end(body.subarray(half)));
      });
      servers.push(server);
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const { port } = server.address() as AddressInfo;
      const spec: InstallSpec = {
        package: "agent",
        version: "1.0.0",
        binary: {
          [platformTarget()!]: { archive: `http://127.0.0.1:${port}/a.tar.gz`, cmd: "./agent" },
        },
      };
      const installer = createAgentInstaller({
        toolsDir: join(tempDir("zulv-tools-"), "tools"),
        env: { PATH: process.env.PATH ?? "" },
        hasCommand: () => true,
      });
      expect(installer.progress("agent")).toBeUndefined();
      const done = installer.install("agent", spec);
      const deadline = Date.now() + 5000;
      while ((installer.progress("agent")?.received ?? 0) === 0 && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 20));
      expect(installer.progress("agent")).toEqual({
        phase: "downloading",
        received: half,
        total: body.length,
      });
      release();
      await done;
      expect(installer.progress("agent")).toBeUndefined();
      expect(installer.managedCommand("agent", spec)).not.toBeNull();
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

    it("upgrades a binary preset from the ACP Registry, persists args, and prunes the old copy", async () => {
      const key = platformTarget()!;
      const src = tempDir("zulv-agy-src-");
      writeFileSync(
        join(src, "antigravity"),
        `#!/bin/sh\nexec ${process.execPath} ${FAKE_AGENT} "$@"\n`,
      );
      chmodSync(join(src, "antigravity"), 0o755);
      const tarball = join(tempDir("zulv-agy-tar-"), "antigravity.tar.gz");
      execFileSync("tar", ["-czf", tarball, "-C", src, "."]);
      const body = readFileSync(tarball);
      const sha256 = createHash("sha256").update(body).digest("hex");
      const server = createServer((_, response) => response.end(body));
      servers.push(server);
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const { port } = server.address() as AddressInfo;

      const db = openDatabase(":memory:");
      const toolsDir = join(tempDir("zulv-tools-"), "tools");
      // 先在磁盘上放一份当前预设版本的已安装二进制(模拟用户已通过 zulv 安装过)
      const baseRegistry = createAgentRegistry({
        db,
        fakeAgentCommand: [process.execPath],
        toolsDir,
        env: { PATH: process.env.PATH ?? "" },
      });
      const currentVersion = baseRegistry.list().agents.find((agent) => agent.id === "antigravity")!
        .setup!.version!;
      const oldDir = join(toolsDir, "antigravity", currentVersion);
      mkdirSync(oldDir, { recursive: true });
      writeFileSync(
        join(oldDir, "antigravity"),
        `#!/bin/sh\nexec ${process.execPath} ${FAKE_AGENT} "$@"\n`,
      );
      chmodSync(join(oldDir, "antigravity"), 0o755);
      // 写入和预设一致的 sha256 记号(从 registry 上取不到的话直接走升级前的预设测试)
      const presetSha = (
        baseRegistry.get("antigravity")!.agent.install!.binary![key] as { sha256: string }
      ).sha256;
      writeFileSync(
        join(oldDir, ".zulv-binary.json"),
        JSON.stringify({ version: currentVersion, sha256: presetSha }),
      );

      const acpRegistry = createAcpRegistry({
        fetch: () =>
          Promise.resolve(
            new Response(
              JSON.stringify({
                version: "1",
                agents: [
                  {
                    id: "antigravity-acp",
                    name: "Google Antigravity",
                    version: "9.0.0",
                    distribution: {
                      binary: {
                        [key]: {
                          archive: `http://127.0.0.1:${port}/antigravity.tar.gz`,
                          sha256,
                          cmd: "./antigravity",
                          args: ["acp", "--custom-flag"],
                        },
                      },
                    },
                  },
                ],
              }),
            ),
          ),
      });
      const makeRegistry = () =>
        createAgentRegistry({
          db,
          fakeAgentCommand: [process.execPath],
          toolsDir,
          env: { PATH: process.env.PATH ?? "" },
          acpRegistry,
        });

      const agents = makeRegistry();
      agents.setEnabled("antigravity", true);
      expect(agents.list().agents.find((agent) => agent.id === "antigravity")?.setup).toMatchObject(
        { managed: true, canUpgrade: true, version: currentVersion },
      );

      const result = await agents.upgrade("antigravity");
      expect(result).toMatchObject({ upgraded: true, version: "9.0.0" });
      expect(result.info.setup).toMatchObject({
        managed: true,
        canUpgrade: true,
        version: "9.0.0",
      });
      expect(readdirSync(join(toolsDir, "antigravity"))).toEqual(["9.0.0"]);
      // 启动参数跟着新版本的 binary.args 走,重启后保持生效
      const restarted = makeRegistry();
      expect(restarted.launchSpec("antigravity")?.args).toEqual(["acp", "--custom-flag"]);
    });

    it("lists, installs, runs and upgrades a prebuilt Registry provider", async () => {
      const key = platformTarget()!;
      const serve = async (name: string) => {
        const src = tempDir("zulv-reg-src-");
        writeFileSync(
          join(src, "goose"),
          `#!/bin/sh\nexec ${process.execPath} ${FAKE_AGENT} "$@" # ${name}\n`,
        );
        chmodSync(join(src, "goose"), 0o755);
        const tarball = join(tempDir("zulv-reg-tar-"), `${name}.tar.gz`);
        execFileSync("tar", ["-czf", tarball, "-C", src, "."]);
        const body = readFileSync(tarball);
        const server = createServer((_, response) => response.end(body));
        servers.push(server);
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const { port } = server.address() as AddressInfo;
        return {
          archive: `http://127.0.0.1:${port}/${name}.tar.gz`,
          sha256: createHash("sha256").update(body).digest("hex"),
          cmd: "./goose",
          args: ["acp"],
        };
      };
      const entry = (version: string, target: unknown) => ({
        id: "goose",
        name: "goose",
        version,
        description: "d",
        distribution: { binary: { [key]: target } },
      });
      const other = {
        id: "elsewhere",
        name: "Elsewhere",
        version: "1.0.0",
        description: "d",
        distribution: {
          binary: {
            "plan9-mips": { archive: "https://x.io/a.zip", sha256: "c".repeat(64), cmd: "./a" },
          },
        },
      };
      const nochecksum = entry("1.0.0", { archive: "https://x.io/a.zip", cmd: "./a" });
      let agentsBody: unknown[] = [
        entry("1.0.0", await serve("v1")),
        other,
        { ...nochecksum, id: "cursor" },
      ];

      const db = openDatabase(":memory:");
      const toolsDir = join(tempDir("zulv-tools-"), "tools");
      const make = () =>
        createAgentRegistry({
          db,
          fakeAgentCommand: [process.execPath],
          toolsDir,
          env: { PATH: process.env.PATH ?? "" },
          acpRegistry: createAcpRegistry({
            fetch: () =>
              Promise.resolve(new Response(JSON.stringify({ version: "1", agents: agentsBody }))),
          }),
        });
      const agents = make();

      // 没有校验和的能装(界面会注明);没有这个平台的包的排在后面并标成暂不支持
      const found = await agents.searchRegistry("");
      expect(found.agents.map((agent) => [agent.id, agent.supported, agent.noChecksum])).toEqual([
        ["cursor", undefined, true],
        ["goose", undefined, undefined],
        ["elsewhere", false, undefined],
      ]);
      expect(found.agents.find((agent) => agent.id === "goose")).toMatchObject({
        distribution: "binary",
        downloadHost: "127.0.0.1",
        package: "goose@1.0.0",
      });
      expect(found.unavailable).toBeUndefined();
      await expect(agents.prepareRegistryAgent("elsewhere")).rejects.toThrow(/no build/);

      expect(await agents.prepareRegistryAgent("goose")).toEqual({
        registryId: "goose",
        version: "1.0.0",
        package: "goose",
        source: "download",
      });
      const added = agents.add({ source: "registry", base: "goose", agentId: "goose" });
      expect(added).toMatchObject({
        installed: true,
        origin: "managed",
        setup: { managed: true, version: "1.0.0" },
      });
      expect(added.command[0]).toBe(join(toolsDir, "registry-goose", "1.0.0", "goose"));
      expect(added.command.slice(1)).toEqual(["acp"]);
      expect(agents.launchSpec("goose")?.args).toEqual(["acp"]);

      // 重启后只靠库里的快照还能启动
      expect(make().launchSpec("goose")?.args).toEqual(["acp"]);

      agentsBody = [entry("2.0.0", { ...(await serve("v2")), args: ["acp", "--v2"] })];
      const result = await agents.upgrade("goose");
      expect(result).toMatchObject({ upgraded: true, version: "2.0.0" });
      expect(readdirSync(join(toolsDir, "registry-goose"))).toEqual(["2.0.0"]);
      expect(make().launchSpec("goose")?.args).toEqual(["acp", "--v2"]);
    });

    it("uses a program that is already on the PATH instead of downloading", async () => {
      const key = platformTarget()!;
      const bin = tempDir("zulv-local-bin-");
      writeFileSync(join(bin, "goose"), `#!/bin/sh\nexec ${process.execPath} ${FAKE_AGENT} "$@"\n`);
      chmodSync(join(bin, "goose"), 0o755);
      const goose = {
        id: "goose",
        name: "goose",
        version: "1.0.0",
        description: "d",
        distribution: {
          binary: {
            [key]: { archive: "https://example.com/goose.tar.gz", cmd: "./goose", args: ["acp"] },
          },
        },
      };
      const db = openDatabase(":memory:");
      const toolsDir = join(tempDir("zulv-tools-"), "tools");
      const make = (path: string) =>
        createAgentRegistry({
          db,
          fakeAgentCommand: [process.execPath],
          toolsDir,
          env: { PATH: path },
          acpRegistry: createAcpRegistry({
            fetch: () =>
              Promise.resolve(new Response(JSON.stringify({ version: "1", agents: [goose] }))),
          }),
        });

      // 本机没有:不提示,也不能选 local
      const without = make("/nonexistent");
      expect((await without.searchRegistry("")).agents[0]?.local).toBeUndefined();
      await expect(without.prepareRegistryAgent("goose", "local")).rejects.toThrow(/not installed/);

      const agents = make(`${bin}:${process.env.PATH ?? ""}`);
      const found = (await agents.searchRegistry("")).agents[0];
      expect(found?.local).toEqual({ command: "goose", path: join(bin, "goose") });
      expect(agents.registryInstallProgress("goose")).toBeNull();

      expect(await agents.prepareRegistryAgent("goose", "local")).toEqual({
        registryId: "goose",
        version: "1.0.0",
        package: "goose",
        source: "local",
      });
      const added = agents.add({ source: "registry", base: "goose", agentId: "goose" });
      expect(added).toMatchObject({ installed: true });
      expect(added.command).toEqual(["goose", "acp"]);
      expect(added.setup?.managed).toBe(false);
      expect(added.origin).toBe("local");
      expect(existsSync(join(toolsDir, "registry-goose"))).toBe(false);
      expect(agents.launchSpec("goose")?.args).toEqual(["acp"]);

      // 重启后仍用本机的;本机的没了就是没装(不会悄悄去下载)
      expect(
        make(`${bin}:${process.env.PATH ?? ""}`)
          .list()
          .agents.find((a) => a.id === "goose")?.installed,
      ).toBe(true);
      expect(
        make("/nonexistent")
          .list()
          .agents.find((a) => a.id === "goose")?.installed,
      ).toBe(false);
    });

    it("refuses a local program that does not speak ACP", async () => {
      const key = platformTarget()!;
      const bin = tempDir("zulv-local-bin-");
      writeFileSync(join(bin, "goose"), "#!/bin/sh\nexit 1\n");
      chmodSync(join(bin, "goose"), 0o755);
      const agents = createAgentRegistry({
        db: openDatabase(":memory:"),
        fakeAgentCommand: [process.execPath],
        env: { PATH: bin },
        acpRegistry: createAcpRegistry({
          fetch: () =>
            Promise.resolve(
              new Response(
                JSON.stringify({
                  version: "1",
                  agents: [
                    {
                      id: "goose",
                      name: "goose",
                      version: "1.0.0",
                      description: "d",
                      distribution: {
                        binary: {
                          [key]: { archive: "https://example.com/g.tar.gz", cmd: "./goose" },
                        },
                      },
                    },
                  ],
                }),
              ),
            ),
        }),
      });
      await expect(agents.prepareRegistryAgent("goose", "local")).rejects.toThrow(
        /could not start/,
      );
      expect(() => agents.add({ source: "registry", base: "goose" })).toThrow(/Prepare/);
    });

    it("installs a Registry entry that gives no checksum and records the one it downloaded", async () => {
      const key = platformTarget()!;
      const src = tempDir("zulv-reg-src-");
      writeFileSync(join(src, "junie"), `#!/bin/sh\nexec ${process.execPath} ${FAKE_AGENT} "$@"\n`);
      chmodSync(join(src, "junie"), 0o755);
      const tarball = join(tempDir("zulv-reg-tar-"), "junie.tar.gz");
      execFileSync("tar", ["-czf", tarball, "-C", src, "."]);
      const body = readFileSync(tarball);
      const server = createServer((_, response) => response.end(body));
      servers.push(server);
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const { port } = server.address() as AddressInfo;
      const junie = {
        id: "junie",
        name: "Junie",
        version: "4289.3.0",
        description: "d",
        distribution: {
          binary: {
            [key]: {
              archive: `http://127.0.0.1:${port}/junie.tar.gz`,
              cmd: "./junie",
              args: ["--acp=true"],
            },
          },
        },
      };
      const toolsDir = join(tempDir("zulv-tools-"), "tools");
      const agents = createAgentRegistry({
        db: openDatabase(":memory:"),
        fakeAgentCommand: [process.execPath],
        toolsDir,
        env: { PATH: process.env.PATH ?? "" },
        acpRegistry: createAcpRegistry({
          fetch: () =>
            Promise.resolve(new Response(JSON.stringify({ version: "1", agents: [junie] }))),
        }),
      });

      const found = await agents.searchRegistry("");
      expect(found.agents[0]).toMatchObject({ id: "junie", noChecksum: true });
      expect(found.agents[0]?.supported).toBeUndefined();
      await agents.prepareRegistryAgent("junie");
      const added = agents.add({ source: "registry", base: "junie", agentId: "junie" });
      expect(added).toMatchObject({ installed: true, setup: { managed: true } });
      expect(added.command.slice(1)).toEqual(["--acp=true"]);
      const marker = JSON.parse(
        readFileSync(join(toolsDir, "registry-junie", "4289.3.0", ".zulv-binary.json"), "utf8"),
      ) as { sha256: string };
      expect(marker.sha256).toBe(createHash("sha256").update(body).digest("hex"));
    });
  },
);
