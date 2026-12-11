import type { TerminalStreamItem } from "@zulv/contracts";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { tempDir } from "../../test/helpers.ts";
import { createTerminals, foregroundLabel, type Terminals } from "./terminals.ts";

const made: Terminals[] = [];
afterEach(() => {
  for (const t of made.splice(0)) t.closeAll();
});

function make(options: Parameters<typeof createTerminals>[0] = {}) {
  const terminals = createTerminals({ shell: "/bin/sh", shellArgs: [], ...options });
  made.push(terminals);
  return terminals;
}

/** 订阅并收集;`until` 靠订阅回调驱动,不轮询。 */
function watch(terminals: Terminals, threadId: string, afterOffset?: number, terminalId?: string) {
  const items: TerminalStreamItem[] = [];
  const waiters = new Set<() => void>();
  const off = terminals.subscribe(
    threadId,
    afterOffset,
    (item) => {
      items.push(item);
      for (const w of [...waiters]) w();
    },
    terminalId,
  );
  if (off === null) throw new Error("no terminal");
  const text = () =>
    items.map((i) => (i.kind === "exit" || i.kind === "activity" ? "" : i.data)).join("");
  return {
    items,
    text,
    off,
    until(probe: () => boolean, timeoutMs = 10_000): Promise<void> {
      return new Promise((resolve, reject) => {
        const check = () => {
          if (!probe()) return;
          waiters.delete(check);
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          waiters.delete(check);
          reject(new Error(`timed out; output: ${JSON.stringify(text())}`));
        }, timeoutMs);
        waiters.add(check);
        check();
      });
    },
  };
}

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function untilDead(pid: number, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (isAlive(pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
  return !isAlive(pid);
}

describe("terminals", () => {
  it("runs a shell in the given directory and streams its output", async () => {
    const cwd = tempDir("ade-term-");
    const terminals = make();
    terminals.open({ threadId: "t", cwd, cols: 80, rows: 24 });
    const w = watch(terminals, "t");

    terminals.write("t", "pwd; echo hello-term\n");
    await w.until(() => w.text().includes("hello-term"));

    expect(w.text()).toContain(cwd);
  });

  it("returns the same terminal when opened again", () => {
    const terminals = make();
    const first = terminals.open({ threadId: "t", cwd: tempDir(), cols: 80, rows: 24 });
    const second = terminals.open({ threadId: "t", cwd: tempDir(), cols: 120, rows: 40 });
    expect(second.pid).toBe(first.pid);
    expect(terminals.count()).toBe(1);
  });

  it("applies resize to the pty", async () => {
    const terminals = make();
    terminals.open({ threadId: "t", cwd: tempDir(), cols: 80, rows: 24 });
    const w = watch(terminals, "t");
    terminals.resize("t", 132, 43);

    terminals.write("t", "stty size\n");
    await w.until(() => w.text().includes("43 132"));
    expect(terminals.get("t")).toMatchObject({ cols: 132, rows: 43 });
  });

  it("sends a snapshot first, then output with continuous offsets", async () => {
    const terminals = make();
    terminals.open({ threadId: "t", cwd: tempDir(), cols: 80, rows: 24 });
    const first = watch(terminals, "t");
    terminals.write("t", "echo one\n");
    await first.until(() => first.text().includes("one"));

    const late = watch(terminals, "t");
    expect(late.items[0]).toMatchObject({ kind: "snapshot" });
    terminals.write("t", "echo two\n");
    await late.until(() => late.text().includes("two"));

    // 每个 output 的 offset 正好接在前面所有数据之后
    let end = (late.items[0] as { offset: number }).offset;
    for (const item of late.items.slice(1)) {
      if (item.kind !== "output") continue;
      expect(item.offset).toBe(end);
      end += item.data.length;
    }
    expect(late.text()).toContain("two");
  });

  it("resumes from an offset without repeating anything", async () => {
    const terminals = make();
    terminals.open({ threadId: "t", cwd: tempDir(), cols: 80, rows: 24 });
    const a = watch(terminals, "t");
    // 命令行回显里是 $((40+2)),只有真正的输出才是 42:等输出,而不是等回显
    terminals.write("t", "echo before-$((40+2))\n");
    await a.until(() => a.text().includes("before-42"));
    const cursor = a.items.reduce(
      (end, i) =>
        i.kind === "snapshot" ? i.offset : i.kind === "output" ? i.offset + i.data.length : end,
      0,
    );
    a.off();
    const sentinel = watch(terminals, "t");
    terminals.write("t", "echo while-away-$((40+2))\n");
    await sentinel.until(() => sentinel.text().includes("while-away-42"));

    const b = watch(terminals, "t", cursor);

    expect(b.items.some((i) => i.kind === "snapshot")).toBe(false);
    await b.until(() => b.text().includes("while-away-42"));
    expect(b.text()).not.toContain("before-42");
  });

  it("falls back to a snapshot for a cursor that is too old or ahead of the output", async () => {
    const terminals = make({ maxBuffer: 200 });
    terminals.open({ threadId: "t", cwd: tempDir(), cols: 80, rows: 24 });
    const w = watch(terminals, "t");
    terminals.write("t", "yes x | head -c 3000; echo finished-$((40+2))\n");
    await w.until(() => w.text().includes("finished-42"));

    expect(watch(terminals, "t", 0).items[0]).toMatchObject({ kind: "snapshot" });
    expect(watch(terminals, "t", 10_000_000).items[0]).toMatchObject({ kind: "snapshot" });
    const snapshot = watch(terminals, "t").items[0] as { data: string };
    expect(snapshot.data.length).toBeLessThanOrEqual(200);
  });

  it("reports the exit code, keeps the output, and opens a fresh terminal afterwards", async () => {
    const terminals = make();
    const first = terminals.open({ threadId: "t", cwd: tempDir(), cols: 80, rows: 24 });
    const w = watch(terminals, "t");
    terminals.write("t", "echo bye; exit 3\n");
    await w.until(() => w.items.some((i) => i.kind === "exit"));

    expect(w.items.find((i) => i.kind === "exit")).toMatchObject({ exitCode: 3 });
    expect(terminals.get("t")?.exited).toMatchObject({ exitCode: 3 });
    expect(terminals.count()).toBe(0);
    const late = watch(terminals, "t");
    expect(late.text()).toContain("bye");
    expect(late.items.at(-1)).toMatchObject({ kind: "exit", exitCode: 3 });

    const second = terminals.open({ threadId: "t", cwd: tempDir(), cols: 80, rows: 24 });
    expect(second.pid).not.toBe(first.pid);
    expect(second.exited).toBeNull();
  });

  it("kills the shell and whatever it started when closed", async () => {
    const terminals = make();
    const info = terminals.open({ threadId: "t", cwd: tempDir(), cols: 80, rows: 24 });
    const w = watch(terminals, "t");
    terminals.write("t", "sleep 300 & echo child=$!\nsleep 301\n");
    await w.until(() => /child=\d+/.test(w.text()));
    const child = Number(/child=(\d+)/.exec(w.text())![1]);
    expect(isAlive(child)).toBe(true);

    terminals.close("t");

    expect(await untilDead(info.pid)).toBe(true);
    expect(await untilDead(child)).toBe(true);
    expect(terminals.get("t")).toBeNull();
    expect(terminals.subscribe("t", undefined, () => {})).toBeNull();
  });

  it("closeAll ends every terminal", async () => {
    const terminals = make();
    const a = terminals.open({ threadId: "a", cwd: tempDir(), cols: 80, rows: 24 });
    const b = terminals.open({ threadId: "b", cwd: tempDir(), cols: 80, rows: 24 });
    terminals.closeAll();
    expect(await untilDead(a.pid)).toBe(true);
    expect(await untilDead(b.pid)).toBe(true);
    expect(terminals.count()).toBe(0);
  });

  it("ignores input and resize for unknown or exited terminals", () => {
    const terminals = make();
    expect(() => {
      terminals.write("nope", "x");
      terminals.resize("nope", 10, 10);
      terminals.close("nope");
    }).not.toThrow();
  });

  it("keeps several terminals per thread apart", async () => {
    const terminals = make();
    const one = terminals.open({ threadId: "t", cwd: tempDir(), cols: 80, rows: 24 });
    const two = terminals.open({
      threadId: "t",
      terminalId: "term-2",
      cwd: tempDir(),
      cols: 80,
      rows: 24,
    });
    expect(two.pid).not.toBe(one.pid);
    expect(two.terminalId).toBe("term-2");
    const a = watch(terminals, "t");
    const b = watch(terminals, "t", undefined, "term-2");
    terminals.write("t", "echo only-in-two-$((40+2))\n", "term-2");
    await b.until(() => b.text().includes("only-in-two-42"));
    expect(a.text()).not.toContain("only-in-two-42");
    expect(terminals.list("t").map((info) => info.terminalId)).toEqual(["term-1", "term-2"]);

    terminals.close("t", "term-2");
    expect(await untilDead(two.pid)).toBe(true);
    expect(terminals.list("t").map((info) => info.terminalId)).toEqual(["term-1"]);
    expect(terminals.hasLive("t")).toBe(true);

    terminals.closeThread("t");
    expect(await untilDead(one.pid)).toBe(true);
    expect(terminals.hasLive("t")).toBe(false);
    expect(terminals.list("t")).toEqual([]);
  });

  it("reports the foreground command as the label", async () => {
    const terminals = make();
    terminals.open({ threadId: "t", cwd: tempDir(), cols: 80, rows: 24 });
    const w = watch(terminals, "t");
    expect(w.items.find((i) => i.kind === "activity")).toEqual({ kind: "activity", label: null });
    terminals.write("t", "sleep 30\n");
    await w.until(() => w.items.some((i) => i.kind === "activity" && i.label === "sleep"));
    expect(terminals.get("t")?.label).toBe("sleep");
    terminals.write("t", "\u0003");
    await w.until(() => w.items.at(-1)?.kind === "activity" && terminals.get("t")?.label === null);
  });
});

describe("foregroundLabel", () => {
  it("treats the shell itself as idle", () => {
    expect(foregroundLabel("zsh", "/bin/zsh")).toBeNull();
    expect(foregroundLabel("-zsh", "/bin/zsh")).toBeNull();
    expect(foregroundLabel("bash", "/bin/zsh")).toBeNull();
    expect(foregroundLabel("/opt/homebrew/bin/myshell", "/opt/homebrew/bin/myshell")).toBeNull();
    expect(foregroundLabel(undefined, "/bin/sh")).toBeNull();
  });
  it("names a running command", () => {
    expect(foregroundLabel("vim", "/bin/zsh")).toBe("vim");
    expect(foregroundLabel("/usr/bin/node", "/bin/zsh")).toBe("node");
  });
});
