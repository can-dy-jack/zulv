import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { fetchLinkPreview, parseLinkPreview, previewAddressAllowed } from "./linkPreview.ts";

const base = new URL("https://example.com/a/b");

describe("previewAddressAllowed", () => {
  it("只放行公网地址", () => {
    for (const address of ["140.82.112.3", "2606:4700::1111"])
      expect(previewAddressAllowed(address, true)).toBe(true);
    for (const address of [
      "127.0.0.1",
      "10.1.2.3",
      "172.20.0.1",
      "192.168.1.1",
      "169.254.169.254",
      "100.100.1.1",
      "0.0.0.0",
      "::1",
      "::ffff:127.0.0.1",
      "fd00::1",
      "fe80::1",
      "64:ff9b::7f00:1",
      "2002:7f00:1::",
      "not-an-ip",
    ])
      expect(previewAddressAllowed(address, true), address).toBe(false);
  });

  it("fake-ip 网段只在域名解析出来时放行", () => {
    expect(previewAddressAllowed("198.18.1.8", true)).toBe(true);
    expect(previewAddressAllowed("198.18.1.8", false)).toBe(false);
  });
});

describe("parseLinkPreview", () => {
  it("优先取 Open Graph,解实体,封面图补成绝对地址", () => {
    const html = `<head><title>标题</title>
      <meta content="A &amp; B &#x4e2d; > C" property="og:title">
      <meta name=description content='一段
        描述'>
      <meta property="og:site_name" content="Example">
      <meta property="og:image" content="/cover.png"></head>`;
    expect(parseLinkPreview(html, base)).toEqual({
      title: "A & B 中 > C",
      description: "一段 描述",
      siteName: "Example",
      image: "https://example.com/cover.png",
    });
  });

  it("忽略注释和脚本里的标签,不给本地或明文的封面图", () => {
    const html = `<!-- <meta property="og:title" content="假"> -->
      <script>'<title>假</title>'</script><title>真</title>
      <meta property="og:image" content="https://192.168.1.1/x.png">`;
    expect(parseLinkPreview(html, base)).toEqual({ title: "真" });
    expect(
      parseLinkPreview('<meta property="og:image" content="http://a.com/x.png">', base),
    ).toBeNull();
  });

  it("畸形页面不会卡住", () => {
    const started = Date.now();
    parseLinkPreview('<meta "'.repeat(50_000) + "<title ".repeat(50_000), base);
    parseLinkPreview("<!--".repeat(50_000) + "<script".repeat(50_000), base);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe("fetchLinkPreview", () => {
  let server: Server;
  let origin = "";
  const allowAddress = () => true;
  const cookies: Array<string | undefined> = [];

  beforeAll(async () => {
    server = createServer((request, response) => {
      cookies.push(request.headers.cookie);
      const html = (body: Buffer | string, headers: Record<string, string> = {}) => {
        response.writeHead(200, { "content-type": "text/html", ...headers });
        response.end(body);
      };
      if (request.url === "/gzip")
        return html(gzipSync("<title>压缩</title>"), {
          "content-type": "text/html; charset=utf-8",
          "content-encoding": "gzip",
        });
      if (request.url === "/gbk")
        return html(Buffer.from('<meta charset="gbk"><title>\xd6\xd0</title>', "latin1"));
      if (request.url === "/redirect")
        return void response.writeHead(302, { location: "/gzip" }).end();
      if (request.url === "/to-private")
        return void response.writeHead(302, { location: "http://10.0.0.1/" }).end();
      if (request.url === "/json") return html("{}", { "content-type": "application/json" });
      if (request.url === "/slow") return;
      response.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  it("跟随重定向、解压,不带 cookie", async () => {
    await expect(fetchLinkPreview(`${origin}/redirect`, { allowAddress })).resolves.toEqual({
      title: "压缩",
    });
    expect(cookies.every((cookie) => cookie === undefined)).toBe(true);
  });

  it("按页面声明的编码解码", async () => {
    await expect(fetchLinkPreview(`${origin}/gbk`, { allowAddress })).resolves.toEqual({
      title: "中",
    });
  });

  it("默认不连本机,域名解析到本机也一样", async () => {
    await expect(fetchLinkPreview(`${origin}/gzip`)).resolves.toBeNull();
    await expect(fetchLinkPreview(origin.replace("127.0.0.1", "localhost"))).resolves.toBeNull();
  });

  it("重定向的每一跳都检查地址", async () => {
    const seen: string[] = [];
    await expect(
      fetchLinkPreview(`${origin}/to-private`, {
        allowAddress: (address) => {
          seen.push(address);
          return address === "127.0.0.1";
        },
      }),
    ).resolves.toBeNull();
    expect(seen).toContain("10.0.0.1");
  });

  it("不是网页、出错、超时、带账号密码都返回 null", async () => {
    for (const path of ["/json", "/missing"])
      await expect(fetchLinkPreview(`${origin}${path}`, { allowAddress })).resolves.toBeNull();
    await expect(
      fetchLinkPreview(`${origin}/slow`, { allowAddress, timeoutMs: 100 }),
    ).resolves.toBeNull();
    await expect(
      fetchLinkPreview(`${origin.replace("//", "//u:p@")}/gzip`, { allowAddress }),
    ).resolves.toBeNull();
    await expect(fetchLinkPreview("file:///etc/passwd", { allowAddress })).resolves.toBeNull();
  });
});
