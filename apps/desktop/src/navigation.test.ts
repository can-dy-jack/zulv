import { describe, expect, it } from "vite-plus/test";
import { externalUrl, isSameOrigin } from "./navigation.ts";

describe("externalUrl", () => {
  it("passes http(s) links through", () => {
    expect(externalUrl("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(externalUrl("http://example.com")).toBe("http://example.com/");
  });

  it("allows only the fixed system notification settings addresses", () => {
    const mac = "x-apple.systempreferences:com.apple.Notifications-Settings.extension";
    expect(externalUrl(mac)).toBe(mac);
    expect(externalUrl("ms-settings:notifications")).toBe("ms-settings:notifications");
    expect(externalUrl("x-apple.systempreferences:com.apple.preference.security")).toBeNull();
    expect(externalUrl(`${mac}?x=1`)).toBeNull();
    expect(externalUrl("ms-settings:privacy-webcam")).toBeNull();
  });

  it("rejects everything else", () => {
    expect(externalUrl("file:///etc/passwd")).toBeNull();
    expect(externalUrl("javascript:alert(1)")).toBeNull();
    expect(externalUrl("not a url")).toBeNull();
  });
});

describe("isSameOrigin", () => {
  it("compares origins", () => {
    expect(isSameOrigin("http://127.0.0.1:1/a", "http://127.0.0.1:1")).toBe(true);
    expect(isSameOrigin("http://127.0.0.1:2/a", "http://127.0.0.1:1")).toBe(false);
    expect(isSameOrigin("nope", "http://127.0.0.1:1")).toBe(false);
  });
});
