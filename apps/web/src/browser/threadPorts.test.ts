import type { ThreadPort } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { freshPorts, portLabel, portOpenIn } from "./threadPorts.ts";

const port = (n: number, url = `http://localhost:${n}/`, host = "*"): ThreadPort => ({
  port: n,
  host,
  pid: null,
  process: null,
  url,
  firstSeenAt: 0,
});

describe("thread ports", () => {
  it("treats the first list as the baseline and reports only newly appeared ports after", () => {
    expect(freshPorts(null, [port(5173)])).toEqual([]);
    expect(freshPorts(new Set([5173]), [port(5173), port(8000)])).toEqual([port(8000)]);
  });

  it("knows when a tab already shows the port", () => {
    expect(portOpenIn(port(5173), ["http://127.0.0.1:5173/about"])).toBe(true);
    expect(portOpenIn(port(5173), ["http://localhost:5174/"])).toBe(false);
    expect(portOpenIn(port(80), ["https://example.com/"])).toBe(false);
    expect(
      portOpenIn(port(3000, "http://192.168.1.5:3000/", "192.168.1.5"), [
        "http://192.168.1.5:3000/",
      ]),
    ).toBe(true);
    expect(portOpenIn(port(3000), ["", "not a url"])).toBe(false);
  });

  it("labels with host, port and path", () => {
    expect(portLabel(port(5173))).toBe("localhost:5173");
    expect(portLabel(port(8000, "http://127.0.0.1:8000/docs"))).toBe("127.0.0.1:8000/docs");
  });
});
