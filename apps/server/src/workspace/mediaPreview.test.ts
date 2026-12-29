import { rmSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { tempDir } from "../../test/helpers.ts";
import { createMediaPreviews, parseRange, sniffVideoType } from "./mediaPreview.ts";

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

async function setup(options: Parameters<typeof createMediaPreviews>[0] = {}) {
  const previews = createMediaPreviews(options);
  const server = createServer((req, res) => {
    if (!previews.serve(req, res)) res.writeHead(418).end();
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  const get = async (path: string, range?: string) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      headers: range === undefined ? {} : { Range: range },
    });
    return { status: response.status, headers: response.headers, body: await response.text() };
  };
  return { previews, get };
}

function video() {
  const real = join(realpathSync(tempDir("ade-media-")), "a b.mp4");
  writeFileSync(real, "0123456789");
  return real;
}

describe("media preview", () => {
  it("整个给,或按 Range 给一段", async () => {
    const { previews, get } = await setup();
    const real = video();
    const url = previews.register(real, "video/mp4");
    expect(url).toMatch(/^\/media-preview\/[0-9a-f]{64}\/a%20b\.mp4$/);
    expect(previews.register(real, "video/mp4")).toBe(url);

    const whole = await get(url);
    expect(whole).toMatchObject({ status: 200, body: "0123456789" });
    expect(whole.headers.get("content-type")).toBe("video/mp4");
    expect(whole.headers.get("accept-ranges")).toBe("bytes");

    const part = await get(url, "bytes=2-4");
    expect(part).toMatchObject({ status: 206, body: "234" });
    expect(part.headers.get("content-range")).toBe("bytes 2-4/10");
    expect(await get(url, "bytes=8-")).toMatchObject({ status: 206, body: "89" });
    expect(await get(url, "bytes=10-")).toMatchObject({ status: 416 });
  });

  it("猜的 token、过期的、登记后换成符号链接的都不给", async () => {
    let time = 0;
    const { previews, get } = await setup({ now: () => time });
    const real = video();
    const url = previews.register(real, "video/mp4");
    expect((await get("/media-preview/nope/a%20b.mp4")).status).toBe(404);

    rmSync(real);
    symlinkSync(video(), real);
    expect((await get(url)).status).toBe(404);

    const other = previews.register(video(), "video/mp4");
    time = 31 * 60_000;
    expect((await get(other)).status).toBe(404);
  });
});

describe("parseRange", () => {
  it("后缀段、超出结尾、认不出的", () => {
    expect(parseRange("bytes=-3", 10)).toEqual({ start: 7, end: 9 });
    expect(parseRange("bytes=5-99", 10)).toEqual({ start: 5, end: 9 });
    expect(parseRange("bytes=0-1,3-4", 10)).toBeNull();
    expect(parseRange(undefined, 10)).toBeNull();
    expect(parseRange("bytes=-0", 10)).toBe("unsatisfiable");
  });
});

describe("sniffVideoType", () => {
  it("认 MP4 和 WebM,不认图片、音频、MOV、MKV", () => {
    const mp4 = (brand: string) => Buffer.from(`\0\0\0\x18ftyp${brand}`, "latin1");
    const ebml = (type: string) =>
      Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from(type)]);
    expect(sniffVideoType(mp4("isom"))).toBe("video/mp4");
    expect(sniffVideoType(ebml("webm"))).toBe("video/webm");
    for (const other of [mp4("avif"), mp4("M4A "), mp4("qt  "), ebml("matroska")])
      expect(sniffVideoType(other)).toBeNull();
    expect(sniffVideoType(Buffer.from("ab"))).toBeNull();
  });
});
