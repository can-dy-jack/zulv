import { describe, expect, it } from "vite-plus/test";
import { sizedSvg, squareCrop, svgDataUrl } from "./iconImage.ts";

describe("squareCrop", () => {
  it("takes the largest centred square", () => {
    expect(squareCrop(200, 100)).toEqual({ sx: 50, sy: 0, size: 100 });
    expect(squareCrop(100, 300)).toEqual({ sx: 0, sy: 100, size: 100 });
    expect(squareCrop(64, 64)).toEqual({ sx: 0, sy: 0, size: 64 });
  });
});

describe("sizedSvg", () => {
  it("gives a viewBox-only svg an explicit size", () => {
    expect(sizedSvg('<svg viewBox="0 0 24 24"><path d="M0 0"/></svg>', 128)).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 24 24"><path d="M0 0"/></svg>',
    );
  });

  it("turns width and height into a viewBox when there is none, and replaces them", () => {
    expect(
      sizedSvg('<svg xmlns="http://www.w3.org/2000/svg" width="48px" height="32"></svg>', 64),
    ).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 48 32"></svg>',
    );
  });

  it("keeps an existing viewBox over the width and height", () => {
    expect(sizedSvg("<svg width='100' height='100' viewBox='10 10 20 20'/>", 128)).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="10 10 20 20"/>',
    );
  });

  it("leaves a size-less, viewBox-less svg to the default scaling and rejects non-svg", () => {
    expect(sizedSvg("<svg></svg>", 128)).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"></svg>',
    );
    expect(sizedSvg("<html></html>", 128)).toBeNull();
  });
});

describe("svgDataUrl", () => {
  it("encodes non-ASCII text as UTF-8 base64", () => {
    const url = svgDataUrl("<svg><text>图</text></svg>");
    expect(url.startsWith("data:image/svg+xml;base64,")).toBe(true);
    const decoded = Buffer.from(url.slice(url.indexOf(",") + 1), "base64").toString("utf8");
    expect(decoded).toBe("<svg><text>图</text></svg>");
  });
});
