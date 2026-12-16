import type { BrowserHostCapability, BrowserHostItem, BrowserOp } from "@zulv/contracts";
import { randomUUID } from "node:crypto";

/**
 * 内置浏览器的宿主注册表:agent 调用 `browser_*` 工具时,服务端自己不开浏览器,而是把命令交给一个
 * 声明了宿主身份的客户端(桌面版页面,`subscribeBrowserHost`),等它 `respondBrowserCommand` 回结果。
 *
 * - 命令发给上次替这个线程干活的宿主(agent 的标签页在它那里);它不在了或能力不够,再挑最近活跃且能力够的;
 * - 同一个线程的命令串行执行(agent 并发调用也一个个来);
 * - 单条命令 30 秒没回就失败;宿主断开时它手上没回的命令立刻失败。
 * 报错都是英文,原样给 agent 看。
 */

export const BROWSER_COMMAND_TIMEOUT_MS = 30_000;

/** 给 agent 看的错误(工具调用返回 isError)。 */
export class BrowserHostError extends Error {}

interface Host {
  readonly id: string;
  readonly capabilities: ReadonlySet<BrowserHostCapability>;
  readonly send: (item: BrowserHostItem) => void;
  activeAt: number;
}

interface Pending {
  readonly hostId: string;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

export function createBrowserHosts(
  options: { readonly timeoutMs?: number; readonly now?: () => number } = {},
) {
  const timeoutMs = options.timeoutMs ?? BROWSER_COMMAND_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  const hosts = new Map<string, Host>();
  const pending = new Map<string, Pending>();
  /** 线程 → 上次替它干活的宿主(agent 的标签页在那边)。 */
  const sticky = new Map<string, string>();
  /** 每个线程排队的尾巴:新命令接在它后面。 */
  const queues = new Map<string, Promise<unknown>>();
  let order = 0;

  function pick(threadId: string, needs: ReadonlyArray<BrowserHostCapability>): Host {
    const capable = (candidate: Host) => needs.every((need) => candidate.capabilities.has(need));
    const previous = hosts.get(sticky.get(threadId) ?? "");
    if (previous !== undefined && capable(previous)) return previous;
    const candidates = [...hosts.values()].sort((a, b) => b.activeAt - a.activeAt);
    if (candidates.length === 0)
      throw new BrowserHostError(
        "No zulv window is available to host the browser. Ask the user to open the zulv desktop app (the built-in browser only runs there) and try again.",
      );
    const host = candidates.find((candidate) =>
      needs.every((need) => candidate.capabilities.has(need)),
    );
    if (host === undefined)
      throw new BrowserHostError(
        `The open zulv windows cannot do this (needs: ${needs.join(", ")}). Ask the user to open the zulv desktop app.`,
      );
    return host;
  }

  function dispatch(
    threadId: string,
    op: BrowserOp,
    args: Record<string, unknown>,
    policy: BrowserHostItem["policy"],
    needs: ReadonlyArray<BrowserHostCapability>,
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      let host: Host;
      try {
        host = pick(threadId, needs);
      } catch (error) {
        reject(error as Error);
        return;
      }
      const requestId = randomUUID();
      const timer = setTimeout(() => {
        pending.delete(requestId);
        reject(
          new BrowserHostError(
            `The browser did not respond within ${Math.round(timeoutMs / 1000)} seconds.`,
          ),
        );
      }, timeoutMs);
      timer.unref?.();
      pending.set(requestId, {
        hostId: host.id,
        resolve: (value) => {
          sticky.set(threadId, host.id);
          resolve(value);
        },
        reject,
        timer,
      });
      host.send({ kind: "browserCommand", requestId, threadId, op, args, policy });
    });
  }

  return {
    /** 一个连接成了宿主;返回注销函数(断开、取消订阅时调)。 */
    register(
      capabilities: ReadonlyArray<BrowserHostCapability>,
      send: (item: BrowserHostItem) => void,
    ) {
      const id = randomUUID();
      // 同一毫秒注册的也分出先后
      hosts.set(id, {
        id,
        capabilities: new Set(capabilities),
        send,
        activeAt: now() + ++order / 1e6,
      });
      return {
        id,
        unregister(): void {
          hosts.delete(id);
          for (const [threadId, hostId] of sticky) if (hostId === id) sticky.delete(threadId);
          for (const [requestId, entry] of pending) {
            if (entry.hostId !== id) continue;
            pending.delete(requestId);
            clearTimeout(entry.timer);
            entry.reject(new BrowserHostError("The zulv window hosting the browser went away."));
          }
        },
      };
    },

    /** 宿主回结果;不是发给这个宿主的(或已经超时)就忽略,返回 false。 */
    respond(
      hostId: string,
      requestId: string,
      outcome: { result?: unknown; error?: string },
    ): boolean {
      const entry = pending.get(requestId);
      if (entry === undefined || entry.hostId !== hostId) return false;
      pending.delete(requestId);
      clearTimeout(entry.timer);
      const host = hosts.get(hostId);
      if (host !== undefined) host.activeAt = now() + ++order / 1e6;
      if (outcome.error !== undefined) entry.reject(new BrowserHostError(outcome.error));
      else entry.resolve(outcome.result ?? null);
      return true;
    },

    /** 执行一条命令(同一线程串行);失败抛 BrowserHostError。 */
    call(input: {
      readonly threadId: string;
      readonly op: BrowserOp;
      readonly args?: Record<string, unknown>;
      readonly policy: BrowserHostItem["policy"];
      readonly needs?: ReadonlyArray<BrowserHostCapability>;
    }): Promise<unknown> {
      const previous = queues.get(input.threadId) ?? Promise.resolve();
      const next = previous
        .catch(() => {})
        .then(() =>
          dispatch(input.threadId, input.op, input.args ?? {}, input.policy, input.needs ?? []),
        );
      const tail = next.catch(() => {});
      queues.set(input.threadId, tail);
      void tail.then(() => {
        if (queues.get(input.threadId) === tail) queues.delete(input.threadId);
      });
      return next;
    },

    count: (): number => hosts.size,
  };
}

export type BrowserHosts = ReturnType<typeof createBrowserHosts>;
