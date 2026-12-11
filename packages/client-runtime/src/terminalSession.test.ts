import { describe, expect, it } from "vite-plus/test";
import { applyTerminalItem, chunkInput } from "./terminalSession.ts";

describe("applyTerminalItem", () => {
  it("replaces everything with a snapshot and moves the cursor to its offset", () => {
    expect(applyTerminalItem(5, { kind: "snapshot", offset: 12, data: "hello" })).toEqual({
      offset: 12,
      reset: "hello",
    });
  });

  it("appends output that continues exactly where we are", () => {
    expect(applyTerminalItem(5, { kind: "output", offset: 5, data: "abc" })).toEqual({
      offset: 8,
      data: "abc",
    });
  });

  it("drops output we have already consumed", () => {
    expect(applyTerminalItem(8, { kind: "output", offset: 5, data: "abc" })).toEqual({ offset: 8 });
  });

  it("keeps only the new tail of an overlapping chunk", () => {
    expect(applyTerminalItem(7, { kind: "output", offset: 5, data: "abcd" })).toEqual({
      offset: 9,
      data: "cd",
    });
  });

  it("leaves the cursor alone on exit", () => {
    expect(applyTerminalItem(7, { kind: "exit", exitCode: 0, signal: null })).toEqual({
      offset: 7,
    });
  });
});

describe("chunkInput", () => {
  it("leaves small input alone", () => {
    expect(chunkInput("ls\n", 8)).toEqual(["ls\n"]);
  });
  it("splits large input in order without losing anything", () => {
    const data = "abcdefghij";
    const chunks = chunkInput(data, 4);
    expect(chunks).toEqual(["abcd", "efgh", "ij"]);
    expect(chunks.join("")).toBe(data);
  });
  it("never cuts a surrogate pair in half", () => {
    const data = "abc😀def";
    const chunks = chunkInput(data, 4);
    expect(chunks.join("")).toBe(data);
    for (const chunk of chunks) expect(chunk).not.toMatch(/[\ud800-\udbff]$/);
  });
});
