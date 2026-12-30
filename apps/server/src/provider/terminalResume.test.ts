import { describe, expect, it } from "vite-plus/test";
import { terminalResumeCommand } from "./terminalResume.ts";

const kiro = { id: "kiro", command: ["kiro-cli", "acp"] };
const droid = { id: "factory-droid", command: ["droid", "exec", "--output-format", "acp-daemon"] };

describe("terminalResumeCommand", () => {
  it("resumes Kiro sessions, including extra instances", () => {
    expect(terminalResumeCommand(kiro, ["kiro-cli", "acp"], "sess_1-a", "darwin")).toBe(
      "kiro-cli chat --resume-id sess_1-a",
    );
    expect(
      terminalResumeCommand({ ...kiro, id: "work", base: "kiro" }, ["kiro-cli"], "s", "linux"),
    ).toBe("kiro-cli chat --resume-id s");
  });

  it("resumes droid with whatever launched it, up to the exec subcommand", () => {
    expect(terminalResumeCommand(droid, droid.command, "a1-b2", "darwin")).toBe(
      "droid --resume a1-b2",
    );
    const npx = ["npx", "-y", "droid@1.42.0", "exec", "--output-format", "acp-daemon"];
    expect(terminalResumeCommand({ id: "x", command: npx }, npx, "s", "darwin")).toBe(
      "npx -y droid@1.42.0 --resume s",
    );
    expect(terminalResumeCommand(droid, ["/a b/droid", "exec"], "s", "win32")).toBe(
      "& '/a b/droid' --resume s",
    );
    expect(terminalResumeCommand(droid, ["droid"], "s", "darwin")).toBeNull();
  });

  it("quotes paths that need it", () => {
    expect(terminalResumeCommand(kiro, ["/a b/it's/kiro-cli"], "s", "darwin")).toBe(
      "'/a b/it'\\''s/kiro-cli' chat --resume-id s",
    );
    expect(terminalResumeCommand(kiro, ["C:\\Program Files\\kiro-cli.exe"], "s", "win32")).toBe(
      "& 'C:\\Program Files\\kiro-cli.exe' chat --resume-id s",
    );
  });

  it("refuses other agents and session ids that are not plain", () => {
    expect(
      terminalResumeCommand({ id: "claude", command: ["claude"] }, ["claude"], "s", "darwin"),
    ).toBeNull();
    expect(terminalResumeCommand(kiro, ["kiro-cli"], "s; rm -rf /", "darwin")).toBeNull();
  });
});
