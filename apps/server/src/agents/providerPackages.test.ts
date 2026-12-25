import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  detectInstallSource,
  installedVersionFromFiles,
  outputTail,
  planUpgrade,
  type UpgradePackageSpec,
} from "./packageUpgrade.ts";
import {
  ANTIGRAVITY_PACKAGES,
  COMMANDCODE_PACKAGES,
  devinLatest,
  DEVIN_PACKAGES,
  FX_PACKAGES,
  fxLatest,
  grokLatest,
  GROK_PACKAGES,
  HERMES_PACKAGES,
  KIRO_PACKAGES,
  OMP_PACKAGES,
  ompLatest,
  OPENCODE_PACKAGES,
  opencodeLatest,
  PI_PACKAGES,
  piLatest,
} from "./providerPackages.ts";

const [pi] = PI_PACKAGES as [UpgradePackageSpec];
const [omp] = OMP_PACKAGES as [UpgradePackageSpec];
const [opencode] = OPENCODE_PACKAGES as [UpgradePackageSpec];
const [grok] = GROK_PACKAGES as [UpgradePackageSpec];
const [agy] = ANTIGRAVITY_PACKAGES as [UpgradePackageSpec];
const [kiro] = KIRO_PACKAGES as [UpgradePackageSpec];
const [fx] = FX_PACKAGES as [UpgradePackageSpec];
const [devin] = DEVIN_PACKAGES as [UpgradePackageSpec];
const [cmd] = COMMANDCODE_PACKAGES as [UpgradePackageSpec];
const [hermes] = HERMES_PACKAGES as [UpgradePackageSpec];
const HOME = "/Users/me";
const NVM = `${HOME}/.nvm/versions/node/v24.14.0`;

const detect = (spec: UpgradePackageSpec, command: string, real: string = command) =>
  detectInstallSource({ spec, command, real, managed: false, platform: "darwin" });
const plan = (spec: UpgradePackageSpec, command: string, real: string = command) =>
  planUpgrade({
    spec,
    source: { kind: "native" },
    command,
    real,
    env: { PATH: "/usr/bin:/bin" },
    platform: "darwin",
  });
const respond = (body: string) => async () => new Response(body);
const context = { env: {}, command: "/x" };

describe("pi", () => {
  /** 官方安装器的布局:`<agentDir>/bin/pi` 加 `install/` 里的标记和当前版本。 */
  function managed(marker: unknown = { kind: "pi-managed-install", schemaVersion: 1 }) {
    const agentDir = join(mkdtempSync(join(tmpdir(), "zulv-pi-")), ".pi", "agent");
    mkdirSync(join(agentDir, "bin"), { recursive: true });
    mkdirSync(join(agentDir, "install"), { recursive: true });
    writeFileSync(join(agentDir, "bin", "pi"), "#!/bin/sh\n");
    writeFileSync(join(agentDir, "install", "managed-install.json"), JSON.stringify(marker));
    writeFileSync(join(agentDir, "install", "current-version"), "1.10.0\n");
    return join(agentDir, "bin", "pi");
  }
  it("recognises the official installer by its marker, not by the folder", () => {
    const real = managed();
    expect(detect(pi, `${HOME}/.local/bin/pi`, real)).toEqual({ kind: "native" });
    expect(installedVersionFromFiles(pi, real)).toBe("1.10.0");
    expect(detect(pi, `${HOME}/.local/bin/pi`, managed({ kind: "other" }))).toEqual({
      kind: "manual",
      suggestion: "pi update",
    });
  });
  it("runs `pi update --self` through the launcher", () => {
    const real = managed();
    expect(plan(pi, `${HOME}/.local/bin/pi`, real)).toMatchObject({
      executable: `${HOME}/.local/bin/pi`,
      args: ["update", "--self"],
    });
  });
  it("leaves npm installs to npm, and the Homebrew formula's own node_modules to brew", () => {
    expect(
      detect(
        pi,
        `${NVM}/bin/pi`,
        `${NVM}/lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js`,
      ),
    ).toEqual({ kind: "npm", prefix: NVM });
    expect(
      detect(
        pi,
        "/opt/homebrew/bin/pi",
        "/opt/homebrew/Cellar/pi-coding-agent/1.10.0/libexec/lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js",
      ),
    ).toMatchObject({ kind: "homebrew", name: "pi-coding-agent" });
    expect(
      detect(pi, "/opt/homebrew/bin/pi", "/opt/homebrew/Cellar/pi-coding-agent/1.10.0/bin/pi"),
    ).toMatchObject({ kind: "homebrew", name: "pi-coding-agent" });
  });
  it("asks pi.dev for the latest version", async () => {
    await expect(
      piLatest(
        context,
        respond('{"ok":true,"version":"1.11.0","packageName":"@earendil-works/pi-coding-agent"}'),
      ),
    ).resolves.toBe("1.11.0");
  });
});

describe("omp", () => {
  it("upgrades the standalone binary with the entry folder first on PATH", () => {
    expect(detect(omp, `${HOME}/.local/bin/omp`)).toEqual({ kind: "native" });
    expect(plan(omp, `${HOME}/.local/bin/omp`)).toMatchObject({
      args: ["update"],
      env: { PATH: `${HOME}/.local/bin:/usr/bin:/bin` },
      display: `${HOME}/.local/bin/omp update`,
    });
  });
  it("leaves Tern, npm and bun copies to omp itself", () => {
    const tern = `${HOME}/Library/Application Support/Tern/omp/19.8.10/omp`;
    expect(detect(omp, tern)).toEqual({ kind: "manual", suggestion: "omp update" });
    expect(
      detect(
        omp,
        `${NVM}/bin/omp`,
        `${NVM}/lib/node_modules/@oh-my-pi/pi-coding-agent/dist/cli.js`,
      ),
    ).toEqual({ kind: "manual", suggestion: "omp update" });
    expect(detect(omp, `${HOME}/.bun/bin/omp`)).toEqual({
      kind: "manual",
      suggestion: "omp update",
    });
  });
  it("reads the latest stable build", async () => {
    if (process.platform !== "darwin" && process.platform !== "linux") return;
    await expect(
      ompLatest(context, respond('{"build":{"version":"19.8.14","channel":"stable"}}')),
    ).resolves.toBe("19.8.14");
  });
});

describe("opencode", () => {
  it("runs `opencode upgrade` only for the curl install in ~/.opencode/bin", () => {
    expect(detect(opencode, `${HOME}/.opencode/bin/opencode`)).toEqual({ kind: "native" });
    expect(plan(opencode, `${HOME}/.opencode/bin/opencode`)?.args).toEqual(["upgrade"]);
    expect(detect(opencode, "/usr/local/bin/opencode")).toEqual({
      kind: "manual",
      suggestion: "opencode upgrade",
    });
  });
  it("has only verified the 2.x upgrade", () => {
    expect(opencode.native!.supports!("2.6.0")).toBe(true);
    expect(opencode.native!.supports!("1.19.5")).toBe(false);
    expect(opencode.native!.supports!(null)).toBe(false);
  });
  it("leaves the 1.x npm package (opencode-ai) to the user", () => {
    expect(
      detect(opencode, `${NVM}/bin/opencode`, `${NVM}/lib/node_modules/opencode-ai/bin/opencode`),
    ).toEqual({ kind: "manual", suggestion: "opencode upgrade" });
    expect(
      detect(
        opencode,
        `${NVM}/bin/opencode`,
        `${NVM}/lib/node_modules/@opencode/cli/bin/opencode.exe`,
      ),
    ).toEqual({ kind: "npm", prefix: NVM });
  });
  it("reads the latest version from the update API", async () => {
    await expect(
      opencodeLatest(context, respond('{"name":"cli","distribution":"npm","version":"2.6.7"}')),
    ).resolves.toBe("2.6.7");
  });
});

describe("Grok Build", () => {
  const unified = `${HOME}/.grok/downloads/agent-host-2.0.25-macos-aarch64`;
  it("recognises both release lines under ~/.grok/downloads and reads the version off the file", () => {
    expect(detect(grok, `${HOME}/.local/bin/grok`, unified)).toEqual({ kind: "native" });
    expect(installedVersionFromFiles(grok, unified)).toBe("2.0.25");
    const stock = `${HOME}/.grok/downloads/grok-1.0.116-macos-aarch64`;
    expect(detect(grok, `${HOME}/.grok/bin/grok`, stock)).toEqual({ kind: "native" });
    expect(installedVersionFromFiles(grok, stock)).toBe("1.0.116");
    expect(installedVersionFromFiles(grok, `${HOME}/.grok/downloads/grok-macos-aarch64`)).toBe(
      null,
    );
  });
  it("leaves npm and the cask to npm and brew", () => {
    expect(
      detect(grok, `${NVM}/bin/grok`, `${NVM}/lib/node_modules/@xai-official/grok/bin/grok.js`),
    ).toEqual({ kind: "npm", prefix: NVM });
    expect(
      detect(grok, "/opt/homebrew/bin/grok", "/opt/homebrew/Caskroom/grok-build/2.0.25/grok"),
    ).toMatchObject({ kind: "homebrew", cask: true, name: "grok-build" });
  });
  it("asks grok itself for the latest version on its line", async () => {
    const calls: string[][] = [];
    await expect(
      grokLatest({ env: {}, command: "/g" }, async (command, args) => {
        calls.push([command, ...args]);
        return '{"currentVersion":"2.0.21","latestVersion":"2.0.25","updateAvailable":true}\n';
      }),
    ).resolves.toBe("2.0.25");
    expect(calls).toEqual([["/g", "update", "--check", "--json"]]);
    await expect(grokLatest({ env: {}, command: "/g" }, async () => "nope")).rejects.toThrow();
  });
});

describe("Antigravity, Kiro, fx", () => {
  it("recognises the official single-file installs", () => {
    expect(detect(agy, `${HOME}/.local/bin/agy`)).toEqual({ kind: "native" });
    expect(plan(agy, `${HOME}/.local/bin/agy`)?.args).toEqual(["update"]);
    expect(detect(kiro, `${HOME}/.local/bin/kiro-cli`)).toEqual({ kind: "native" });
    expect(plan(kiro, `${HOME}/.local/bin/kiro-cli`)?.args).toEqual(["update"]);
    expect(detect(fx, `${HOME}/.local/bin/fx`)).toEqual({ kind: "native" });
    expect(plan(fx, `${HOME}/.local/bin/fx`)?.args).toEqual(["upgrade", "--json"]);
  });
  it("uses brew for the official casks, and never touches the other tool called fx", () => {
    expect(
      detect(
        agy,
        "/opt/homebrew/bin/agy",
        "/opt/homebrew/Caskroom/antigravity-cli/1.6.4,123/antigravity",
      ),
    ).toMatchObject({ kind: "homebrew", name: "antigravity-cli" });
    expect(
      detect(
        kiro,
        "/opt/homebrew/bin/kiro-cli",
        "/opt/homebrew/Caskroom/kiro-cli/3.14.0/kirocli/bin/kiro-cli",
      ),
    ).toMatchObject({ kind: "homebrew", name: "kiro-cli" });
    expect(detect(fx, "/opt/homebrew/bin/fx", "/opt/homebrew/Cellar/fx/40.0.2/bin/fx")).toEqual({
      kind: "manual",
    });
  });
  it("reads the latest version from each release endpoint", async () => {
    await expect(fxLatest(context, respond("v0.0.21\n"))).resolves.toBe("0.0.21");
    await expect(fxLatest(context, respond("<html>"))).rejects.toThrow();
    expect(fx.parseVersion!("0.0.21-4a9d0f8 (dev)")).toBe("0.0.21");
  });
});

describe("Devin", () => {
  const real = `${HOME}/.local/share/devin/cli/_versions/3000.17.27/bin/devin`;
  it("updates in-process and reads the version off the version folder", () => {
    expect(detect(devin, `${HOME}/.local/bin/devin`, real)).toEqual({ kind: "native" });
    expect(installedVersionFromFiles(devin, real)).toBe("3000.17.27");
    expect(plan(devin, `${HOME}/.local/bin/devin`, real)?.args).toEqual([
      "update",
      "--process-model",
      "in-process",
    ]);
  });
  it("leaves the npm package to npm", () => {
    expect(
      detect(
        devin,
        `${NVM}/bin/devin`,
        `${NVM}/lib/node_modules/devin/node_modules/devin-darwin-arm64/_versions/3000.17.27/bin/devin`,
      ),
    ).toEqual({ kind: "npm", prefix: NVM });
  });
  it("reads the manifest", async () => {
    await expect(
      devinLatest(context, respond('{"version":"3000.18.2","platforms":{}}')),
    ).resolves.toBe("3000.18.2");
  });
});

describe("npm-only and suggestion-only providers", () => {
  it("upgrades Command Code with npm, and suggests its own command otherwise", () => {
    expect(
      detect(cmd, `${NVM}/bin/cmd`, `${NVM}/lib/node_modules/command-code/dist/index.mjs`),
    ).toEqual({ kind: "npm", prefix: NVM });
    expect(detect(cmd, "/usr/local/bin/cmd")).toEqual({
      kind: "manual",
      suggestion: "cmd update",
    });
  });
  it("never runs Hermes' update, only suggests it", () => {
    expect(detect(hermes, `${HOME}/.local/bin/hermes`)).toEqual({
      kind: "manual",
      suggestion: "hermes update",
    });
  });
});

describe("outputTail", () => {
  it("drops terminal control codes and keeps the last frame of a progress line", () => {
    expect(
      outputTail(
        "\u001b[?2004l\rDownloading: 10%\rDownloading: 73%\n \u001b[32m✓\u001b[0m Updated to version 3000.18.2\n",
      ),
    ).toBe("Downloading: 73% | ✓ Updated to version 3000.18.2");
  });
});
