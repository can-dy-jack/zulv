/**
 * 一条消息文字的上限(UTF-8 字节)。服务端 WebSocket 单帧上限 1 MiB、发消息不分块,超了会直接断开连接;
 * 这里留出 JSON 转义的余量,也免得几万 token 的内容整个塞进上下文。
 */
export const MAX_MESSAGE_BYTES = 256 * 1024;

export function isMessageTooLong(text: string): boolean {
  // 一个 UTF-16 码元最多编成 3 字节,短文本不用真的编码
  if (text.length * 3 <= MAX_MESSAGE_BYTES) return false;
  return new TextEncoder().encode(text).length > MAX_MESSAGE_BYTES;
}
