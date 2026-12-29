import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, request, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { tempDir } from "../../test/helpers.ts";
import {
  createHtmlPreviews,
  MAX_HTML_PREVIEW_FILE_BYTES,
  referencesExternal,
} from "./htmlPreview.ts";

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

async function setup(options: Parameters<typeof createHtmlPreviews>[0] = {}) {
  const previews = createHtmlPreviews(options);
  const server = createServer((req, res) => {
    if (!previews.serve(req, res)) res.writeHead(418).end();
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  /** 路径原样发出去(`fetch` 会先折叠 `..`)。 */
  const get = (path: string) =>
    new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>((done, fail) => {
      request({ host: "127.0.0.1", port, path }, (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => (body += chunk));
        response.on("end", () =>
          done({ status: response.statusCode!, headers: response.headers, body }),
        );
      })
        .on("error", fail)
        .end();
    });
  return { previews, get };
}

function workspace() {
  const root = tempDir("ade-html-");
  mkdirSync(join(root, "site", "assets"), { recursive: true });
  writeFileSync(join(root, "site", "my report.html"), "<h1>hi</h1>");
  writeFileSync(join(root, "site", "assets", "app.js"), "1");
  writeFileSync(join(root, "site", "data.json"), "{}");
  writeFileSync(join(root, "site", "notes.txt"), "no");
  writeFileSync(join(root, "site", ".env"), "SECRET=1");
  writeFileSync(join(root, "secret.js"), "no");
  return root;
}

describe("html preview", () => {
  it("给出页面和它目录里的资源,响应头把页面关进沙箱、默认禁网", async () => {
    const { previews, get } = await setup();
    const root = workspace();

    const { url, external } = await previews.open(root, "site/my report.html", false);
    expect(url).toMatch(/^\/html-preview\/[0-9a-f]{64}\/my%20report\.html$/);
    expect(external).toBe(false);
    const page = await get(url);
    expect(page).toMatchObject({ status: 200, body: "<h1>hi</h1>" });
    const csp = page.headers["content-security-policy"] as string;
    expect(csp).toContain("sandbox allow-scripts allow-forms;");
    expect(csp).not.toContain("allow-same-origin");
    expect(csp).toContain("connect-src 'none'");
    expect(csp).not.toContain("https:");
    expect(page.headers["access-control-allow-origin"]).toBeUndefined();

    const base = url.slice(0, url.lastIndexOf("/"));
    const script = await get(`${base}/assets/app.js?v=1`);
    expect(script).toMatchObject({ status: 200, body: "1" });
    expect(script.headers["access-control-allow-origin"]).toBe("*");
    expect((await get(`${base}/data.json`)).headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("允许联网时放行 https,和禁网的是两个地址", async () => {
    const { previews, get } = await setup();
    const root = workspace();
    const offline = await previews.open(root, "site/my report.html", false);
    const online = await previews.open(root, "site/my report.html", true);

    expect(online.url).not.toBe(offline.url);
    expect((await previews.open(root, "site/my report.html", false)).url).toBe(offline.url);
    const csp = (await get(online.url)).headers["content-security-policy"] as string;
    expect(csp).toContain("connect-src https:");
    expect(csp).toContain("script-src 'self' 'unsafe-inline' 'unsafe-eval' https:");
  });

  it("读不到目录外、点开头、扩展名不认得、太大的文件", async () => {
    const { previews, get } = await setup();
    const root = workspace();
    const site = join(root, "site");
    symlinkSync(join(root, "secret.js"), join(site, "outside.js"));
    symlinkSync(join(site, ".env"), join(site, "env.json"));
    symlinkSync(join(site, "notes.txt"), join(site, "notes.json"));
    writeFileSync(join(site, "big.js"), Buffer.alloc(MAX_HTML_PREVIEW_FILE_BYTES + 1));
    const { url } = await previews.open(root, "site/my report.html", false);
    const base = url.slice(0, url.lastIndexOf("/"));

    for (const path of [
      "../secret.js",
      "%2e%2e/secret.js",
      "..%2fsecret.js",
      "assets/..%5c..%5csecret.js",
      ".env",
      "env.json",
      "outside.js",
      "notes.txt",
      "notes.json",
      "big.js",
      "missing.js",
      "assets",
      "",
      "%zz",
    ])
      expect([path, (await get(`${base}/${path}`)).status]).toEqual([path, 404]);
    expect((await get("/html-preview/nope/my%20report.html")).status).toBe(404);
    expect((await get("/other")).status).toBe(418);
  });

  it("打开时拒绝工作目录外的、不是 HTML 的、不存在的", async () => {
    const { previews } = await setup();
    const root = workspace();
    const outside = tempDir("ade-html-out-");
    writeFileSync(join(outside, "a.html"), "x");
    symlinkSync(join(outside, "a.html"), join(root, "link.html"));

    for (const path of ["link.html", join(outside, "a.html"), "secret.js"])
      await expect(previews.open(root, path, false)).rejects.toMatchObject({ code: "invalid" });
    await expect(previews.open(root, "missing.html", false)).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("30 分钟没有请求就失效", async () => {
    let at = 0;
    const { previews, get } = await setup({ now: () => at });
    const { url } = await previews.open(workspace(), "site/my report.html", false);

    at = 29 * 60_000;
    expect((await get(url)).status).toBe(200);
    at += 29 * 60_000;
    expect((await get(url)).status).toBe(200);
    at += 31 * 60_000;
    expect((await get(url)).status).toBe(404);
  });

  it("认得出引用的外部资源,普通链接不算", () => {
    for (const html of [
      '<script src="https://cdn.example.com/a.js"></script>',
      "<link rel=stylesheet href='//cdn.example.com/a.css'>",
      "<style>body{background:url(https://x.test/a.png)}</style>",
      '<script type="module">import x from "https://esm.sh/x"</script>',
    ])
      expect([html, referencesExternal(html)]).toEqual([html, true]);
    expect(
      referencesExternal('<a href="https://example.com">x</a><script src="app.js"></script>'),
    ).toBe(false);
  });
});
