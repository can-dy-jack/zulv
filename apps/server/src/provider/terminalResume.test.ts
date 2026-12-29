import { describe, expect, it } from "vite-plus/test";
import { terminalResumeCommand } from "./terminalResume.ts";

const kiro = { id: "kiro" };

describe("terminalResumeCommand", () => {
  it("resumes Kiro sessions, including extra instances", () => {
    expect(terminalResumeCommand(kiro, "kiro-cli", "sess_1-a", "darwin")).toBe(
      "kiro-cli chat --resume-id sess_1-a",
    );
    expect(terminalResumeCommand({ id: "work", base: "kiro" }, "kiro-cli", "s", "linux")).toBe(
      "kiro-cli chat --resume-id s",
    );
  });

  it("quotes paths that need it", () => {
    expect(terminalResumeCommand(kiro, "/a b/it's/kiro-cli", "s", "darwin")).toBe(
      "'/a b/it'\\''s/kiro-cli' chat --resume-id s",
    );
    expect(terminalResumeCommand(kiro, "C:\\Program Files\\kiro-cli.exe", "s", "win32")).toBe(
      "& 'C:\\Program Files\\kiro-cli.exe' chat --resume-id s",
    );
  });

  it("refuses other agents and session ids that are not plain", () => {
    expect(terminalResumeCommand({ id: "claude" }, "claude", "s", "darwin")).toBeNull();
    expect(terminalResumeCommand(kiro, "kiro-cli", "s; rm -rf /", "darwin")).toBeNull();
  });
});
