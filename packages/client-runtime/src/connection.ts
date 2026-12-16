import {
  ClientFrameFromJson,
  ServerFrameFromJson,
  type MessageRef,
  type RpcErrorCode,
  type ServerInfo,
  type RpcMethod,
  type RpcResults,
  type ServerFrame,
} from "@zulv/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** 浏览器 WebSocket 与 `ws` 包共有的最小接口。 */
export interface SocketLike {
  send(data: string): void;
  close(): void;
  addEventListener(type: "open" | "close" | "error", listener: () => void): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
}

export type ConnectionStatus = "connecting" | "open" | "waiting-retry" | "closed";

/** 请求发出时或等待期间连接断了:结果未知,命令的重试靠同一个 commandId 幂等。 */
export class ConnectionLost extends Error {
  override readonly name = "ConnectionLost";
  constructor(message = "Connection lost.") {
    super(message);
  }
}

export class RpcRequestError extends Error {
  override readonly name = "RpcRequestError";
  readonly code: RpcErrorCode;
  /** 服务端给的翻译 key(有就按界面语言显示,没有就显示 message)。 */
  readonly ref: MessageRef | undefined;
  constructor(code: RpcErrorCode, message: string, ref?: MessageRef) {
    super(message);
    this.code = code;
    this.ref = ref;
  }
}

export type SubscriptionStatus = "idle" | "subscribing" | "live" | "failed";

export interface SubscriptionSpec {
  readonly method:
    | "subscribeThread"
    | "subscribeShell"
    | "subscribeTerminal"
    | "subscribePorts"
    | "subscribeBrowserHost";
  /** 每次(重新)订阅时调用,拿最新的游标。 */
  readonly params: () => Record<string, unknown>;
  readonly onItem: (item: unknown) => void;
  readonly onStatus?: (status: SubscriptionStatus, error?: RpcRequestError) => void;
}

export interface ConnectionOptions {
  readonly createSocket: () => SocketLike;
  /** 登录凭据:owner token、一次性配对码,或此前换到的会话 token。每次(重新)连接都会重新取。 */
  readonly credential: () => { readonly token: string } | { readonly pairing: string };
  /** 用配对码登录成功后收到新的会话 token:调用方要存下来,以后用它登录(配对码只能用一次)。 */
  readonly onSession?: (sessionToken: string) => void;
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
  /** 连接稳定保持这么久才把重连计数清零,避免"连上即断"一直用最短延迟。 */
  readonly stableMs?: number;
  readonly random?: () => number;
}

const encodeFrame = Schema.encodeSync(ClientFrameFromJson);
const decodeFrame = Schema.decodeUnknownOption(ServerFrameFromJson);

interface PendingRequest {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}

/**
 * 整个应用唯一负责重连的地方。
 * - 不自动重发命令:重连从不自动重放变更,重试与幂等属于每个操作自己。
 * - 订阅记录在案,每次重连后自动重新订阅。
 */
export function createConnection(options: ConnectionOptions) {
  const baseDelay = options.baseDelayMs ?? 250;
  const maxDelay = options.maxDelayMs ?? 10_000;
  const stableMs = options.stableMs ?? 5000;
  const random = options.random ?? Math.random;

  let status: ConnectionStatus = "closed";
  let authError: string | null = null;
  let serverInfo: ServerInfo | null = null;
  let socket: SocketLike | null = null;
  let attempt = 0;
  let nextId = 1;
  let started = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let stableTimer: ReturnType<typeof setTimeout> | null = null;
  const pending = new Map<number, PendingRequest>();
  const specs = new Set<SubscriptionSpec>();
  /** 当前这条连接上的订阅号 → 订阅。 */
  const active = new Map<number, SubscriptionSpec>();
  const statusListeners = new Set<() => void>();

  const notify = () => {
    for (const listener of [...statusListeners]) listener();
  };
  const setStatus = (next: ConnectionStatus) => {
    if (status === next) return;
    status = next;
    notify();
  };

  const write = (frame: Parameters<typeof encodeFrame>[0]) => socket?.send(encodeFrame(frame));

  function rawRequest(method: RpcMethod, params: unknown, id = nextId++): Promise<unknown> {
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try {
        write({ id, method, ...(params === undefined ? {} : { params }) } as never);
      } catch (error) {
        pending.delete(id);
        reject(error instanceof Error ? error : new ConnectionLost());
      }
    });
  }

  function startSubscription(spec: SubscriptionSpec): void {
    const id = nextId++;
    active.set(id, spec);
    spec.onStatus?.("subscribing");
    rawRequest(spec.method, spec.params(), id).then(
      () => {
        if (active.get(id) === spec) spec.onStatus?.("live");
      },
      (error: unknown) => {
        active.delete(id);
        spec.onStatus?.(
          error instanceof ConnectionLost ? "idle" : "failed",
          error instanceof RpcRequestError ? error : undefined,
        );
      },
    );
  }

  function onFrame(frame: ServerFrame): void {
    if ("sub" in frame) {
      active.get(frame.sub)?.onItem(frame.item);
      return;
    }
    const id = frame.id;
    const request = id === null ? undefined : pending.get(id);
    if (id === null || request === undefined) return;
    pending.delete(id);
    if ("error" in frame)
      request.reject(
        new RpcRequestError(
          frame.error.code,
          frame.error.message,
          frame.error.key === undefined
            ? undefined
            : {
                key: frame.error.key,
                ...(frame.error.params === undefined ? {} : { params: frame.error.params }),
              },
        ),
      );
    else request.resolve(frame.result);
  }

  function dropConnection(): void {
    if (stableTimer !== null) clearTimeout(stableTimer);
    stableTimer = null;
    socket = null;
    for (const request of pending.values()) request.reject(new ConnectionLost());
    pending.clear();
    for (const spec of active.values()) spec.onStatus?.("idle");
    active.clear();
    if (!started) return setStatus("closed");
    const delay = Math.min(maxDelay, baseDelay * 2 ** attempt) * (0.5 + random() * 0.5);
    attempt += 1;
    setStatus("waiting-retry");
    retryTimer = setTimeout(connect, delay);
  }

  function connect(): void {
    retryTimer = null;
    if (!started) return;
    setStatus("connecting");
    const current = options.createSocket();
    socket = current;
    let closedHandled = false;
    const handleClose = () => {
      if (closedHandled || socket !== current) return;
      closedHandled = true;
      dropConnection();
    };
    current.addEventListener("close", handleClose);
    current.addEventListener("error", () => {
      // 随后会有 close;出错时主动关闭以防某些实现不触发 close
      try {
        current.close();
      } catch {
        // 已关闭
      }
    });
    current.addEventListener("message", (event) => {
      if (socket !== current || typeof event.data !== "string") return;
      const decoded = decodeFrame(event.data);
      if (Option.isNone(decoded)) return console.error("ignored invalid server frame");
      onFrame(decoded.value);
    });
    current.addEventListener("open", () => {
      if (socket !== current) return;
      rawRequest("hello", options.credential()).then(
        (info) => {
          if (socket !== current) return;
          authError = null;
          const hello = info as RpcResults["hello"];
          serverInfo = hello;
          if (hello.sessionToken !== undefined) options.onSession?.(hello.sessionToken);
          setStatus("open");
          stableTimer = setTimeout(() => (attempt = 0), stableMs);
          for (const spec of specs) startSubscription(spec);
        },
        (error: unknown) => {
          // 鉴权失败等:记下原因,关闭当前连接,按退避重试(token 可能稍后被更新)
          if (error instanceof RpcRequestError && error.code === "unauthorized") {
            authError = error.message;
            notify();
          }
          if (!(error instanceof ConnectionLost)) current.close();
        },
      );
    });
  }

  return {
    start(): void {
      if (started) return;
      started = true;
      attempt = 0;
      connect();
    },

    stop(): void {
      started = false;
      if (retryTimer !== null) clearTimeout(retryTimer);
      retryTimer = null;
      const current = socket;
      if (current === null) return setStatus("closed");
      current.close();
      dropConnection();
    },

    getStatus: (): ConnectionStatus => status,

    /** 服务端的能力与运行模式(dev/prod);连上过之后才有值(断线后保留最近一次)。 */
    getServerInfo: (): ServerInfo | null => serverInfo,

    /** 最近一次 hello 被拒绝的原因(token 缺失或无效);连上后清空。 */
    getAuthError: (): string | null => authError,

    subscribeStatus(listener: () => void): () => void {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },

    /** 断线时立即以 ConnectionLost 失败,不排队。 */
    request<M extends RpcMethod>(method: M, params?: unknown): Promise<RpcResults[M]> {
      if (status !== "open") return Promise.reject(new ConnectionLost("Not connected."));
      return rawRequest(method, params) as Promise<RpcResults[M]>;
    },

    /** 登记订阅;连接可用时立即订阅,重连后自动重新订阅。返回取消函数。 */
    subscribe(spec: SubscriptionSpec): () => void {
      specs.add(spec);
      if (status === "open") startSubscription(spec);
      return () => {
        specs.delete(spec);
        for (const [id, candidate] of active) {
          if (candidate !== spec) continue;
          active.delete(id);
          if (status === "open") rawRequest("unsubscribe", { sub: id }).catch(() => {});
        }
      };
    },
  };
}

export type Connection = ReturnType<typeof createConnection>;
