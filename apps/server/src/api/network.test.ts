import { describe, expect, it } from "vite-plus/test";
import { parseNetworkConfig } from "./network.ts";

describe("parseNetworkConfig", () => {
  it("defaults to loopback only", () => {
    expect(parseNetworkConfig({})).toEqual({
      host: "127.0.0.1",
      remote: false,
      extraOrigins: [],
      publicUrl: undefined,
    });
  });

  it("treats localhost and ::1 as loopback too", () => {
    expect(parseNetworkConfig({ ZULV_HOST: "localhost" }).remote).toBe(false);
    expect(parseNetworkConfig({ ZULV_HOST: "::1" }).remote).toBe(false);
  });

  it("refuses to listen on other addresses without naming the page origins", () => {
    expect(() => parseNetworkConfig({ ZULV_HOST: "0.0.0.0" })).toThrow(/ZULV_ALLOWED_ORIGINS/);
  });

  it("opens up when origins are given, normalizes them, and defaults the public URL to the first", () => {
    const config = parseNetworkConfig({
      ZULV_HOST: "0.0.0.0",
      ZULV_ALLOWED_ORIGINS: "https://zulv.example.com/, http://100.64.0.1:27182",
    });
    expect(config).toEqual({
      host: "0.0.0.0",
      remote: true,
      extraOrigins: ["https://zulv.example.com", "http://100.64.0.1:27182"],
      publicUrl: "https://zulv.example.com",
    });
  });

  it("lets ZULV_PUBLIC_URL win, without a trailing slash", () => {
    expect(
      parseNetworkConfig({
        ZULV_PUBLIC_URL: "https://box.example.com//",
        ZULV_ALLOWED_ORIGINS: "https://a.example.com",
      }).publicUrl,
    ).toBe("https://box.example.com");
  });

  it("rejects malformed origins", () => {
    expect(() => parseNetworkConfig({ ZULV_ALLOWED_ORIGINS: "not a url" })).toThrow(
      /ZULV_ALLOWED_ORIGINS/,
    );
  });
});
