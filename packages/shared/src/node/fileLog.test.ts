import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { createFileLog, formatLine, redact, teeConsole } from "./fileLog.ts";

const dir = () => mkdtempSync(join(tmpdir(), "zulv-log-"));
const at = new Date("2026-01-02T03:04:05.000Z");

describe("redact", () => {
  it("hides owner tokens, pairing codes and bearer credentials", () => {
    expect(redact("open: http://127.0.0.1:1/#token=abc123")).toBe(
      "open: http://127.0.0.1:1/#token=[redacted]",
    );
    expect(redact("http://x/#pair=zzz&a=1")).toBe("http://x/#pair=[redacted]&a=1");
    expect(redact("Authorization: Bearer secret.value")).toBe("Authorization: Bearer [redacted]");
    expect(redact("nothing to hide")).toBe("nothing to hide");
  });
});

describe("formatLine", () => {
  it("prefixes time and level, formats errors with their stack and indents continuation lines", () => {
    const line = formatLine("error", ["failed", new Error("boom")], at);
    expect(line).toMatch(/^2026-01-02T03:04:05\.000Z ERROR failed Error: boom\n {4}\s*at /);
    expect(line.endsWith("\n")).toBe(true);
  });
});

describe("createFileLog", () => {
  it("creates the directory and appends lines", () => {
    const log = createFileLog({ dir: join(dir(), "nested"), name: "a.log", now: () => at });
    log.write("info", "one");
    log.write("warn", "two", 2);
    expect(readFileSync(log.path, "utf8")).toBe(
      "2026-01-02T03:04:05.000Z INFO  one\n2026-01-02T03:04:05.000Z WARN  two 2\n",
    );
  });

  it("rotates past maxBytes and keeps only `keep` files", () => {
    const root = dir();
    const log = createFileLog({ dir: root, name: "r.log", maxBytes: 100, keep: 3, now: () => at });
    for (let index = 0; index < 20; index++) log.write("info", `line ${index} ${"x".repeat(30)}`);
    expect(existsSync(join(root, "r.log"))).toBe(true);
    expect(existsSync(join(root, "r.log.1"))).toBe(true);
    expect(existsSync(join(root, "r.log.2"))).toBe(true);
    expect(existsSync(join(root, "r.log.3"))).toBe(false);
    expect(readFileSync(log.path, "utf8")).toContain("line 19");
  });

  it("never throws when the directory cannot be written", () => {
    const log = createFileLog({ dir: "/dev/null/nope", name: "x.log" });
    expect(() => log.write("error", "still fine")).not.toThrow();
  });
});

describe("teeConsole", () => {
  it("keeps the original output and mirrors it to the file, redacted", () => {
    const seen: unknown[][] = [];
    const fake = {
      log: (...args: unknown[]) => seen.push(args),
      info: () => {},
      warn: () => {},
      error: () => {},
    } as unknown as Console;
    const log = createFileLog({ dir: dir(), name: "c.log", now: () => at });
    teeConsole(log, fake);
    fake.log("open: http://h/#token=secret");
    expect(seen).toEqual([["open: http://h/#token=secret"]]);
    expect(readFileSync(log.path, "utf8")).toBe(
      "2026-01-02T03:04:05.000Z INFO  open: http://h/#token=[redacted]\n",
    );
  });
});
