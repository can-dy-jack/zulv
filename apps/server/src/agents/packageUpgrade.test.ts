import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  CLAUDE_PACKAGES,
  CODEX_PACKAGES,
  claudeNativeLatest,
  codexNativeLatest,
  codexStandaloneHome,
  claudeUpdateChannel,
  detectInstallSource,
  homebrewOwner,
  installedVersionFromFiles,
  npmGlobalPrefix,
  planUpgrade,
  type UpgradePackageSpec,
} from "./packageUpgrade.ts";

const acp = CLAUDE_PACKAGES.find((spec) => spec.id === "acp")!;
const codexAcp = CODEX_PACKAGES.find((spec) => spec.id === "acp")!;
const codexCli = CODEX_PACKAGES.find((spec) => spec.id === "cli")!;
const cli = CLAUDE_PACKAGES.find((spec) => spec.id === "cli")!;
const NVM = "/Users/me/.nvm/versions/node/v24.14.0";

const detect = (
  spec: UpgradePackageSpec,
  command: string,
  real: string = command,
  extra: Partial<Parameters<typeof detectInstallSource>[0]> = {},
) => detectInstallSource({ spec, command, real, managed: false, platform: "darwin", ...extra });

describe("npmGlobalPrefix", () => {
  it("finds the prefix of an npm global package", () => {
    expect(
      npmGlobalPrefix(`${NVM}/lib/node_modules/@anthropic-ai/claude-code/cli.js`, cli.package),
    ).toBe(NVM);
  });
  it("rejects project dependencies, volta images and non-node mise tools", () => {
    expect(
      npmGlobalPrefix(
        "/p/node_modules/x/lib/node_modules/@anthropic-ai/claude-code/cli.js",
        cli.package,
      ),
    ).toBeNull();
    expect(
      npmGlobalPrefix(
        "/Users/me/.volta/tools/image/packages/@anthropic-ai/claude-code/lib/node_modules/@anthropic-ai/claude-code/cli.js",
        cli.package,
      ),
    ).toBeNull();
    expect(
      npmGlobalPrefix(
        "/Users/me/.local/share/mise/installs/claude/2.1.0/lib/node_modules/@anthropic-ai/claude-code/cli.js",
        cli.package,
      ),
    ).toBeNull();
    expect(
      npmGlobalPrefix(
        "/Users/me/.local/share/mise/installs/node/22/lib/node_modules/@anthropic-ai/claude-code/cli.js",
        cli.package,
      ),
    ).toBe("/Users/me/.local/share/mise/installs/node/22");
  });
});

describe("homebrewOwner", () => {
  it("reads casks and formulae out of the keg path", () => {
    expect(homebrewOwner("/opt/homebrew/Caskroom/claude-code/2.1.358/claude")).toEqual({
      cask: true,
      name: "claude-code",
      prefix: "/opt/homebrew",
    });
    expect(homebrewOwner("/usr/local/Cellar/foo/1.0/bin/foo")).toEqual({
      cask: false,
      name: "foo",
      prefix: "/usr/local",
    });
    expect(homebrewOwner("/opt/homebrew/lib/node_modules/foo/cli.js")).toBeNull();
  });
});

describe("detectInstallSource", () => {
  it("uses zulv's own upgrade for its managed copy", () => {
    expect(
      detect(acp, "/x/tools/claude/0.1.0/node_modules/.bin/claude-agent-acp", "/x", {
        managed: true,
      }),
    ).toEqual({
      kind: "managed",
    });
  });
  it("recognises the Claude Code native installer", () => {
    expect(
      detect(cli, "/Users/me/.local/bin/claude", "/Users/me/.local/share/claude/versions/2.1.351"),
    ).toEqual({ kind: "native" });
    expect(
      detect(cli, "C:\\Users\\me\\.local\\bin\\claude.exe", undefined, {
        platform: "win32",
        exists: () => false,
      }),
    ).toEqual({ kind: "native" });
  });
  it("treats an npm copy linked into ~/.local/bin as npm, not native", () => {
    expect(
      detect(
        cli,
        "/Users/me/.local/bin/claude",
        "/Users/me/.local/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe",
      ),
    ).toEqual({ kind: "npm", prefix: "/Users/me/.local" });
  });
  it("finds the npm prefix (nvm, Homebrew's node)", () => {
    expect(
      detect(
        acp,
        `${NVM}/bin/claude-agent-acp`,
        `${NVM}/lib/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js`,
      ),
    ).toEqual({ kind: "npm", prefix: NVM });
    expect(
      detect(
        acp,
        "/opt/homebrew/bin/claude-agent-acp",
        "/opt/homebrew/lib/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js",
      ),
    ).toEqual({ kind: "npm", prefix: "/opt/homebrew" });
  });
  it("finds the npm prefix of a Windows .cmd shim by its sibling package", () => {
    const prefix = "C:\\Users\\me\\AppData\\Roaming\\npm";
    expect(
      detect(acp, `${prefix}\\claude-agent-acp.cmd`, undefined, {
        platform: "win32",
        exists: (path) => path.includes("claude-agent-acp") && path.endsWith("package.json"),
      }),
    ).toEqual({ kind: "npm", prefix });
  });
  it("recognises a Homebrew cask", () => {
    expect(
      detect(cli, "/opt/homebrew/bin/claude", "/opt/homebrew/Caskroom/claude-code/2.1.358/claude"),
    ).toEqual({ kind: "homebrew", cask: true, name: "claude-code", prefix: "/opt/homebrew" });
  });
  it("leaves other tools to the user, with a suggestion when it knows the tool", () => {
    expect(detect(cli, "/Users/me/.bun/bin/claude")).toEqual({
      kind: "manual",
      suggestion: "bun add -g @anthropic-ai/claude-code@latest",
    });
    expect(
      detect(
        cli,
        "/Users/me/Library/pnpm/claude",
        "/Users/me/Library/pnpm/global/5/node_modules/@anthropic-ai/claude-code/cli.js",
      ),
    ).toEqual({ kind: "manual", suggestion: "pnpm add -g @anthropic-ai/claude-code@latest" });
    expect(detect(cli, "/Users/me/.volta/bin/claude")).toEqual({
      kind: "manual",
      suggestion: "volta install @anthropic-ai/claude-code",
    });
    expect(detect(cli, "/nix/store/abc-claude/bin/claude")).toEqual({ kind: "manual" });
    expect(detect(cli, "/usr/local/bin/claude")).toEqual({ kind: "manual" });
  });
});

describe("planUpgrade", () => {
  const env = { PATH: "/usr/bin:/bin" };
  it("runs the prefix's own npm, writes back with --prefix and puts its bin first on PATH", () => {
    const plan = planUpgrade({
      spec: cli,
      source: { kind: "npm", prefix: NVM },
      command: `${NVM}/bin/claude`,
      env,
      platform: "darwin",
      exists: (path) => path === `${NVM}/bin/npm`,
    });
    expect(plan).toEqual({
      executable: `${NVM}/bin/npm`,
      args: [
        "install",
        "-g",
        "--prefix",
        NVM,
        "--no-fund",
        "--no-audit",
        "--ignore-scripts=false",
        "--include=optional",
        "--allow-scripts=@anthropic-ai/claude-code",
        "@anthropic-ai/claude-code@latest",
      ],
      env: { PATH: `${NVM}/bin:/usr/bin:/bin` },
      display: `${NVM}/bin/npm install -g --prefix ${NVM} --no-fund --no-audit --ignore-scripts=false --include=optional --allow-scripts=@anthropic-ai/claude-code @anthropic-ai/claude-code@latest`,
      lockKey: `npm:${NVM.toLowerCase()}`,
    });
  });
  it("falls back to npm on PATH when the prefix has none, and gives up without one", () => {
    const plan = planUpgrade({
      spec: acp,
      source: { kind: "npm", prefix: "/usr/local" },
      command: "/usr/local/bin/claude-agent-acp",
      env,
      platform: "darwin",
      exists: () => false,
      fallbackNpm: () => "/opt/node/bin/npm",
    });
    expect(plan?.executable).toBe("/opt/node/bin/npm");
    expect(
      planUpgrade({
        spec: acp,
        source: { kind: "npm", prefix: "/usr/local" },
        command: "/usr/local/bin/claude-agent-acp",
        env,
        platform: "darwin",
        exists: () => false,
        fallbackNpm: () => null,
      }),
    ).toBeNull();
    expect(plan?.args).toContain("@agentclientprotocol/claude-agent-acp@latest");
    expect(plan?.args).toContain("--include=optional");
  });
  it("uses `claude update` on the launcher for native installs", () => {
    expect(
      planUpgrade({
        spec: cli,
        source: { kind: "native" },
        command: "/Users/me/.local/bin/claude",
        env,
      }),
    ).toMatchObject({
      executable: "/Users/me/.local/bin/claude",
      args: ["update"],
      display: "/Users/me/.local/bin/claude update",
    });
  });
  it("upgrades only the one cask with Homebrew", () => {
    expect(
      planUpgrade({
        spec: cli,
        source: { kind: "homebrew", cask: true, name: "claude-code", prefix: "/opt/homebrew" },
        command: "/opt/homebrew/bin/claude",
        env,
        exists: (path) => path === "/opt/homebrew/bin/brew",
      }),
    ).toMatchObject({
      executable: "/opt/homebrew/bin/brew",
      args: ["upgrade", "--cask", "claude-code"],
    });
  });
  it("has no plan for manual or managed copies", () => {
    for (const source of [{ kind: "manual" }, { kind: "managed" }] as const)
      expect(planUpgrade({ spec: cli, source, command: "/x/claude", env })).toBeNull();
  });
});

describe("claude native channel", () => {
  it("reads autoUpdatesChannel from the config dir, managed settings winning", () => {
    const dir = mkdtempSync(join(tmpdir(), "zulv-claude-channel-"));
    expect(claudeUpdateChannel({ CLAUDE_CONFIG_DIR: dir }, "linux")).toBe("latest");
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ autoUpdatesChannel: "stable" }));
    expect(claudeUpdateChannel({ CLAUDE_CONFIG_DIR: dir }, "linux")).toBe("stable");
  });
  it("asks the release endpoint of that channel", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zulv-claude-channel-"));
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ autoUpdatesChannel: "stable" }));
    const urls: string[] = [];
    const version = await claudeNativeLatest({ CLAUDE_CONFIG_DIR: dir }, async (url) => {
      urls.push(url);
      return new Response("2.1.352\n");
    });
    expect(version).toBe("2.1.352");
    expect(urls).toEqual(["https://downloads.claude.ai/claude-code-releases/stable"]);
    await expect(
      claudeNativeLatest({ CLAUDE_CONFIG_DIR: dir }, async () => new Response("<html>")),
    ).rejects.toThrow();
  });
});

describe("installedVersionFromFiles", () => {
  it("reads the package's own manifest, and the version directory of a native install", () => {
    const root = mkdtempSync(join(tmpdir(), "zulv-pkg-version-"));
    const pkg = join(root, "lib", "node_modules", "@anthropic-ai", "claude-code");
    mkdirSync(join(pkg, "bin"), { recursive: true });
    writeFileSync(
      join(pkg, "package.json"),
      JSON.stringify({ name: "@anthropic-ai/claude-code", version: "2.1.300" }),
    );
    expect(installedVersionFromFiles(cli, join(pkg, "bin", "claude.exe"))).toBe("2.1.300");
    // 名字对不上的 package.json 不算
    expect(installedVersionFromFiles(acp, join(pkg, "bin", "claude.exe"))).toBeNull();
    expect(installedVersionFromFiles(cli, join(root, "claude", "versions", "2.1.351"))).toBe(
      "2.1.351",
    );
  });
});

describe("Codex", () => {
  const home = "/Users/me/.codex";
  const real = `${home}/packages/standalone/releases/0.178.0-aarch64-apple-darwin/bin/codex`;
  it("recognises the standalone installer and reads its version from the release folder", () => {
    expect(detect(codexCli, "/Users/me/.local/bin/codex", real)).toEqual({ kind: "native" });
    expect(codexStandaloneHome(real)).toBe(home);
    expect(
      codexStandaloneHome("C:\\Users\\Me\\.codex\\packages\\standalone\\releases\\x\\codex.exe"),
    ).toBe("C:\\Users\\Me\\.codex");
    expect(codexStandaloneHome("/usr/local/bin/codex")).toBeNull();
    expect(installedVersionFromFiles(codexCli, real)).toBe("0.178.0");
  });
  it("runs `codex update` pinned to that install's CODEX_HOME and launcher folder", () => {
    const plan = planUpgrade({
      spec: codexCli,
      source: { kind: "native" },
      command: "/Users/me/.local/bin/codex",
      real,
      env: {},
    });
    expect(plan).toMatchObject({
      executable: "/Users/me/.local/bin/codex",
      args: ["update"],
      env: {
        CODEX_NON_INTERACTIVE: "1",
        CODEX_HOME: home,
        CODEX_INSTALL_DIR: "/Users/me/.local/bin",
      },
    });
    expect(plan?.display).toBe(
      `CODEX_NON_INTERACTIVE=1 CODEX_HOME=${home} CODEX_INSTALL_DIR=/Users/me/.local/bin /Users/me/.local/bin/codex update`,
    );
  });
  it("treats npm and Homebrew installs of the CLI and the adapter like any other", () => {
    expect(
      detect(codexCli, `${NVM}/bin/codex`, `${NVM}/lib/node_modules/@openai/codex/bin/codex.js`),
    ).toEqual({ kind: "npm", prefix: NVM });
    expect(
      detect(
        codexCli,
        "/opt/homebrew/bin/codex",
        "/opt/homebrew/Caskroom/codex/0.180.0/codex-aarch64-apple-darwin",
      ),
    ).toMatchObject({ kind: "homebrew", cask: true, name: "codex" });
    expect(
      detect(
        codexAcp,
        `${NVM}/bin/codex-acp`,
        `${NVM}/lib/node_modules/@agentclientprotocol/codex-acp/dist/index.js`,
      ),
    ).toEqual({ kind: "npm", prefix: NVM });
  });
  it("asks the release channel for the latest standalone version", async () => {
    await expect(
      codexNativeLatest({}, async () => Response.json({ tag_name: "rust-v0.180.0" })),
    ).resolves.toBe("0.180.0");
    await expect(
      codexNativeLatest({}, async () => Response.json({ tag_name: "nightly" })),
    ).rejects.toThrow();
  });
});

describe("Vite+", () => {
  it("leaves packages installed through vp to vp", () => {
    expect(
      detect(
        codexAcp,
        "/Users/me/.local/share/vite-plus/bin/codex-acp",
        "/Users/me/.local/share/vite-plus/js_runtime/node/26/lib/node_modules/@agentclientprotocol/codex-acp/dist/index.js",
      ),
    ).toEqual({ kind: "manual", suggestion: "vp i -g @agentclientprotocol/codex-acp@latest" });
  });
});
