import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { materializeProfile, removeManagedProfileDir } from "./agentProfile.ts";

const isLink = (path: string) => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink();

describe.runIf(process.platform === "darwin")("Kiro account home", () => {
  let home: string;
  let profilesDir: string;

  const file = (...segments: string[]) => {
    mkdirSync(join(home, ...segments.slice(0, -1)), { recursive: true });
    writeFileSync(join(home, ...segments), segments.at(-1)!);
  };
  const materialize = (shareConfig = true) =>
    materializeProfile(
      "kiro",
      { mode: "managed", shareConfig },
      { agentId: "work", profilesDir, home },
    );

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "kiro-home-"));
    profilesDir = join(home, ".zulv", "profiles");
    file(".gitconfig");
    file(".ssh", "id");
    file("Library", "Keychains", "login");
    file("Library", "Application Support", "Other", "x");
    file("Library", "Application Support", "kiro-cli", "data.sqlite3");
    file("Library", "Application Support", "kiro-cli", "runtime", "bin");
    file(".kiro", "steering", "a.md");
    file(".kiro", "sessions", "s");
    file(".kiro", "settings", "mcp.json");
    file(".kiro", "settings", "cli.json");
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it("links everything except Kiro's credentials and state", () => {
    const env = materialize();
    const dir = join(profilesDir, "work");
    expect(env).toEqual({ HOME: dir, KIRO_HOME: join(dir, ".kiro") });
    for (const linked of [
      [".gitconfig"],
      [".ssh"],
      ["Library", "Keychains"],
      ["Library", "Application Support", "Other"],
      ["Library", "Application Support", "kiro-cli", "runtime"],
      [".kiro", "steering"],
      [".kiro", "settings", "mcp.json"],
    ])
      expect(isLink(join(dir, ...linked)), linked.join("/")).toBe(true);
    for (const absent of [
      [".zulv"],
      ["Library", "Application Support", "kiro-cli", "data.sqlite3"],
      [".kiro", "sessions"],
      [".kiro", "settings", "cli.json"],
    ])
      expect(existsSync(join(dir, ...absent)), absent.join("/")).toBe(false);
  });

  it("follows changes in the real home and the share switch", () => {
    materialize();
    const dir = join(profilesDir, "work");
    rmSync(join(home, ".gitconfig"));
    file(".npmrc");
    materialize(false);
    expect(isLink(join(dir, ".gitconfig"))).toBeUndefined();
    expect(readlinkSync(join(dir, ".npmrc"))).toBe(join(home, ".npmrc"));
    expect(isLink(join(dir, ".kiro", "steering"))).toBeUndefined();
  });

  it("never follows links into the real home when the account is removed", () => {
    materialize();
    removeManagedProfileDir("work", profilesDir);
    expect(existsSync(join(profilesDir, "work"))).toBe(false);
    expect(existsSync(join(home, ".ssh", "id"))).toBe(true);
    expect(
      existsSync(join(home, "Library", "Application Support", "kiro-cli", "runtime", "bin")),
    ).toBe(true);
  });

  it("does nothing when the directory is the real home", () => {
    materializeProfile("kiro", { mode: "custom", path: home }, { agentId: "w", profilesDir, home });
    expect(isLink(join(home, ".gitconfig"))).toBe(false);
  });
});
