import { describe, expect, it } from "vite-plus/test";
import type { McpServerConfig } from "@zulv/provider-core/server/adapter";
import { acpMcpServers } from "./acpMcp.ts";

const servers: McpServerConfig[] = [
  {
    type: "http",
    name: "zulv",
    url: "http://127.0.0.1:1/mcp",
    headers: [{ name: "A", value: "1" }],
  },
  { type: "sse", name: "events", url: "https://a.example/sse", headers: [] },
  {
    type: "stdio",
    name: "local",
    command: "/usr/bin/node",
    args: ["launch.mjs", "x"],
    env: [{ name: "K", value: "v" }],
  },
];

describe("acpMcpServers", () => {
  it("always passes stdio, and HTTP / SSE only when declared", () => {
    expect(acpMcpServers(servers, undefined)).toEqual([
      {
        name: "local",
        command: "/usr/bin/node",
        args: ["launch.mjs", "x"],
        env: [{ name: "K", value: "v" }],
      },
    ]);
    expect(acpMcpServers(servers, { http: true }).map((server) => server.name)).toEqual([
      "zulv",
      "local",
    ]);
    expect(acpMcpServers(servers, { http: true, sse: true }).map((server) => server.name)).toEqual([
      "zulv",
      "events",
      "local",
    ]);
    expect(acpMcpServers(servers, { http: true }, {})[0]).toEqual({
      type: "http",
      name: "zulv",
      url: "http://127.0.0.1:1/mcp",
      headers: [{ name: "A", value: "1" }],
    });
  });

  it("drops SSE for agents that fail on it even when they declare it", () => {
    expect(
      acpMcpServers(servers, { http: true, sse: true }, { sse: false }).map(
        (server) => server.name,
      ),
    ).toEqual(["zulv", "local"]);
  });
});
