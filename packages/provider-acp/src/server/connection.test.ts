import { once } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vite-plus/test";
import { AcpConnection, errorDetail } from "./connection.ts";

function createConnection() {
  const inbound = new PassThrough();
  const outbound = new PassThrough();
  const connection = new AcpConnection({
    input: inbound,
    output: outbound,
    close: () => {
      inbound.destroy();
      outbound.destroy();
    },
  });

  return { connection, inbound, outbound };
}

describe("errorDetail", () => {
  it("reads strings and common fields, else a JSON prefix", () => {
    expect(errorDetail(undefined)).toBe("");
    expect(errorDetail("boom")).toBe("boom");
    expect(errorDetail({ reason: "no creds" })).toBe("no creds");
    expect(errorDetail({ code: 1 })).toBe('{"code":1}');
    expect(errorDetail("x".repeat(400))).toHaveLength(301);
  });
});

describe("AcpConnection when the agent process exits", () => {
  const exitWith = (script: string) =>
    new AcpConnection({ command: process.execPath, args: ["-e", script] }).request("initialize");

  it("adds the last stderr line to the exit error", async () => {
    await expect(
      exitWith('console.error("warming up\\nneeds a terminal; use -p"); process.exit(2)'),
    ).rejects.toThrow("agent exited: code=2, signal=null: needs a terminal; use -p");
  });

  it("keeps the plain message when the agent said nothing", async () => {
    await expect(exitWith("process.exit(3)")).rejects.toThrow(
      /^agent exited: code=3, signal=null$/,
    );
  });
});

describe("AcpConnection", () => {
  it("matches responses by id even when they arrive out of order", async () => {
    const { connection, inbound } = createConnection();

    try {
      const first = connection.request<{ value: string }>("first");
      const second = connection.request<{ value: string }>("second");

      inbound.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          result: { value: "second" },
        })}\n`,
      );
      inbound.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: { value: "first" },
        })}\n`,
      );

      await expect(Promise.all([first, second])).resolves.toEqual([
        { value: "first" },
        { value: "second" },
      ]);
    } finally {
      connection.close();
    }
  });

  it("rejects a request when the response contains an error", async () => {
    const { connection, inbound } = createConnection();

    try {
      const request = connection.request("fail");
      inbound.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          error: { code: -32600, message: "bad request" },
        })}\n`,
      );

      await expect(request).rejects.toThrow("-32600: bad request");
    } finally {
      connection.close();
    }
  });

  it("appends error.data to the error message", async () => {
    const { connection, inbound } = createConnection();

    try {
      const request = connection.request("fail");
      inbound.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          error: {
            code: -32603,
            message: "Internal error",
            data: { details: "Authentication required" },
          },
        })}\n`,
      );

      await expect(request).rejects.toThrow("-32603: Internal error (Authentication required)");
    } finally {
      connection.close();
    }
  });

  it("sends notifications without an id", async () => {
    const { connection, outbound } = createConnection();

    try {
      const data = once(outbound, "data");
      connection.notify("session/cancel", { sessionId: "session-1" });

      const [chunk] = await data;
      const message = JSON.parse(String(chunk)) as Record<string, unknown>;

      expect(message).toEqual({
        jsonrpc: "2.0",
        method: "session/cancel",
        params: { sessionId: "session-1" },
      });
      expect(message).not.toHaveProperty("id");
    } finally {
      connection.close();
    }
  });

  it("replies to agent requests with the same id", async () => {
    const { connection, inbound, outbound } = createConnection();

    try {
      connection.onRequest((_message, reply) => {
        reply({ outcome: { outcome: "cancelled" } });
      });

      const data = once(outbound, "data");
      inbound.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 7,
          method: "session/request_permission",
          params: {},
        })}\n`,
      );

      const [chunk] = await data;
      const message = JSON.parse(String(chunk)) as Record<string, unknown>;

      expect(message).toEqual({
        jsonrpc: "2.0",
        id: 7,
        result: { outcome: { outcome: "cancelled" } },
      });
    } finally {
      connection.close();
    }
  });
});
