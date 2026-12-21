import { describe, expect, it } from "vite-plus/test";
import { isAltSendEvent, shouldSteer } from "./busySend.ts";

const key = (init: Partial<Parameters<typeof isAltSendEvent>[0]> = {}) => ({
  key: "Enter",
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  isComposing: false,
  ...init,
});

describe("isAltSendEvent", () => {
  it("is ⌘⇧↵ on macOS and Ctrl+Shift+↵ elsewhere", () => {
    expect(isAltSendEvent(key({ metaKey: true, shiftKey: true }), true)).toBe(true);
    expect(isAltSendEvent(key({ ctrlKey: true, shiftKey: true }), true)).toBe(false);
    expect(isAltSendEvent(key({ ctrlKey: true, shiftKey: true }), false)).toBe(true);
    expect(isAltSendEvent(key({ shiftKey: true }), true)).toBe(false);
    expect(isAltSendEvent(key({ metaKey: true }), true)).toBe(false);
    expect(isAltSendEvent(key({ metaKey: true, shiftKey: true, isComposing: true }), true)).toBe(
      false,
    );
  });
});

describe("shouldSteer", () => {
  it("follows the preference only while a steerable turn runs", () => {
    const base = { busy: true, steerable: true, preference: "steer" as const, alt: false };
    expect(shouldSteer(base)).toBe(true);
    expect(shouldSteer({ ...base, alt: true })).toBe(false);
    expect(shouldSteer({ ...base, preference: "queue" })).toBe(false);
    expect(shouldSteer({ ...base, preference: "queue", alt: true })).toBe(true);
    expect(shouldSteer({ ...base, steerable: false })).toBe(false);
    expect(shouldSteer({ ...base, busy: false })).toBe(false);
  });
});
