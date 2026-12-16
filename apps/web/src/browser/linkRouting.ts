/**
 * 链接在哪儿打开:回环和私网地址(本机起的开发服务)在内置浏览器里打开,公网地址交给系统浏览器;
 * 按住 ⌘(其他平台 Ctrl)点击反过来。纯函数,方便测试。
 */

export type LinkPreference = "auto" | "internal" | "external";

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** 主机名是不是本机或局域网:localhost、`*.localhost`、`*.local`、回环、0.0.0.0、10/8、172.16/12、192.168/16、169.254/16。 */
export function isLocalHost(hostname: string): boolean {
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
  if (
    host === "::1" ||
    host === "::" ||
    host.startsWith("fe80:") ||
    /^f[cd][0-9a-f]{2}:/.test(host)
  )
    return true;
  const ipv4 = IPV4.exec(host);
  if (ipv4 === null) return false;
  const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
  return (
    a === 127 ||
    a === 10 ||
    (a === 0 && host === "0.0.0.0") ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  );
}

/** http(s) 地址的主机名;不是 http(s) 返回 null。 */
export function webHost(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.hostname : null;
  } catch {
    return null;
  }
}

/**
 * 这个链接该在哪儿打开;不是 http(s) 返回 null(交给原来的处理)。
 * `invert`:按着 ⌘/Ctrl 点的,反过来。
 */
export function linkTarget(
  url: string,
  preference: LinkPreference,
  invert: boolean,
): "internal" | "external" | null {
  const host = webHost(url);
  if (host === null) return null;
  const internal =
    preference === "internal" ? true : preference === "external" ? false : isLocalHost(host);
  return internal !== invert ? "internal" : "external";
}
