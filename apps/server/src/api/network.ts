import { createServer, type AddressInfo } from "node:net";

export interface NetworkConfig {
  readonly host: string;
  /** 绑定的不是回环地址:别的机器能连上来。 */
  readonly remote: boolean;
  readonly extraOrigins: ReadonlyArray<string>;
  readonly publicUrl: string | undefined;
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1"]);

const normalizeOrigin = (value: string) => new URL(value.trim()).origin;

/**
 * 监听地址与允许的网页来源。默认只听 127.0.0.1;`ZULV_HOST` 改成别的地址就是开放远程访问,
 * 此时必须用 `ZULV_ALLOWED_ORIGINS` 写明网页的来源(否则浏览器的 WebSocket 握手一定被 Origin 校验拒绝,
 * 白白开着端口)。
 *   ZULV_HOST             监听地址,默认 127.0.0.1
 *   ZULV_ALLOWED_ORIGINS  逗号分隔的完整来源,例如 https://zulv.example.com
 *   ZULV_PUBLIC_URL       对外地址,生成配对链接用(默认取第一个来源)
 */
export function parseNetworkConfig(env: NodeJS.ProcessEnv): NetworkConfig {
  const host = env.ZULV_HOST?.trim() || "127.0.0.1";
  const remote = !LOOPBACK.has(host);
  let extraOrigins: string[];
  try {
    extraOrigins = (env.ZULV_ALLOWED_ORIGINS ?? "")
      .split(",")
      .filter((value) => value.trim() !== "")
      .map(normalizeOrigin);
  } catch {
    throw new Error(
      "ZULV_ALLOWED_ORIGINS must be a comma-separated list of origins like https://zulv.example.com",
    );
  }
  if (remote && extraOrigins.length === 0)
    throw new Error(
      `ZULV_HOST=${host} opens zulv to other machines, so ZULV_ALLOWED_ORIGINS must list the origins of the page ` +
        "(for example https://zulv.example.com). Put TLS in front of it (a reverse proxy, Tailscale or an SSH tunnel): " +
        "tokens and terminal input are sent in the clear over plain HTTP.",
    );
  const configuredPublic = env.ZULV_PUBLIC_URL?.trim();
  return {
    host,
    remote,
    extraOrigins,
    publicUrl:
      configuredPublic === undefined || configuredPublic === ""
        ? extraOrigins[0]
        : configuredPublic.replace(/\/+$/, ""),
  };
}

/** 0 表示挑一个空闲端口;其他值原样返回。 */
export async function resolvePort(port: number): Promise<number> {
  if (port !== 0) return port;
  const probe = createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolve);
  });
  const { port: free } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return free;
}
