import type { MessageRef, RpcErrorCode } from "@zulv/contracts";
import { messageText } from "./messages.ts";

export class RpcError extends Error {
  override readonly name = "RpcError";
  readonly code: RpcErrorCode;
  /** 需要按界面语言翻译时的 key;message 仍是英文兜底。 */
  readonly ref: MessageRef | undefined;

  constructor(code: RpcErrorCode, message: string | MessageRef) {
    super(typeof message === "string" ? message : messageText(message));
    this.code = code;
    this.ref = typeof message === "string" ? undefined : message;
  }
}
