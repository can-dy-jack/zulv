import type { AcpConnectionStreams } from "@zulv/provider-acp/server/connection";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";

interface Frame {
  readonly id?: number;
  readonly method?: string;
  readonly result?: unknown;
}
interface Recorded {
  readonly direction: "inbound" | "outbound";
  readonly frame: Frame;
}

export function loadRecording(path: string): Recorded[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const entry = JSON.parse(line) as { direction: Recorded["direction"]; line: string };
      return { direction: entry.direction, frame: JSON.parse(entry.line) as Frame };
    });
}

/**
 * 用录下来的真实 ACP 帧回放一个 agent。手写的协议帧是在猜线上行为,录制的才是事实。
 * 只重写"对我方请求的响应"的 id;agent 主动发来的请求和通知原样回放。
 */
export function createReplayTransport(recording: Recorded[]): AcpConnectionStreams {
  const toClient = new PassThrough();
  const fromClient = new PassThrough();
  const send = (frame: unknown) =>
    toClient.write(`${JSON.stringify({ jsonrpc: "2.0", ...(frame as object) })}\n`);

  const inbound = recording.filter((e) => e.direction === "inbound").map((e) => e.frame);
  let cursor = 0;
  let promptId = 0;
  let waitingForReplyTo: number | null = null;

  const recordedResult = (method: string): unknown => {
    const request = recording.find((e) => e.direction === "outbound" && e.frame.method === method);
    return recording.find(
      (e) =>
        e.direction === "inbound" &&
        e.frame.method === undefined &&
        e.frame.id === request?.frame.id,
    )?.frame.result;
  };

  /** 回放到下一个需要客户端回答的请求,或回合的最终响应为止。 */
  const play = () => {
    while (cursor < inbound.length) {
      const frame = inbound[cursor++]!;
      if (frame.method === undefined) return send({ ...frame, id: promptId });
      send(frame);
      if (frame.id !== undefined) {
        waitingForReplyTo = frame.id;
        return;
      }
    }
  };

  createInterface({ input: fromClient }).on("line", (line) => {
    const message = JSON.parse(line) as Frame;
    if (message.method === undefined) {
      if (message.id !== undefined && message.id === waitingForReplyTo) {
        waitingForReplyTo = null;
        play();
      }
      return;
    }
    if (message.id === undefined) return;
    if (message.method === "session/prompt") {
      promptId = message.id;
      cursor = inbound.findIndex(
        (frame) =>
          frame.method === "session/update" || frame.method === "session/request_permission",
      );
      play();
      return;
    }
    send({ id: message.id, result: recordedResult(message.method) ?? {} });
  });

  return {
    input: toClient,
    output: fromClient,
    close: () => {
      toClient.destroy();
      fromClient.destroy();
    },
  };
}
