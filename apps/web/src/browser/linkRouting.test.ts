import { describe, expect, it } from "vite-plus/test";
import { isLocalHost, linkTarget } from "./linkRouting.ts";

describe("isLocalHost", () => {
  it("recognises loopback and private networks", () => {
    for (const host of [
      "localhost",
      "app.localhost",
      "printer.local",
      "127.0.0.1",
      "127.1.2.3",
      "[::1]",
      "::1",
      "0.0.0.0",
      "10.1.2.3",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.20",
    ])
      expect(isLocalHost(host), host).toBe(true);
  });

  it("treats public hosts as remote", () => {
    for (const host of [
      "example.com",
      "172.32.0.1",
      "8.8.8.8",
      "localhost.example.com",
      "11.0.0.1",
    ])
      expect(isLocalHost(host), host).toBe(false);
  });
});

describe("linkTarget", () => {
  it("opens local addresses inside and public ones outside by default", () => {
    expect(linkTarget("http://localhost:5173/", "auto", false)).toBe("internal");
    expect(linkTarget("https://example.com/", "auto", false)).toBe("external");
  });

  it("inverts with the modifier key", () => {
    expect(linkTarget("http://localhost:5173/", "auto", true)).toBe("external");
    expect(linkTarget("https://example.com/", "auto", true)).toBe("internal");
  });

  it("follows a fixed preference", () => {
    expect(linkTarget("https://example.com/", "internal", false)).toBe("internal");
    expect(linkTarget("http://localhost:3000/", "external", false)).toBe("external");
  });

  it("ignores non-web links", () => {
    expect(linkTarget("mailto:a@b.c", "auto", false)).toBeNull();
    expect(linkTarget("file:///etc/hosts", "internal", false)).toBeNull();
    expect(linkTarget("not a url", "auto", false)).toBeNull();
  });
});
