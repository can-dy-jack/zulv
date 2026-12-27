import type { ThreadPort } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  createPortWatcher,
  mergePorts,
  parseLsof,
  parseNetstat,
  parseProcNetTcp,
  urlsInOutput,
} from "./ports.ts";

describe("parseLsof", () => {
  it("reads pid, command and listening addresses", () => {
    const output = [
      "p101",
      "cnode",
      "f23",
      "n*:5173",
      "f24",
      "n[::1]:5173",
      "p202",
      "cPython",
      "f3",
      "n127.0.0.1:8000",
      "f4",
      "n127.0.0.1:8000->127.0.0.1:50000",
      "",
    ].join("\n");
    expect(parseLsof(output)).toEqual([
      { pid: 101, process: "node", host: "*", port: 5173 },
      { pid: 101, process: "node", host: "::1", port: 5173 },
      { pid: 202, process: "Python", host: "127.0.0.1", port: 8000 },
    ]);
  });
});

describe("parseProcNetTcp", () => {
  it("decodes LISTEN rows of tcp and tcp6", () => {
    const tcp = [
      "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
      "   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 12345 1 0000000000000000 100 0 0 10 0",
      "   1: 00000000:1435 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 222 1 0000000000000000 100 0 0 10 0",
      "   2: 0100007F:1F90 0100007F:C350 01 00000000:00000000 00:00000000 00000000  1000        0 999 1 0000000000000000 100 0 0 10 0",
    ].join("\n");
    expect(parseProcNetTcp(tcp)).toEqual([
      { inode: "12345", host: "127.0.0.1", port: 8080 },
      { inode: "222", host: "0.0.0.0", port: 5173 },
    ]);
    const tcp6 = [
      "  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
      "   0: 00000000000000000000000001000000:1435 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 333 1 0000000000000000 100 0 0 10 0",
      "   1: 00000000000000000000000000000000:0BB8 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 444 1 0000000000000000 100 0 0 10 0",
    ].join("\n");
    expect(parseProcNetTcp(tcp6)).toEqual([
      { inode: "333", host: "::1", port: 5173 },
      { inode: "444", host: "::", port: 3000 },
    ]);
  });
});

describe("parseNetstat", () => {
  it("keeps listening TCP rows", () => {
    const output = [
      "Active Connections",
      "",
      "  Proto  Local Address          Foreign Address        State           PID",
      "  TCP    0.0.0.0:5173           0.0.0.0:0              LISTENING       4242",
      "  TCP    [::1]:3000             [::]:0                 LISTENING       77",
      "  TCP    127.0.0.1:5173         127.0.0.1:50000        ESTABLISHED     4242",
    ].join("\r\n");
    expect(parseNetstat(output)).toEqual([
      { pid: 4242, process: null, host: "0.0.0.0", port: 5173 },
      { pid: 77, process: null, host: "::1", port: 3000 },
    ]);
  });

  it("does not depend on the translated state column, and skips UDP", () => {
    // 德语、意大利语的 Windows:状态是 ABHÖREN、IN ASCOLTO(两个词),PID 仍在最后一栏
    const output = [
      "Aktive Verbindungen",
      "",
      "  Proto  Lokale Adresse         Remoteadresse          Status           PID",
      "  TCP    0.0.0.0:135            0.0.0.0:0              ABHÖREN         1004",
      "  TCP    127.0.0.1:3000         0.0.0.0:0              IN ASCOLTO      88",
      "  TCP    127.0.0.1:3000         127.0.0.1:51000        HERGESTELLT     88",
      "  UDP    0.0.0.0:5353           *:*                                    900",
    ].join("\r\n");
    expect(parseNetstat(output)).toEqual([
      { pid: 1004, process: null, host: "0.0.0.0", port: 135 },
      { pid: 88, process: null, host: "127.0.0.1", port: 3000 },
    ]);
  });
});

describe("urlsInOutput", () => {
  it("finds local addresses through color codes, last one per port wins", () => {
    const vite =
      "  \u001b[32m➜\u001b[39m  \u001b[1mLocal\u001b[22m:   \u001b[36mhttp://localhost:\u001b[1m5173\u001b[22m/\u001b[39m\r\n";
    const text = `${vite}Serving on http://0.0.0.0:8000/docs.\nlater http://127.0.0.1:8000/api, http://example.com:80/`;
    expect(urlsInOutput(text)).toEqual([
      { url: "http://localhost:5173/", host: "localhost", port: 5173 },
      { url: "http://127.0.0.1:8000/api", host: "127.0.0.1", port: 8000 },
    ]);
  });
});

describe("mergePorts", () => {
  it("prefers the loopback entry, uses output paths, and only trusts output for listening ports", () => {
    const firstSeen = new Map<number, number>([[9999, 1]]);
    const ports = mergePorts({
      sockets: [
        { pid: 1, process: "node", host: "192.168.1.5", port: 5173 },
        { pid: 1, process: "node", host: "::1", port: 5173 },
        { pid: 2, process: "python3", host: "*", port: 8000 },
      ],
      outputUrls: [
        { url: "http://localhost:8000/docs", host: "localhost", port: 8000 },
        { url: "http://localhost:4000/", host: "localhost", port: 4000 },
        { url: "http://localhost:4001/", host: "localhost", port: 4001 },
      ],
      listening: new Set([5173, 8000, 4000]),
      firstSeen,
      now: 50,
    });
    expect(ports).toEqual<ThreadPort[]>([
      {
        port: 4000,
        host: "localhost",
        pid: null,
        process: null,
        url: "http://localhost:4000/",
        firstSeenAt: 50,
      },
      {
        port: 5173,
        host: "::1",
        pid: 1,
        process: "node",
        url: "http://localhost:5173/",
        firstSeenAt: 50,
      },
      {
        port: 8000,
        host: "*",
        pid: 2,
        process: "python3",
        url: "http://localhost:8000/docs",
        firstSeenAt: 50,
      },
    ]);
    expect([...firstSeen.keys()].sort((a, b) => a - b)).toEqual([4000, 5173, 8000]);
  });

  it("trusts output addresses when listening ports are unknown", () => {
    const ports = mergePorts({
      sockets: [],
      outputUrls: [{ url: "http://localhost:3000/", host: "localhost", port: 3000 }],
      listening: null,
      firstSeen: new Map(),
      now: 1,
    });
    expect(ports.map((port) => port.port)).toEqual([3000]);
  });
});

describe("createPortWatcher", () => {
  it("reports the thread's descendants' ports, skips the agent's own sockets, and pushes only changes", async () => {
    let lsof = [
      "p11",
      "cnode",
      "f1",
      "n*:5173",
      "p5",
      "cagent",
      "f1",
      "n127.0.0.1:40000",
      "p99",
      "cother",
      "f1",
      "n*:6000",
    ].join("\n");
    const watcher = createPortWatcher({
      platform: "darwin",
      terminals: () => [{ pid: 10, output: "" }],
      agentPid: () => 5,
      run: async (command) =>
        command === "ps" ? [" 10 1", " 11 10", "  5 1", "  6 5", " 99 1"].join("\n") : lsof,
      now: () => 7,
    });
    const pushes: ThreadPort[][] = [];
    const off = watcher.subscribe("t1", (ports) => pushes.push(ports));
    await watcher.scan();
    await watcher.scan();
    expect(pushes.map((ports) => ports.map((port) => port.port))).toEqual([[5173]]);
    lsof = ["p6", "cvite", "f1", "n[::1]:5174"].join("\n");
    await watcher.scan();
    expect(pushes.at(-1)).toEqual([
      {
        port: 5174,
        host: "::1",
        pid: 6,
        process: "vite",
        url: "http://localhost:5174/",
        firstSeenAt: 7,
      },
    ]);
    off();
    watcher.close();
  });

  it("falls back to terminal output when the platform tools fail", async () => {
    const watcher = createPortWatcher({
      platform: "darwin",
      terminals: () => [{ pid: 10, output: "ready on http://localhost:3000" }],
      agentPid: () => null,
      run: async () => {
        throw new Error("missing");
      },
    });
    const pushes: ThreadPort[][] = [];
    watcher.subscribe("t1", (ports) => pushes.push(ports));
    await watcher.scan();
    expect(pushes.at(-1)?.map((port) => port.url)).toEqual(["http://localhost:3000/"]);
    watcher.close();
  });
});
