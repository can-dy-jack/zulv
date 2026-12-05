import { describe, expect, it } from "vite-plus/test";
import { createJsonlFramer } from "./rpc.ts";

describe("createJsonlFramer", () => {
  it("splits on LF and strips a trailing CR", () => {
    const frame = createJsonlFramer();
    expect(frame('{"a":1}\r\n{"b":2}\n').lines).toEqual(['{"a":1}', '{"b":2}']);
  });

  it("joins a record split across chunks and skips empty lines", () => {
    const frame = createJsonlFramer();
    expect(frame('{"a":').lines).toEqual([]);
    expect(frame('1}\n\n{"b"').lines).toEqual(['{"a":1}']);
    expect(frame(":2}\n").lines).toEqual(['{"b":2}']);
  });

  it("does not split on U+2028 / U+2029 inside a JSON string", () => {
    const frame = createJsonlFramer();
    const line = JSON.stringify({ text: "a\u2028b\u2029c" });
    expect(frame(`${line}\n`).lines).toEqual([line]);
  });

  it("drops an oversized record and recovers at the next line", () => {
    const frame = createJsonlFramer(10);
    const result = frame(`${"x".repeat(50)}\n{"ok":1}\n`);
    expect(result.dropped).toBe(1);
    expect(result.lines).toEqual(['{"ok":1}']);
  });

  it("keeps dropping an oversized record that spans chunks", () => {
    const frame = createJsonlFramer(10);
    expect(frame("x".repeat(20)).dropped).toBe(1);
    expect(frame("y".repeat(20))).toEqual({ lines: [], dropped: 0 });
    expect(frame('\n{"ok":1}\n').lines).toEqual(['{"ok":1}']);
  });
});
