import { describe, expect, it } from "vite-plus/test";
import { canSave, dataUrlMime, dataUrlToBlob, imageFilename } from "./imageActions.ts";

const PNG_1PX =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

describe("imageFilename", () => {
  it("prefers an alt that already looks like a file name", () => {
    expect(imageFilename({ src: PNG_1PX, alt: "screenshot.png" })).toBe("screenshot.png");
  });

  it("does not treat descriptive alt text or paths as a file name", () => {
    expect(imageFilename({ src: PNG_1PX, alt: "a diagram of the system" })).toBe("image.png");
    expect(imageFilename({ src: PNG_1PX, alt: "../etc/x.png" })).toBe("image.png");
  });

  it("takes the last path segment of a remote url", () => {
    expect(imageFilename({ src: "https://example.com/a/b/chart%201.webp?x=1", alt: "" })).toBe(
      "chart 1.webp",
    );
  });

  it("falls back to the MIME type", () => {
    expect(imageFilename({ src: "data:image/jpeg;base64,AAAA", alt: "" })).toBe("image.jpg");
    expect(imageFilename({ src: "https://example.com/render?id=1", alt: "" })).toBe("image.png");
  });
});

describe("data urls", () => {
  it("reads the MIME", () => {
    expect(dataUrlMime(PNG_1PX)).toBe("image/png");
    expect(dataUrlMime("data:image/svg+xml;charset=utf-8,%3Csvg%3E")).toBe("image/svg+xml");
    expect(dataUrlMime("data:text/html,x")).toBeNull();
    expect(dataUrlMime("https://example.com/a.png")).toBeNull();
  });

  it("decodes base64 and percent-encoded bodies", async () => {
    const png = dataUrlToBlob(PNG_1PX);
    expect(png.type).toBe("image/png");
    expect(new Uint8Array(await png.arrayBuffer()).slice(0, 4)).toEqual(
      new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    );
    const svg = dataUrlToBlob("data:image/svg+xml;charset=utf-8,%3Csvg%3E%3C%2Fsvg%3E");
    expect(await svg.text()).toBe("<svg></svg>");
  });

  it("only offers saving for inline images", () => {
    expect(canSave({ src: PNG_1PX, alt: "" })).toBe(true);
    expect(canSave({ src: "https://example.com/a.png", alt: "" })).toBe(false);
  });
});
