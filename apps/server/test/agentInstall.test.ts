import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { createAgentRegistry } from "../src/agents/agents.ts";
import { openDatabase } from "../src/persistence/db.ts";
import { FAKE_AGENT, tempDir } from "./helpers.ts";

// 假的 npm:按 `--prefix DIR PKG@VERSION` 在 DIR/node_modules 里放一个包和 .bin 入口(入口转去跑假的 ACP agent)。
// FAKE_NPM 控制行为:fail 报错退出;wrong 装成别的包;hang 一直不结束。
const FAKE_NPM = `#!/bin/sh
PATH="$PATH:/usr/bin:/bin"
prefix=""; spec=""
while [ $# -gt 0 ]; do
  case "$1" in --prefix) prefix="$2"; shift 2;; --*) shift;; *) spec="$1"; shift;; esac
done
case "$FAKE_NPM" in
  fail) echo "npm error 404 Not Found - GET registry" >&2; exit 1;;
  hang) sleep 30; exit 0;;
esac
name="\${spec%@*}"; version="\${spec##*@}"
[ "$FAKE_NPM" = "wrong" ] && name="other-package"
mkdir -p "$prefix/node_modules/$name" "$prefix/node_modules/.bin"
printf '{"name":"%s","version":"%s"}' "$name" "$version" > "$prefix/node_modules/$name/package.json"
printf '#!/bin/sh\\nexec %s "$@"\\n' "$FAKE_BIN_EXEC" > "$prefix/node_modules/.bin/claude-agent-acp"
chmod +x "$prefix/node_modules/.bin/claude-agent-acp"
`;

function setup(behavior?: string, withNpm = true) {
  const bin = tempDir("zulv-fake-bin-");
  if (withNpm) {
    for (const [name, body] of [
      ["npm", FAKE_NPM],
      ["node", "#!/bin/sh\n"],
    ] as const) {
      writeFileSync(join(bin, name), body);
      chmodSync(join(bin, name), 0o755);
    }
  }
  const toolsDir = join(tempDir("zulv-tools-"), "tools");
  const agents = createAgentRegistry({
    db: openDatabase(":memory:"),
    fakeAgentCommand: [process.execPath],
    toolsDir,
    env: {
      PATH: bin,
      FAKE_BIN_EXEC: `${process.execPath} ${FAKE_AGENT}`,
      ...(behavior === undefined ? {} : { FAKE_NPM: behavior }),
    },
  });
  const claude = () => agents.list().agents.find((agent) => agent.id === "claude")!;
  return { agents, toolsDir, claude, claudeDir: join(toolsDir, "claude") };
}

describe.skipIf(process.platform === "win32")("installing a provider from zulv", () => {
  it("installs the pinned package into its own folder and runs it from there", async () => {
    const { agents, claude, claudeDir } = setup();
    expect(claude()).toMatchObject({
      installed: false,
      setup: { installable: true, canInstall: true, managed: false, installing: false },
    });
    // an older version and a leftover staging folder get cleaned up
    mkdirSync(join(claudeDir, "0.0.1"), { recursive: true });
    mkdirSync(join(claudeDir, ".installing-old"), { recursive: true });

    agents.setEnabled("claude", true);
    const info = await agents.install("claude");

    expect(info).toMatchObject({
      installed: true,
      status: "ready",
      // read over the ACP handshake from the fake agent the installed command runs
      version: "9.9.9",
      command: ["claude-agent-acp"],
      setup: { managed: true, installing: false, package: "@agentclientprotocol/claude-agent-acp" },
    });
    expect(info.setup?.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(readdirSync(claudeDir)).toEqual([info.setup?.version]);
  });

  it("removes only the copy it installed", async () => {
    const { agents, claude, claudeDir } = setup();
    await agents.install("claude");
    expect(claude().installed).toBe(true);
    agents.removeInstall("claude");
    expect(claude()).toMatchObject({ installed: false, setup: { managed: false } });
    expect(existsSync(claudeDir)).toBe(false);
  });

  it("reports an install that fails, and leaves nothing half-installed", async () => {
    const { agents, claude, claudeDir } = setup("fail");
    await expect(agents.install("claude")).rejects.toThrow(/npm install failed.*404/);
    expect(claude()).toMatchObject({
      installed: false,
      setup: { installing: false, canInstall: true },
    });
    expect(claude().setup?.installError).toMatch(/404/);
    expect(readdirSync(claudeDir)).toEqual([]);
  });

  it("does not trust an install that produced a different package", async () => {
    const { agents, claude, claudeDir } = setup("wrong");
    await expect(agents.install("claude")).rejects.toThrow(/other than/);
    expect(claude().installed).toBe(false);
    expect(readdirSync(claudeDir)).toEqual([]);
  });

  it("can be cancelled, and a cancel is not recorded as a failure", async () => {
    const { agents, claude, claudeDir } = setup("hang");
    const running = agents.install("claude");
    // a second request joins the one that is running
    const joined = agents.install("claude");
    expect(claude().setup).toMatchObject({ installing: true, canInstall: false });

    expect(agents.cancelInstall("claude").setup?.installing).toBe(true);
    await expect(running).rejects.toThrow(/cancelled/);
    await expect(joined).rejects.toThrow(/cancelled/);
    expect(claude().setup).toMatchObject({ installing: false, canInstall: true });
    expect(claude().setup?.installError).toBeUndefined();
    expect(readdirSync(claudeDir)).toEqual([]);
  });

  it("refuses to remove while an install is running", async () => {
    const { agents } = setup("hang");
    const running = agents.install("claude");
    expect(() => agents.removeInstall("claude")).toThrow(/running/);
    agents.cancelInstall("claude");
    await expect(running).rejects.toThrow(/cancelled/);
  });

  it("says why it cannot install when npm is missing", async () => {
    const { agents, claude } = setup(undefined, false);
    expect(claude().setup).toMatchObject({
      installable: true,
      canInstall: false,
      installBlocked: expect.stringMatching(/npm/),
    });
    await expect(agents.install("claude")).rejects.toThrow(/npm/);
  });

  it("only installs providers that have a pinned package", async () => {
    const { agents, claude } = setup();
    // pi can only be installed by the user: it gets a hint, not an install button
    const pi = agents.list().agents.find((agent) => agent.id === "pi")!;
    expect(pi.setup).toMatchObject({ installable: false, canInstall: false });
    expect(pi.setup?.installCommand).toMatch(/npm install -g/);
    await expect(agents.install("pi")).rejects.toThrow(/cannot install/);
    expect(() => agents.removeInstall("pi")).toThrow(/did not install/);
    await expect(agents.install("nope")).rejects.toThrow(/Unknown/);
    expect(claude().setup?.documentationUrl).toMatch(/^https:/);
    // the demo and custom commands have no setup at all
    expect(agents.list().agents.find((agent) => agent.id === "demo")?.setup).toBeUndefined();
  });

  it("prefers a command the user installed on PATH over the copy zulv installed", async () => {
    const { agents, claude, claudeDir } = setup();
    await agents.install("claude");
    // now the user installs the real one on PATH too
    const userBin = tempDir("zulv-user-bin-");
    const userCommand = join(userBin, "claude-agent-acp");
    writeFileSync(
      userCommand,
      `#!/bin/sh\nexec ${process.execPath} ${FAKE_AGENT} --auth-required "$@"\n`,
    );
    chmodSync(userCommand, 0o755);
    // spawning looks the command up on the real PATH, so point it at the user's copy for this check
    const savedPath = process.env.PATH;
    process.env.PATH = userBin;
    try {
      const prefer = createAgentRegistry({
        db: openDatabase(":memory:"),
        fakeAgentCommand: [process.execPath],
        toolsDir: join(claudeDir, ".."),
      });
      prefer.setEnabled("claude", true);
      // the --auth-required flag only exists in the user's copy, so reaching it proves it is the one launched
      const checked = await prefer.refresh("claude", { deep: true });
      expect(checked.info).toMatchObject({ status: "warning", auth: "unauthenticated" });
    } finally {
      process.env.PATH = savedPath;
    }
    expect(claude().setup?.managed).toBe(true);
  });
});
