import { describe, expect, it } from "vite-plus/test";
import { CHANNEL_PROFILES, resolveChannel } from "./channel.ts";

describe("resolveChannel", () => {
  it("defaults to prod when packaged and dev when run from source", () => {
    expect(resolveChannel({}, true)).toBe("prod");
    expect(resolveChannel({}, false)).toBe("dev");
  });

  it("lets ZULV_CHANNEL override either way", () => {
    expect(resolveChannel({ ZULV_CHANNEL: "dev" }, true)).toBe("dev");
    expect(resolveChannel({ ZULV_CHANNEL: " PROD " }, false)).toBe("prod");
  });

  it("falls back to the default for unknown values", () => {
    expect(resolveChannel({ ZULV_CHANNEL: "staging" }, true)).toBe("prod");
    expect(resolveChannel({ ZULV_CHANNEL: "" }, false)).toBe("dev");
  });
});

describe("CHANNEL_PROFILES", () => {
  it("keeps everything that could collide apart", () => {
    const { prod, dev } = CHANNEL_PROFILES;
    expect(dev.userDataDir).not.toBe(prod.userDataDir);
    expect(dev.port).not.toBe(prod.port);
    expect(dev.name).not.toBe(prod.name);
    expect(dev.icon).not.toBe(prod.icon);
    expect(dev.trayIcon).not.toBe(prod.trayIcon);
  });

  it("keeps the prod user data directory of earlier releases", () => {
    expect(CHANNEL_PROFILES.prod.userDataDir).toBe("zulv");
  });
});
