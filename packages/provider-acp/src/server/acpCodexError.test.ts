import { describe, expect, it } from "vite-plus/test";
import { parseCodexError } from "./acpCodexError.ts";

describe("parseCodexError", () => {
  it("重连:次数取自 message,原因取 additionalDetails", () => {
    expect(
      parseCodexError({
        codex: {
          error: {
            message: "Reconnecting... 2/5",
            additionalDetails: "stream disconnected before completion: error sending request",
            codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } },
            turnId: "t1",
            willRetry: true,
          },
        },
      }),
    ).toEqual({
      text: "stream disconnected before completion: error sending request",
      willRetry: true,
      attempt: 2,
      maxAttempts: 5,
    });
  });

  it("没有次数的重连、不重试的错误", () => {
    expect(
      parseCodexError({
        codex: { error: { message: "Reconnecting... waiting for network", willRetry: true } },
      }),
    ).toEqual({ text: "Reconnecting... waiting for network", willRetry: true });
    expect(
      parseCodexError({ codex: { error: { message: "  boom  ", willRetry: false, turnId: "x" } } }),
    ).toEqual({ text: "boom", willRetry: false });
  });

  it("别的 _meta 不是错误", () => {
    expect(parseCodexError({ codex: { threadStatus: { type: "idle" } } })).toBeNull();
    expect(parseCodexError({ codex: { error: { message: "" } } })).toBeNull();
    expect(parseCodexError(undefined)).toBeNull();
  });
});
