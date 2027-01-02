import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  expandHomePath,
  isolationInfoOf,
  materializeProfile,
  normalizeProfile,
  parseProfile,
  profileViewOf,
  removeManagedProfileDir,
} from "./agentProfile.ts";

function tempRoot(): { home: string; profilesDir: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "zulv-profile-")));
  const home = join(root, "home");
  const profilesDir = join(root, "profiles");
  mkdirSync(home, { recursive: true });
  mkdirSync(profilesDir, { recursive: true });
  return { home, profilesDir };
}

describe("isolationInfoOf", () => {
  it("reports supported isolation details for known providers and false for unknown ones", () => {
    expect(isolationInfoOf("claude")).toEqual({
      supported: true,
      canShareConfig: true,
      envVar: "CLAUDE_CONFIG_DIR",
      defaultDir: "~/.claude",
    });
    expect(isolationInfoOf("codex")).toEqual({
      supported: true,
      canShareConfig: true,
      envVar: "CODEX_HOME",
      defaultDir: "~/.codex",
    });
    expect(isolationInfoOf("github-copilot-cli")).toEqual({
      supported: true,
      canShareConfig: false,
      envVar: "COPILOT_HOME",
      defaultDir: "~/.copilot",
    });
    expect(isolationInfoOf("vibe")).toEqual({
      supported: true,
      canShareConfig: true,
      envVar: "VIBE_HOME",
      defaultDir: "~/.vibe",
    });
    expect(isolationInfoOf("mistral-vibe")).toEqual({
      supported: true,
      canShareConfig: true,
      envVar: "VIBE_HOME",
      defaultDir: "~/.vibe",
    });
    expect(isolationInfoOf("qoder")).toEqual({
      supported: true,
      canShareConfig: true,
      envVar: "QODER_CONFIG_DIR",
      defaultDir: "~/.qoder",
    });
    expect(isolationInfoOf("qoder-cn")).toEqual({
      supported: true,
      canShareConfig: true,
      envVar: "QODERCN_CONFIG_DIR",
      defaultDir: "~/.qoder-cn",
    });
    expect(isolationInfoOf("hermes")).toEqual({ supported: false, canShareConfig: false });
    expect(isolationInfoOf(undefined)).toEqual({ supported: false, canShareConfig: false });
  });
});

describe("normalizeProfile & parseProfile", () => {
  it("validates modes, built-in restriction, and custom paths", () => {
    expect(normalizeProfile(undefined, { providerKey: "claude", builtin: false })).toEqual({
      mode: "default",
    });
    expect(
      normalizeProfile(
        { mode: "managed", shareConfig: true },
        { providerKey: "claude", builtin: false },
      ),
    ).toEqual({ mode: "managed", shareConfig: true });
    // 不支持 shareConfig 的 provider 自动去掉 shareConfig
    expect(
      normalizeProfile(
        { mode: "managed", shareConfig: true },
        { providerKey: "github-copilot-cli", builtin: false },
      ),
    ).toEqual({ mode: "managed" });
    // 内置默认槽不允许托管目录
    expect(() =>
      normalizeProfile({ mode: "managed" }, { providerKey: "claude", builtin: true }),
    ).toThrow(/default built-in/i);
    // 不支持隔离的 provider 拒绝非 default
    expect(() =>
      normalizeProfile({ mode: "managed" }, { providerKey: "hermes", builtin: false }),
    ).toThrow(/does not support/i);
    // custom 路径校验
    expect(() =>
      normalizeProfile(
        { mode: "custom", path: "relative/dir" },
        { providerKey: "codex", builtin: false },
      ),
    ).toThrow(/absolute/i);
    expect(
      normalizeProfile(
        { mode: "custom", path: "  ~/.codex-work  " },
        { providerKey: "codex", builtin: false },
      ),
    ).toEqual({ mode: "custom", path: "~/.codex-work" });
  });

  it("parses stored JSON leniently", () => {
    expect(parseProfile(null)).toEqual({ mode: "default" });
    expect(parseProfile("not-json")).toEqual({ mode: "default" });
    expect(parseProfile(JSON.stringify({ mode: "managed", shareConfig: true }))).toEqual({
      mode: "managed",
      shareConfig: true,
    });
    expect(parseProfile(JSON.stringify({ mode: "custom", path: "~/.claude-work" }))).toEqual({
      mode: "custom",
      path: "~/.claude-work",
    });
  });

  it("expands leading tilde", () => {
    expect(expandHomePath("~/a/b", "/Users/demo")).toBe(join("/Users/demo", "a/b"));
    expect(expandHomePath("~", "/Users/demo")).toBe("/Users/demo");
    expect(expandHomePath("/opt/x", "/Users/demo")).toBe("/opt/x");
  });
});

describe("materializeProfile", () => {
  it("symlinks only allowlisted config entries for Codex and never touches auth/sqlite files", () => {
    const { home, profilesDir } = tempRoot();
    const baseCodex = join(home, ".codex");
    mkdirSync(join(baseCodex, "skills"), { recursive: true });
    mkdirSync(join(baseCodex, "sessions"), { recursive: true });
    writeFileSync(join(baseCodex, "config.toml"), 'model = "gpt-5"\n');
    writeFileSync(join(baseCodex, "auth.json"), '{"token":"personal"}\n');
    writeFileSync(join(baseCodex, "state_1.sqlite"), "db");

    const env = materializeProfile(
      "codex",
      { mode: "managed", shareConfig: true },
      { agentId: "codex_work", profilesDir, home },
    );
    const dir = join(profilesDir, "codex_work");
    expect(env).toEqual({ CODEX_HOME: dir });
    expect(lstatSync(join(dir, "config.toml")).isSymbolicLink()).toBe(true);
    expect(lstatSync(join(dir, "skills")).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(dir, "config.toml"), "utf8")).toBe('model = "gpt-5"\n');
    // 凭据、会话、数据库绝不软链
    expect(existsSync(join(dir, "auth.json"))).toBe(false);
    expect(existsSync(join(dir, "sessions"))).toBe(false);
    expect(existsSync(join(dir, "state_1.sqlite"))).toBe(false);

    // 用户在独立目录里放了自己的 AGENTS.md:再次同步不覆盖真实文件
    writeFileSync(join(dir, "AGENTS.md"), "work-only");
    writeFileSync(join(baseCodex, "AGENTS.md"), "personal");
    materializeProfile(
      "codex",
      { mode: "managed", shareConfig: true },
      { agentId: "codex_work", profilesDir, home },
    );
    expect(lstatSync(join(dir, "AGENTS.md")).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(dir, "AGENTS.md"), "utf8")).toBe("work-only");

    // 关掉 shareConfig:只清指向源目录的软链,保留用户自己的真实文件
    materializeProfile(
      "codex",
      { mode: "managed", shareConfig: false },
      { agentId: "codex_work", profilesDir, home },
    );
    expect(existsSync(join(dir, "config.toml"))).toBe(false);
    expect(existsSync(join(dir, "skills"))).toBe(false);
    expect(readFileSync(join(dir, "AGENTS.md"), "utf8")).toBe("work-only");
  });

  it("isolates OpenCode via XDG env vars with shared vs isolated config", () => {
    const { home, profilesDir } = tempRoot();
    const sharedEnv = materializeProfile(
      "opencode",
      { mode: "managed", shareConfig: true },
      { agentId: "opencode_2", profilesDir, home },
    );
    const dir = join(profilesDir, "opencode_2");
    expect(sharedEnv).toEqual({
      XDG_DATA_HOME: join(dir, "data"),
      XDG_STATE_HOME: join(dir, "state"),
    });
    expect(existsSync(join(dir, "data"))).toBe(true);

    const isolatedEnv = materializeProfile(
      "opencode",
      { mode: "managed", shareConfig: false },
      { agentId: "opencode_2", profilesDir, home },
    );
    expect(isolatedEnv).toEqual({
      XDG_DATA_HOME: join(dir, "data"),
      XDG_STATE_HOME: join(dir, "state"),
      XDG_CONFIG_HOME: join(dir, "config"),
    });
  });

  it("isolates Qoder via QODER_CONFIG_DIR and symlinks only allowlisted config entries", () => {
    const { home, profilesDir } = tempRoot();
    const baseQoder = join(home, ".qoder");
    mkdirSync(join(baseQoder, "agents"), { recursive: true });
    mkdirSync(join(baseQoder, "skills"), { recursive: true });
    mkdirSync(join(baseQoder, "projects"), { recursive: true });
    mkdirSync(join(baseQoder, "plugins"), { recursive: true });
    writeFileSync(join(baseQoder, "settings.json"), "{}\n");
    writeFileSync(join(baseQoder, ".auth"), "token");

    const env = materializeProfile(
      "qoder",
      { mode: "managed", shareConfig: true },
      { agentId: "qoder_work", profilesDir, home },
    );
    const dir = join(profilesDir, "qoder_work");
    expect(env).toEqual({ QODER_CONFIG_DIR: dir });
    expect(lstatSync(join(dir, "settings.json")).isSymbolicLink()).toBe(true);
    expect(lstatSync(join(dir, "agents")).isSymbolicLink()).toBe(true);
    expect(lstatSync(join(dir, "skills")).isSymbolicLink()).toBe(true);
    // 凭据、会话和历史绝不软链
    expect(existsSync(join(dir, ".auth"))).toBe(false);
    expect(existsSync(join(dir, "projects"))).toBe(false);
    expect(existsSync(join(dir, "plugins"))).toBe(false);
  });

  it("isolates Qoder CN via QODERCN_CONFIG_DIR", () => {
    const { home, profilesDir } = tempRoot();
    const env = materializeProfile(
      "qoder-cn",
      { mode: "managed" },
      { agentId: "qoder_cn_work", profilesDir, home },
    );
    expect(env).toEqual({ QODERCN_CONFIG_DIR: join(profilesDir, "qoder_cn_work") });
  });

  it("isolates GitHub Copilot CLI via COPILOT_HOME and GH_CONFIG_DIR", () => {
    const { home, profilesDir } = tempRoot();
    const env = materializeProfile(
      "github-copilot-cli",
      { mode: "managed" },
      { agentId: "copilot_work", profilesDir, home },
    );
    const dir = join(profilesDir, "copilot_work");
    expect(env).toEqual({
      COPILOT_HOME: join(dir, "copilot"),
      GH_CONFIG_DIR: join(dir, "gh"),
    });
    expect(existsSync(join(dir, "copilot"))).toBe(true);
    expect(existsSync(join(dir, "gh"))).toBe(true);
  });

  it("isolates Mistral Vibe via VIBE_HOME and symlinks only allowlisted config entries", () => {
    const { home, profilesDir } = tempRoot();
    const baseVibe = join(home, ".vibe");
    mkdirSync(join(baseVibe, "skills"), { recursive: true });
    mkdirSync(join(baseVibe, "logs"), { recursive: true });
    writeFileSync(join(baseVibe, "config.toml"), 'active_model = "devstral-2"\n');
    writeFileSync(join(baseVibe, ".env"), "MISTRAL_API_KEY=secret\n");
    writeFileSync(join(baseVibe, "oidc_tokens.json"), '{"access_token":"t"}\n');
    writeFileSync(join(baseVibe, "auth_mechanism.json"), '{"mechanism":"oidc"}\n');

    const env = materializeProfile(
      "vibe",
      { mode: "managed", shareConfig: true },
      { agentId: "vibe_work", profilesDir, home },
    );
    const dir = join(profilesDir, "vibe_work");
    expect(env).toEqual({ VIBE_HOME: dir });
    expect(lstatSync(join(dir, "config.toml")).isSymbolicLink()).toBe(true);
    expect(lstatSync(join(dir, "skills")).isSymbolicLink()).toBe(true);
    expect(existsSync(join(dir, ".env"))).toBe(false);
    expect(existsSync(join(dir, "oidc_tokens.json"))).toBe(false);
    expect(existsSync(join(dir, "auth_mechanism.json"))).toBe(false);
    expect(existsSync(join(dir, "logs"))).toBe(false);
  });

  it("exposes resolvedPath in profileViewOf and safely removes only managed dirs", () => {
    const { home, profilesDir } = tempRoot();
    const view = profileViewOf(
      "claude",
      { mode: "custom", path: "~/.claude-work", shareConfig: true },
      { agentId: "claude_work", profilesDir, home },
    );
    expect(view).toEqual({
      mode: "custom",
      path: "~/.claude-work",
      resolvedPath: join(home, ".claude-work"),
      shareConfig: true,
    });

    materializeProfile("claude", { mode: "managed" }, { agentId: "claude_tmp", profilesDir, home });
    expect(existsSync(join(profilesDir, "claude_tmp"))).toBe(true);
    removeManagedProfileDir("../escape", profilesDir);
    expect(existsSync(join(profilesDir, "claude_tmp"))).toBe(true);
    removeManagedProfileDir("claude_tmp", profilesDir);
    expect(existsSync(join(profilesDir, "claude_tmp"))).toBe(false);
  });
});
