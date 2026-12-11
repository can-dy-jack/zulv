import type { TerminalInfo, TerminalStreamItem } from "@zulv/contracts";
import { ConnectionLost, type Connection, type SubscriptionStatus } from "./connection.ts";

export interface TerminalHandlers {
  /** 快照:清屏后写入 data(第一次订阅,或断线太久、服务端已经裁掉了中间的输出)。 */
  readonly onReset: (data: string) => void;
  readonly onData: (data: string) => void;
  readonly onExit: (info: { exitCode: number | null; signal: number | null }) => void;
  /** 前台进程变了:正在跑的命令名,shell 自己在前台时为 null。 */
  readonly onActivity?: (label: string | null) => void;
  /** 订阅状态;失败时 error 是原因(例如终端已经不存在)。 */
  readonly onStatus?: (status: SubscriptionStatus, error?: string) => void;
}

/**
 * 把输出流变成"已消费到的偏移":重复的(断线重连时补发的重叠部分)去掉,
 * 快照则整体替换。纯函数,方便测试。
 */
export function applyTerminalItem(
  offset: number,
  item: TerminalStreamItem,
): { offset: number; reset?: string; data?: string } {
  if (item.kind === "snapshot") return { offset: item.offset, reset: item.data };
  if (item.kind === "exit" || item.kind === "activity") return { offset };
  const end = item.offset + item.data.length;
  if (end <= offset) return { offset }; // 已经收过
  return {
    offset: end,
    data: item.offset < offset ? item.data.slice(offset - item.offset) : item.data,
  };
}

export interface TerminalSession {
  input(data: string): void;
  resize(cols: number, rows: number): void;
  /** 只取消订阅;终端继续在服务端运行,刷新页面后还能接回。 */
  detach(): void;
  /** 结束服务端的终端进程。 */
  kill(): Promise<void>;
}

/** 服务端单次输入的上限是 64K 字符:大段粘贴按这个大小切开,按顺序发(同一条连接上不会乱序)。 */
export const TERMINAL_INPUT_CHUNK = 16 * 1024;

/** 把一段输入切成不超过 `size` 的块;不在 UTF-16 代理对中间切。纯函数,方便测试。 */
export function chunkInput(data: string, size = TERMINAL_INPUT_CHUNK): string[] {
  if (data.length <= size) return [data];
  const chunks: string[] = [];
  let start = 0;
  while (start < data.length) {
    let end = Math.min(start + size, data.length);
    const last = data.charCodeAt(end - 1);
    if (end < data.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
    chunks.push(data.slice(start, end));
    start = end;
  }
  return chunks;
}

/**
 * 打开(或接回)线程里的一个终端并订阅输出;断线重连后从已消费的偏移续传。
 * `terminalId` 不传就是服务端的默认终端。
 * 返回的会话上 `input` 在断线时静默丢弃:终端是实时的,补发过期的按键没有意义。
 */
export async function attachTerminal(
  connection: Connection,
  threadId: string,
  size: { cols: number; rows: number },
  handlers: TerminalHandlers,
  terminalId?: string,
): Promise<{ info: TerminalInfo; session: TerminalSession }> {
  const target = terminalId === undefined ? { threadId } : { threadId, terminalId };
  const info = await connection.request("openTerminal", { ...target, ...size });
  let offset = 0;
  const detach = connection.subscribe({
    method: "subscribeTerminal",
    params: () => (offset > 0 ? { ...target, afterOffset: offset } : target),
    onItem: (raw) => {
      const item = raw as TerminalStreamItem;
      if (item.kind === "exit") return handlers.onExit(item);
      if (item.kind === "activity") return handlers.onActivity?.(item.label);
      const next = applyTerminalItem(offset, item);
      offset = next.offset;
      if (next.reset !== undefined) handlers.onReset(next.reset);
      else if (next.data !== undefined) handlers.onData(next.data);
    },
    onStatus: (status, error) => handlers.onStatus?.(status, error?.message),
  });
  const quiet = (promise: Promise<unknown>) =>
    promise.catch((error: unknown) => {
      if (!(error instanceof ConnectionLost)) console.error("terminal request failed", error);
    });
  return {
    info,
    session: {
      input: (data) => {
        for (const chunk of chunkInput(data))
          void quiet(connection.request("terminalInput", { ...target, data: chunk }));
      },
      resize: (cols, rows) =>
        void quiet(connection.request("terminalResize", { ...target, cols, rows })),
      detach,
      kill: async () => {
        detach();
        await connection.request("closeTerminal", target);
      },
    },
  };
}
