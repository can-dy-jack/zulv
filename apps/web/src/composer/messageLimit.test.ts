import { describe, expect, it } from "vite-plus/test";
import { isMessageTooLong, MAX_MESSAGE_BYTES } from "./messageLimit.ts";

describe("isMessageTooLong", () => {
  it("counts UTF-8 bytes, not characters", () => {
    expect(isMessageTooLong("x".repeat(MAX_MESSAGE_BYTES))).toBe(false);
    expect(isMessageTooLong("x".repeat(MAX_MESSAGE_BYTES + 1))).toBe(true);
    const chars = Math.floor(MAX_MESSAGE_BYTES / 3);
    expect(isMessageTooLong("中".repeat(chars))).toBe(false);
    expect(isMessageTooLong("中".repeat(chars + 1))).toBe(true);
  });
});
