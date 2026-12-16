import type { BrowserHostItem } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { BrowserHostError, createBrowserHosts } from "./hosts.ts";

const call = (
  hosts: ReturnType<typeof createBrowserHosts>,
  threadId = "t1",
  needs?: ["screenshot"],
) =>
  hosts.call({
    threadId,
    op: "snapshot",
    policy: "local",
    ...(needs === undefined ? {} : { needs }),
  });

describe("browser hosts", () => {
  it("fails clearly when no host is open", async () => {
    await expect(call(createBrowserHosts())).rejects.toThrow(/open the zulv desktop app/);
  });

  it("routes to the most recently active capable host and resolves with its answer", async () => {
    let clock = 0;
    const hosts = createBrowserHosts({ now: () => clock });
    const sentA: BrowserHostItem[] = [];
    const sentB: BrowserHostItem[] = [];
    const a = hosts.register(["screenshot", "input"], (item) => sentA.push(item));
    clock = 5;
    const b = hosts.register(["input"], (item) => sentB.push(item));

    const plain = call(hosts);
    await Promise.resolve();
    await Promise.resolve();
    expect(sentB).toHaveLength(1);
    expect(sentB[0]).toMatchObject({
      kind: "browserCommand",
      threadId: "t1",
      op: "snapshot",
      policy: "local",
    });
    expect(hosts.respond(a.id, sentB[0]!.requestId, { result: 1 })).toBe(false);
    expect(hosts.respond(b.id, sentB[0]!.requestId, { result: { ok: true } })).toBe(true);
    await expect(plain).resolves.toEqual({ ok: true });

    const shot = call(hosts, "t2", ["screenshot"]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sentA).toHaveLength(1);
    hosts.respond(a.id, sentA[0]!.requestId, { error: "Unknown ref." });
    await expect(shot).rejects.toThrow("Unknown ref.");
  });

  it("runs one thread's commands one at a time", async () => {
    const hosts = createBrowserHosts();
    const sent: BrowserHostItem[] = [];
    const host = hosts.register(["input"], (item) => sent.push(item));
    const first = call(hosts);
    const second = call(hosts);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent).toHaveLength(1);
    hosts.respond(host.id, sent[0]!.requestId, { result: "a" });
    await expect(first).resolves.toBe("a");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent).toHaveLength(2);
    hosts.respond(host.id, sent[1]!.requestId, { result: "b" });
    await expect(second).resolves.toBe("b");
  });

  it("times out, and fails pending commands when the host goes away", async () => {
    const hosts = createBrowserHosts({ timeoutMs: 20 });
    const host = hosts.register(["input"], () => {});
    await expect(call(hosts)).rejects.toThrow(/did not respond/);
    const pending = call(hosts, "t3");
    await new Promise((resolve) => setTimeout(resolve, 0));
    host.unregister();
    await expect(pending).rejects.toBeInstanceOf(BrowserHostError);
    expect(hosts.count()).toBe(0);
  });

  it("keeps sending a thread's commands to the host that served it", async () => {
    let clock = 0;
    const hosts = createBrowserHosts({ now: () => clock });
    const sentA: BrowserHostItem[] = [];
    const sentB: BrowserHostItem[] = [];
    const a = hosts.register([], (item) => sentA.push(item));
    const first = call(hosts);
    await new Promise((resolve) => setTimeout(resolve, 0));
    hosts.respond(a.id, sentA[0]!.requestId, { result: 1 });
    await first;
    clock = 10;
    hosts.register([], (item) => sentB.push(item));
    void call(hosts);
    void call(hosts, "other");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sentA).toHaveLength(2);
    expect(sentB.map((item) => item.threadId)).toEqual(["other"]);
  });
});
