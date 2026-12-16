import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { WebSocket, WebSocketServer } from "ws";
import {
  BRIDGE_PATH,
  createPreviewForwarder,
  downstreamHeaders,
  injectBridge,
  parsePortRange,
  previewTarget,
  upstreamHeaders,
  withoutCookie,
  withoutFrameAncestors,
  type PreviewForwarder,
} from "./forward.ts";

describe("preview helpers", () => {
  it("accepts only loopback targets", () => {
    expect(previewTarget("http://localhost:5173/a?b=1")?.href).toBe("http://localhost:5173/a?b=1");
    expect(previewTarget("http://0.0.0.0:3000/")?.host).toBe("localhost:3000");
    expect(previewTarget("http://[::1]:3000/")?.host).toBe("[::1]:3000");
    expect(previewTarget("http://192.168.1.2:3000/")).toBeNull();
    expect(previewTarget("https://example.com/")).toBeNull();
    expect(previewTarget("file:///etc/passwd")).toBeNull();
  });

  it("rewrites request headers for the target and drops our cookie", () => {
    const target = new URL("http://localhost:5173");
    const headers = upstreamHeaders(
      {
        host: "10.0.0.2:40001",
        origin: "http://10.0.0.2:40001",
        referer: "http://10.0.0.2:40001/page",
        cookie: "a=1; zulv_pv_40001=secret; b=2",
        connection: "keep-alive",
        accept: "text/html,*/*",
        "accept-encoding": "gzip",
      },
      target,
      "http://10.0.0.2:40001",
      40001,
    );
    expect(headers).toEqual({
      host: "localhost:5173",
      origin: "http://localhost:5173",
      referer: "http://localhost:5173/page",
      cookie: "a=1; b=2",
      accept: "text/html,*/*",
      "accept-encoding": "identity",
    });
    expect(withoutCookie("zulv_pv_1=x", "zulv_pv_1")).toBeUndefined();
  });

  it("lets responses be framed and makes redirects to the target relative", () => {
    const target = new URL("http://localhost:5173");
    expect(
      downstreamHeaders(
        {
          "x-frame-options": "DENY",
          "content-security-policy": "default-src 'self'; frame-ancestors 'none'",
          location: "http://localhost:5173/login?next=1",
          "content-type": "text/html",
          connection: "close",
        } as IncomingHttpHeaders,
        target,
      ),
    ).toEqual({
      "content-security-policy": "default-src 'self'",
      location: "/login?next=1",
      "content-type": "text/html",
    });
    expect(downstreamHeaders({ location: "https://example.com/x" }, target)).toEqual({
      location: "https://example.com/x",
    });
    expect(withoutFrameAncestors("frame-ancestors 'self'")).toBe("");
  });

  it("injects the bridge into the head", () => {
    const tag = `<script src="${BRIDGE_PATH}"></script>`;
    expect(injectBridge('<html><head lang="x"><title>t</title></head></html>')).toBe(
      `<html><head lang="x">${tag}<title>t</title></head></html>`,
    );
    expect(injectBridge("<html><body></body></html>")).toBe(`<html>${tag}<body></body></html>`);
    expect(injectBridge("<p>hi</p>")).toBe(`${tag}<p>hi</p>`);
  });

  it("parses port ranges", () => {
    expect(parsePortRange("40000-40010")).toEqual({ from: 40000, to: 40010 });
    expect(parsePortRange("40010-40000")).toBeNull();
    expect(parsePortRange(undefined)).toBeNull();
  });
});

describe("preview forwarder", () => {
  let upstream: Server;
  let wss: WebSocketServer;
  let forwarder: PreviewForwarder;
  const seen: IncomingHttpHeaders[] = [];
  const upgrades: IncomingHttpHeaders[] = [];

  afterEach(async () => {
    forwarder?.closeAll();
    wss?.close();
    await new Promise((resolve) => upstream?.close(resolve));
    seen.length = 0;
    upgrades.length = 0;
  });

  async function start(): Promise<number> {
    upstream = createServer((request, response) => {
      seen.push(request.headers);
      if (request.url === "/redirect") {
        response.writeHead(302, { location: `http://localhost:${port}/landed` });
        return response.end();
      }
      if (request.url?.startsWith("/data")) {
        response.writeHead(200, { "content-type": "application/json" });
        return response.end('{"ok":true}');
      }
      response.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "x-frame-options": "DENY",
      });
      response.end("<!doctype html><html><head><title>App</title></head><body>hi</body></html>");
    });
    wss = new WebSocketServer({ server: upstream });
    wss.on("connection", (socket, request) => {
      upgrades.push(request.headers);
      socket.on("message", (data: Buffer) => socket.send(`echo:${data.toString()}`));
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const port = (upstream.address() as AddressInfo).port;
    return port;
  }
  let port = 0;

  it("needs a ticket, swaps it for a cookie, then proxies pages, redirects and websockets", async () => {
    port = await start();
    forwarder = createPreviewForwarder();
    const opened = await forwarder.open({
      threadId: "t1",
      url: `http://localhost:${port}/app?x=1`,
      parentOrigin: "http://127.0.0.1:27182",
    });
    expect(opened.path).toBe("/app?x=1");
    expect(opened.target).toBe(`http://localhost:${port}`);
    const base = `http://127.0.0.1:${opened.port}`;

    expect((await fetch(`${base}/app`)).status).toBe(401);

    const swap = await fetch(`${base}/app?x=1&zulv_preview=${opened.ticket}`, {
      redirect: "manual",
    });
    expect(swap.status).toBe(302);
    expect(swap.headers.get("location")).toBe("/app?x=1");
    const cookie = swap.headers.get("set-cookie")!.split(";")[0]!;
    expect(cookie).toMatch(new RegExp(`^zulv_pv_${opened.port}=`));
    // 票据只能用一次
    expect(
      (await fetch(`${base}/app?zulv_preview=${opened.ticket}`, { redirect: "manual" })).status,
    ).toBe(401);

    const page = await fetch(`${base}/app?x=1`, {
      headers: { cookie: `${cookie}; theirs=1`, accept: "text/html" },
    });
    expect(page.status).toBe(200);
    expect(page.headers.get("x-frame-options")).toBeNull();
    const html = await page.text();
    expect(html).toContain(`<head><script src="${BRIDGE_PATH}"></script><title>App</title>`);
    expect(seen.at(-1)).toMatchObject({ host: `localhost:${port}`, cookie: "theirs=1" });

    const data = await fetch(`${base}/data`, { headers: { cookie } });
    expect(await data.json()).toEqual({ ok: true });

    const redirect = await fetch(`${base}/redirect`, { headers: { cookie }, redirect: "manual" });
    expect(redirect.headers.get("location")).toBe("/landed");

    const bridge = await (await fetch(`${base}${BRIDGE_PATH}`)).text();
    expect(bridge).toContain('["http://127.0.0.1:27182"]');

    // 没有 cookie 的 WebSocket 被拒;有 cookie 的接到目标,Origin 改成目标的
    await expect(
      new Promise((resolve, reject) => {
        const socket = new WebSocket(`ws://127.0.0.1:${opened.port}/hmr`);
        socket.on("open", resolve);
        socket.on("error", reject);
      }),
    ).rejects.toThrow(/401/);
    const reply = await new Promise<string>((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${opened.port}/hmr`, {
        headers: { cookie, origin: `http://127.0.0.1:${opened.port}` },
      });
      socket.on("open", () => socket.send("ping"));
      socket.on("message", (data: Buffer) => {
        resolve(data.toString());
        socket.close();
      });
      socket.on("error", reject);
    });
    expect(reply).toBe("echo:ping");
    expect(upgrades.at(-1)).toMatchObject({
      host: `localhost:${port}`,
      origin: `http://localhost:${port}`,
    });

    // 同一个目标复用一个转发;删线程时关掉
    const again = await forwarder.open({
      threadId: "t1",
      url: `http://127.0.0.1:${port}/`,
      parentOrigin: null,
    });
    expect(again.port).not.toBe(opened.port);
    const same = await forwarder.open({
      threadId: "t2",
      url: `http://localhost:${port}/other`,
      parentOrigin: null,
    });
    expect(same.port).toBe(opened.port);
    expect(forwarder.count()).toBe(2);
    forwarder.closeThread("t1");
    expect(forwarder.count()).toBe(1);
  });

  it("refuses targets that are not on this machine", async () => {
    forwarder = createPreviewForwarder();
    upstream = createServer();
    await expect(
      forwarder.open({ threadId: "t", url: "http://192.168.1.10:3000/", parentOrigin: null }),
    ).rejects.toThrow(/zulv server itself/);
  });
});
