import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { schemaUrl } from "@zulv/plugins";
import { openDatabase, type Db } from "../persistence/db.ts";
import { copyPluginTree, hashTree, PluginSourceError } from "./files.ts";
import { createPlugins, type Plugins } from "./index.ts";
import { loadPlugin } from "./loader.ts";

let work: string;
let db: Db;
let plugins: Plugins;

beforeEach(() => {
  work = realpathSync(mkdtempSync(join(tmpdir(), "zulv-plugins-test-")));
  db = openDatabase(":memory:");
  plugins = createPlugins({ db, root: join(work, "home"), electron: false });
});

afterEach(() => {
  plugins.close();
  db.close();
  // 副本里的文件是只读的,目录可写就能删
  rmSync(work, { recursive: true, force: true });
});

const write = (path: string, content: string) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
};

/** 一个带技能、stdio / HTTP 服务和 hooks 的插件。 */
function makePlugin(dir: string, overrides: { name?: string; server?: string } = {}) {
  write(
    join(dir, "plugin.json"),
    JSON.stringify({
      $schema: schemaUrl("1.1.0", "plugin"),
      name: overrides.name ?? "demo-tools",
      displayName: "Demo Tools",
      version: "1.0.0",
    }),
  );
  write(
    join(dir, "skills/review/SKILL.md"),
    "---\nname: review\ndescription: Review a change.\n---\n# Review\n",
  );
  write(join(dir, "skills/broken/SKILL.md"), "no frontmatter");
  write(
    join(dir, "server.mjs"),
    overrides.server ??
      `process.stdout.write(JSON.stringify({ cwd: process.cwd(), root: process.env.PLUGIN_ROOT, data: process.env.PLUGIN_DATA, mode: process.env.MODE, token: process.env.TOKEN, args: process.argv.slice(2) }));\n`,
  );
  write(
    join(dir, "mcp.json"),
    JSON.stringify({
      $schema: schemaUrl("1.1.0", "mcp"),
      mcpServers: {
        local: {
          type: "stdio",
          command: "node",
          args: ["${PLUGIN_ROOT}/server.mjs", "${PLUGIN_DATA}/x"],
          env: { MODE: "plugin", TOKEN: "from-plugin" },
          cwd: "${PLUGIN_DATA}/work",
        },
        remote: {
          type: "streamable-http",
          url: "https://mcp.example.com/mcp",
          headers: { "X-Tenant": "t" },
        },
        missing: { type: "stdio", command: "./bin/nope" },
      },
    }),
  );
  write(
    join(dir, "hooks.json"),
    JSON.stringify({
      $schema: schemaUrl("1.1.0", "hooks"),
      hooks: { PreToolUse: [{ command: "./server.mjs" }] },
    }),
  );
}

describe("copyPluginTree", () => {
  it("copies files, resolves inside links, drops .git and rejects links that leave the plugin", () => {
    const src = join(work, "src");
    write(join(src, "a.txt"), "a");
    write(join(src, ".git/HEAD"), "ref");
    symlinkSync("a.txt", join(src, "b.txt"));
    const dest = join(work, "dest");
    copyPluginTree(src, dest);
    expect(readFileSync(join(dest, "b.txt"), "utf8")).toBe("a");
    expect(() => readFileSync(join(dest, ".git/HEAD"))).toThrow();

    write(join(work, "secret"), "s");
    symlinkSync(join(work, "secret"), join(src, "leak"));
    expect(() => copyPluginTree(src, join(work, "dest2"))).toThrow(PluginSourceError);
  });

  it("hashes content, not times", () => {
    const src = join(work, "src");
    write(join(src, "a.txt"), "a");
    const first = hashTree(src);
    write(join(src, "a.txt"), "a");
    expect(hashTree(src)).toBe(first);
    write(join(src, "a.txt"), "b");
    expect(hashTree(src)).not.toBe(first);
  });
});

describe("loadPlugin", () => {
  it("reads components and reports what it skips", () => {
    const dir = join(work, "p");
    makePlugin(dir);
    const result = loadPlugin(dir);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plugin.skills).toEqual([{ name: "review", description: "Review a change." }]);
    expect(result.plugin.servers.map((server) => server.name)).toEqual(["local", "remote"]);
    expect(result.plugin.hooks).toEqual([
      { event: "PreToolUse", command: "./server.mjs", args: [] },
    ]);
    expect(result.plugin.issues.some((issue) => issue.startsWith("Skill broken"))).toBe(true);
    expect(result.plugin.issues.some((issue) => issue.startsWith("MCP server missing"))).toBe(true);
  });

  it("rejects a plugin without a valid manifest", () => {
    const dir = join(work, "p");
    write(join(dir, "plugin.json"), JSON.stringify({ name: "x" }));
    expect(loadPlugin(dir).ok).toBe(false);
    expect(loadPlugin(join(work, "nothing")).ok).toBe(false);
  });
});

describe("plugins service", () => {
  it("previews, installs and delivers stdio servers through the launcher", async () => {
    const src = join(work, "src");
    makePlugin(src);
    const preview = await plugins.preview({ kind: "directory", path: src });
    expect(preview.contents.name).toBe("demo-tools");
    expect(preview.contents.effects).toEqual([
      {
        kind: "command",
        source: "mcp:local",
        command: "node",
        args: ["${PLUGIN_ROOT}/server.mjs", "${PLUGIN_DATA}/x"],
      },
      { kind: "url", source: "mcp:remote", url: "https://mcp.example.com/mcp" },
      { kind: "command", source: "hook:PreToolUse", command: "./server.mjs", args: [] },
    ]);
    expect(preview.replaces).toBeNull();
    const installed = plugins.install(preview.previewId);
    expect(installed.servers.map((server) => server.deliveredName)).toEqual([
      "demo_tools_local",
      "demo_tools_remote",
    ]);
    expect(() => plugins.install(preview.previewId)).toThrow();

    plugins.setServerConfig("demo-tools", "local", [{ name: "TOKEN", value: "secret" }], []);
    plugins.setServerConfig("demo-tools", "remote", [], [{ name: "x-tenant", value: "mine" }]);
    const servers = plugins.serversFor("project");
    expect(servers.map((server) => server.name)).toEqual(["demo_tools_local", "demo_tools_remote"]);
    const remote = servers[1]!;
    expect(remote).toEqual({
      type: "http",
      name: "demo_tools_remote",
      url: "https://mcp.example.com/mcp",
      headers: [{ name: "x-tenant", value: "mine" }],
    });

    // 真跑一次启动脚本:工作目录、PLUGIN_ROOT / PLUGIN_DATA、插件的环境变量、用户补的优先
    const local = servers[0]!;
    if (local.type !== "stdio") throw new Error("expected stdio");
    expect(local.env).toEqual([{ name: "TOKEN", value: "secret" }]);
    const run = spawnSync(local.command, local.args, {
      env: { ...process.env, ...Object.fromEntries(local.env.map((e) => [e.name, e.value])) },
      encoding: "utf8",
    });
    expect(run.status).toBe(0);
    const seen = JSON.parse(run.stdout) as Record<string, unknown>;
    const data = join(work, "home/data/demo-tools");
    expect(seen.cwd).toBe(realpathSync(join(data, "work")));
    expect(seen.data).toBe(data);
    expect(String(seen.root).startsWith(join(work, "home/store/demo-tools/"))).toBe(true);
    expect(seen.mode).toBe("plugin");
    expect(seen.token).toBe("secret");
    expect(seen.args).toEqual([`${data}/x`]);
  });

  it("respects the global switch and project overrides", async () => {
    const src = join(work, "src");
    makePlugin(src);
    plugins.install((await plugins.preview({ kind: "directory", path: src })).previewId);
    plugins.setEnabled("demo-tools", false);
    expect(plugins.serversFor("a")).toEqual([]);
    plugins.setProject("demo-tools", "a", true);
    expect(plugins.serversFor("a")).toHaveLength(2);
    expect(plugins.serversFor("b")).toEqual([]);
    plugins.setEnabled("demo-tools", true);
    plugins.setProject("demo-tools", "b", false);
    expect(plugins.serversFor("b")).toEqual([]);
    plugins.setProject("demo-tools", "b", null);
    expect(plugins.serversFor("b")).toHaveLength(2);
  });

  it("turns off a plugin whose stored files changed", async () => {
    const src = join(work, "src");
    makePlugin(src);
    const installed = plugins.install(
      (await plugins.preview({ kind: "directory", path: src })).previewId,
    );
    const file = join(work, "home/store/demo-tools", installed.contentHash, "server.mjs");
    chmodSync(file, 0o644);
    writeFileSync(file, "changed");
    expect(plugins.serversFor(null)).toEqual([]);
    expect(plugins.list().plugins.find((plugin) => plugin.name === "demo-tools")?.status).toBe(
      "tampered",
    );
    // 重新安装就好了
    plugins.install((await plugins.preview({ kind: "directory", path: src })).previewId);
    expect(plugins.serversFor(null)).toHaveLength(2);
  });

  it("flags updates whose commands changed", async () => {
    const src = join(work, "src");
    makePlugin(src);
    plugins.install((await plugins.preview({ kind: "directory", path: src })).previewId);
    const same = await plugins.previewUpdate("demo-tools");
    expect(same.replaces).toEqual({ version: "1.0.0", effectsChanged: false, sameContent: true });
    plugins.discardPreview(same.previewId);
    write(
      join(src, "hooks.json"),
      JSON.stringify({
        $schema: schemaUrl("1.1.0", "hooks"),
        hooks: { Stop: [{ command: "node" }] },
      }),
    );
    const changed = await plugins.previewUpdate("demo-tools");
    expect(changed.replaces?.effectsChanged).toBe(true);
    expect(changed.replaces?.sameContent).toBe(false);
  });

  it("lists the built-in zulv server and refuses to touch it", () => {
    const list = plugins.list();
    expect(list.plugins[0]?.name).toBe("zulv");
    expect(list.plugins[0]?.origin).toEqual({ kind: "builtin" });
    expect(() => plugins.remove("zulv", false)).toThrow();
  });

  it("rejects sources that are not plugins", async () => {
    await expect(
      plugins.preview({ kind: "directory", path: join(work, "none") }),
    ).rejects.toThrow();
    await expect(plugins.preview({ kind: "directory", path: "relative/path" })).rejects.toThrow();
    const dir = join(work, "zulv");
    write(
      join(dir, "plugin.json"),
      JSON.stringify({ $schema: schemaUrl("1.1.0", "plugin"), name: "zulv" }),
    );
    await expect(plugins.preview({ kind: "directory", path: dir })).rejects.toThrow();
  });

  it("saves manual servers as local plugins with their secrets in the user config", () => {
    const saved = plugins.saveManual({
      serverName: "my_db",
      server: { type: "stdio", command: process.execPath, args: ["-e", "1"] },
      env: [{ name: "DB_PASSWORD", value: "p" }],
      headers: [],
    });
    expect(saved.name).toBe("mcp.my-db");
    expect(saved.origin).toEqual({ kind: "manual" });
    expect(saved.servers[0]?.deliveredName).toBe("my_db");
    expect(saved.servers[0]?.configuredEnv).toEqual(["DB_PASSWORD"]);
    expect(plugins.getServerConfig("mcp.my-db", "my_db").env).toEqual([
      { name: "DB_PASSWORD", value: "p" },
    ]);
    // 同名不行;改自己可以(换成远程服务,旧的密钥不留)
    expect(() =>
      plugins.saveManual({
        serverName: "my_db",
        server: { type: "streamable-http", url: "https://a.example/mcp" },
        env: [],
        headers: [],
      }),
    ).toThrow();
    const edited = plugins.saveManual({
      name: "mcp.my-db",
      serverName: "my_db",
      server: { type: "streamable-http", url: "https://a.example/mcp" },
      env: [],
      headers: [{ name: "Authorization", value: "Bearer x" }],
    });
    expect(edited.servers[0]?.type).toBe("streamable-http");
    expect(plugins.serversFor(null)).toEqual([
      {
        type: "http",
        name: "my_db",
        url: "https://a.example/mcp",
        headers: [{ name: "Authorization", value: "Bearer x" }],
      },
    ]);
    expect(() =>
      plugins.saveManual({
        serverName: "plain",
        server: { type: "streamable-http", url: "http://example.com/mcp" },
        env: [],
        headers: [],
      }),
    ).toThrow();
  });

  it("installs from a Git repository at a ref and records the commit", async () => {
    const repo = join(work, "repo");
    makePlugin(join(repo, "plugins/demo"));
    const git = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: repo,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "t",
          GIT_AUTHOR_EMAIL: "t@example.com",
          GIT_COMMITTER_NAME: "t",
          GIT_COMMITTER_EMAIL: "t@example.com",
        },
        encoding: "utf8",
      }).trim();
    git("init", "-q", "-b", "main");
    git("add", ".");
    git("commit", "-q", "-m", "one");
    const first = git("rev-parse", "HEAD");
    git("tag", "v1");
    write(join(repo, "plugins/demo/extra.txt"), "x");
    git("add", ".");
    git("commit", "-q", "-m", "two");
    const preview = await plugins.preview({
      kind: "git",
      url: `file://${repo}`,
      ref: "v1",
      subdir: "plugins/demo",
    });
    expect(preview.revision).toBe(first);
    expect(preview.origin).toEqual({
      kind: "git",
      url: `file://${repo}`,
      ref: "v1",
      subdir: "plugins/demo",
    });
    const installed = plugins.install(preview.previewId);
    expect(installed.revision).toBe(first);
    await expect(
      plugins.preview({ kind: "git", url: `file://${repo}`, subdir: "../.." }),
    ).rejects.toThrow();
    await expect(plugins.preview({ kind: "git", url: "ext::sh -c id" })).rejects.toThrow();
  });

  it("installs from npm through the configured registry, pinned to the resolved version", async () => {
    // 本机起一个最小的 npm 仓库:包的元数据 + 压缩包(压缩包用 npm pack 从本地目录打)
    const pkg = join(work, "pkg");
    makePlugin(join(pkg, "plugin"));
    write(join(pkg, "package.json"), JSON.stringify({ name: "@acme/zulv-demo", version: "1.4.0" }));
    const packed = JSON.parse(
      execFileSync("npm", ["pack", pkg, "--json", "--pack-destination", work], {
        cwd: work,
        encoding: "utf8",
        env: { ...process.env, npm_config_cache: join(work, "npm-cache") },
      }),
    ) as Array<{ filename: string }>;
    const tarball = readFileSync(join(work, packed[0]!.filename.split("/").pop()!));
    const server = createServer((request, response) => {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      if (request.url?.endsWith(".tgz")) {
        response.writeHead(200, { "content-type": "application/octet-stream" });
        response.end(tarball);
        return;
      }
      if (decodeURIComponent(request.url ?? "") !== "/@acme/zulv-demo") {
        response.writeHead(404).end("{}");
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          name: "@acme/zulv-demo",
          "dist-tags": { latest: "1.4.0" },
          versions: {
            "1.4.0": {
              name: "@acme/zulv-demo",
              version: "1.4.0",
              dist: {
                tarball: `${base}/zulv-demo-1.4.0.tgz`,
                shasum: createHash("sha1").update(tarball).digest("hex"),
                integrity: `sha512-${createHash("sha512").update(tarball).digest("base64")}`,
              },
            },
          },
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const saved = {
      registry: process.env.npm_config_registry,
      cache: process.env.npm_config_cache,
    };
    process.env.npm_config_registry = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    process.env.npm_config_cache = join(work, "npm-cache");
    try {
      const preview = await plugins.preview({
        kind: "npm",
        package: "@acme/zulv-demo",
        subdir: "plugin",
      });
      expect(preview.contents.name).toBe("demo-tools");
      expect(preview.revision).toBe("@acme/zulv-demo@1.4.0");
      expect(preview.origin).toEqual({ kind: "npm", package: "@acme/zulv-demo", subdir: "plugin" });
      expect(plugins.install(preview.previewId).revision).toBe("@acme/zulv-demo@1.4.0");
      await expect(
        plugins.preview({ kind: "npm", package: "@acme/zulv-demo", version: "file:../x" }),
      ).rejects.toThrow();
      await expect(plugins.preview({ kind: "npm", package: "Bad Name" })).rejects.toThrow();
    } finally {
      if (saved.registry === undefined) delete process.env.npm_config_registry;
      else process.env.npm_config_registry = saved.registry;
      if (saved.cache === undefined) delete process.env.npm_config_cache;
      else process.env.npm_config_cache = saved.cache;
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
