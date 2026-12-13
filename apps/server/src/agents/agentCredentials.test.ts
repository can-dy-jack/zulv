import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  credentialVerdict,
  expandCredentialPath,
  hasStoredCredential,
  storedValueOf,
} from "./agentCredentials.ts";

const home = mkdtempSync(join(tmpdir(), "zulv-cred-home-"));

/** 写一份凭据文件,内容按 dsh 的形状(顶层 `version` / `refs` / `records`)。 */
function credentialFile(lines: ReadonlyArray<string>): string {
  const dir = mkdtempSync(join(tmpdir(), "zulv-cred-"));
  const file = join(dir, ".credentials.yaml");
  writeFileSync(
    file,
    ["version: 1", "refs:", ...lines, "records:", "  other/thing:", "    kind: device"].join("\n"),
  );
  return file;
}

describe("expandCredentialPath", () => {
  it("expands ~ and ${VAR} from the launch environment", () => {
    expect(expandCredentialPath("~/.dsh/.credentials.yaml", {}, home)).toBe(
      join(home, ".dsh/.credentials.yaml"),
    );
    expect(expandCredentialPath("~", {}, home)).toBe(home);
    expect(expandCredentialPath("${DSH_HOME}/.credentials.yaml", { DSH_HOME: "/opt/dsh" })).toBe(
      "/opt/dsh/.credentials.yaml",
    );
    expect(expandCredentialPath("/opt/$DSH_HOME/x", { DSH_HOME: "dsh" })).toBe("/opt/dsh/x");
  });

  it("uses the default when the variable is unset or empty, and leaves unknown ones empty", () => {
    expect(expandCredentialPath("${DSH_HOME:-~/.dsh}/c.yaml", {}, home)).toBe(
      join(home, ".dsh/c.yaml"),
    );
    expect(expandCredentialPath("${DSH_HOME:-~/.dsh}/c.yaml", { DSH_HOME: "" }, home)).toBe(
      join(home, ".dsh/c.yaml"),
    );
    expect(expandCredentialPath("${MISSING}/c.yaml", {})).toBe("/c.yaml");
  });
});

describe("storedValueOf", () => {
  it("reads a single-line scalar and ignores empty, null and ~", () => {
    const text = ["refs:", "  DEEPSEEK_API_KEY: sk-abc", '  OTHER: ""', "  GONE: ~"].join("\n");
    expect(storedValueOf(text, "DEEPSEEK_API_KEY")).toBe("sk-abc");
    expect(storedValueOf(text, "OTHER")).toBeNull();
    expect(storedValueOf(text, "GONE")).toBeNull();
    expect(storedValueOf(text, "NOT_THERE")).toBeNull();
    expect(storedValueOf('refs:\n  QUOTED: "sk-quoted"', "QUOTED")).toBe("sk-quoted");
  });

  it("only matches the whole key, not a longer name", () => {
    expect(storedValueOf("  DEEPSEEK_API_KEY_BACKUP: sk-x", "DEEPSEEK_API_KEY")).toBeNull();
  });
});

describe("hasStoredCredential", () => {
  const check = {
    env: ["DEEPSEEK_API_KEY"],
    file: "${DSH_HOME:-~/.dsh}/.credentials.yaml",
    keys: ["DEEPSEEK_API_KEY"],
  };

  it("accepts the environment variable", () => {
    expect(hasStoredCredential(check, { DEEPSEEK_API_KEY: "sk-env" }, home)).toBe(true);
    expect(hasStoredCredential(check, { DEEPSEEK_API_KEY: "  " }, home)).toBe(false);
  });

  it("accepts a key stored in the agent's own file", () => {
    const file = credentialFile(["  DEEPSEEK_API_KEY: sk-file"]);
    expect(hasStoredCredential({ ...check, file }, {}, home)).toBe(true);
  });

  it("expands DSH_HOME, so a per-instance home is checked instead of the default", () => {
    const dir = mkdtempSync(join(tmpdir(), "zulv-cred-"));
    mkdirSync(join(dir, ".dsh"), { recursive: true });
    writeFileSync(
      join(dir, ".dsh", ".credentials.yaml"),
      "refs:\n  DEEPSEEK_API_KEY: sk-in-instance\n",
    );
    expect(hasStoredCredential(check, { DSH_HOME: join(dir, ".dsh") }, home)).toBe(true);
    expect(hasStoredCredential(check, {}, home)).toBe(false);
  });

  it("treats a missing file or an empty value as no credential", () => {
    expect(hasStoredCredential(check, {}, home)).toBe(false);
    expect(
      hasStoredCredential({ ...check, file: credentialFile(['  DEEPSEEK_API_KEY: ""']) }, {}, home),
    ).toBe(false);
    expect(
      hasStoredCredential(
        { ...check, file: credentialFile(["  OPENROUTER_API_KEY: sk-other"]) },
        {},
        home,
      ),
    ).toBe(false);
  });
});

describe("credentialVerdict", () => {
  const check = {
    env: ["DEEPSEEK_API_KEY"],
    file: "${DSH_HOME:-~/.dsh}/.credentials.yaml",
    keys: ["DEEPSEEK_API_KEY"],
    login: "deepseek-acp --setup",
  };

  it("reports authenticated when a key is there, and unauthenticated with the login command otherwise", () => {
    expect(credentialVerdict(check, { DEEPSEEK_API_KEY: "sk-env" }, home)).toEqual({
      auth: "authenticated",
    });
    expect(credentialVerdict(check, {}, home)).toEqual({
      auth: "unauthenticated",
      message: "The agent is not signed in. Run `deepseek-acp --setup` in a terminal.",
    });
    expect(credentialVerdict(undefined, {}, home)).toBeNull();
  });

  it("does not depend on a process-wide home: ~ follows the home it is given", () => {
    const dir = mkdtempSync(join(tmpdir(), "zulv-cred-"));
    mkdirSync(join(dir, ".dsh"), { recursive: true });
    writeFileSync(join(dir, ".dsh", ".credentials.yaml"), "refs:\n  DEEPSEEK_API_KEY: sk-here\n");
    expect(credentialVerdict(check, {}, dir)).toEqual({ auth: "authenticated" });
  });
});
