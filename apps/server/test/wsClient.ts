import type { ClientFrame } from "@zulv/contracts";
import { WebSocket } from "ws";

export interface Frame {
  id?: number | null;
  sub?: number;
  result?: any;
  error?: { code: string; message: string };
  item?: any;
}

type Distribute<T> = T extends unknown ? Omit<T, "id"> : never;

/** 测试用的最小 RPC 客户端:收下所有帧,按条件等待。 */
export class TestClient {
  readonly frames: Frame[] = [];
  closeCode: number | null = null;
  private nextId = 1;
  private readonly waiters = new Set<() => void>();
  private readonly socket: WebSocket;
  readonly closed: Promise<number>;

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.on("message", (data) => {
      this.frames.push(JSON.parse(String(data)) as Frame);
      for (const waiter of [...this.waiters]) waiter();
    });
    this.closed = new Promise((resolve) =>
      socket.on("close", (code) => {
        this.closeCode = code;
        for (const waiter of [...this.waiters]) waiter();
        resolve(code);
      }),
    );
  }

  static open(port: number, origin: string | null = "http://127.0.0.1:5173"): Promise<TestClient> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(
        `ws://127.0.0.1:${port}/ws`,
        origin === null ? {} : { headers: { Origin: origin } },
      );
      socket.once("open", () => resolve(new TestClient(socket)));
      socket.once("error", reject);
    });
  }

  static async authed(port: number, token: string): Promise<TestClient> {
    const client = await TestClient.open(port);
    await client.request("hello", { token });
    return client;
  }

  sendRaw(text: string): void {
    this.socket.send(text);
  }

  send(frame: Distribute<ClientFrame> & { id?: number }): number {
    const id = frame.id ?? this.nextId++;
    this.socket.send(JSON.stringify({ ...frame, id }));
    return id;
  }

  async request(method: string, params?: unknown): Promise<any> {
    const id = this.send({ method, ...(params === undefined ? {} : { params }) } as never);
    const frame = await this.until(() => this.frames.find((f) => f.id === id));
    if (frame.error !== undefined)
      throw Object.assign(new Error(frame.error.message), { code: frame.error.code });
    return frame.result;
  }

  /** 订阅:返回订阅号。请求的 id 就是订阅号。 */
  async subscribe(
    method:
      | "subscribeThread"
      | "subscribeShell"
      | "subscribeTerminal"
      | "subscribePorts"
      | "subscribeBrowserHost",
    params: unknown,
  ): Promise<number> {
    const id = this.send({ method, params } as never);
    const frame = await this.until(() => this.frames.find((f) => f.id === id));
    if (frame.error !== undefined)
      throw Object.assign(new Error(frame.error.message), { code: frame.error.code });
    return id;
  }

  items(sub: number): any[] {
    return this.frames.filter((f) => f.sub === sub).map((f) => f.item);
  }

  until<T>(probe: () => T | undefined | false, timeoutMs = 10_000): Promise<T> {
    return new Promise((resolve, reject) => {
      const check = () => {
        const value = probe();
        if (value !== undefined && value !== false) {
          this.waiters.delete(check);
          clearTimeout(timer);
          resolve(value);
        }
      };
      const timer = setTimeout(() => {
        this.waiters.delete(check);
        reject(new Error(`timed out; frames: ${JSON.stringify(this.frames.slice(-5))}`));
      }, timeoutMs);
      this.waiters.add(check);
      check();
    });
  }

  close(): void {
    this.socket.close();
  }
}
