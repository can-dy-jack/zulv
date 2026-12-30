import { describe, expect, it } from "vite-plus/test";
import { expandPlaceholders, isValidServerCwd, mcpUrlProblem, parseMcpConfig } from "./mcp.ts";
import { schemaUrl } from "./spec.ts";

const config = (servers: Record<string, unknown>, version: "1.0.0" | "1.1.0" = "1.1.0") =>
  JSON.stringify({ $schema: schemaUrl(version, "mcp"), mcpServers: servers });

describe("parseMcpConfig", () => {
  it("reads the spec example", () => {
    const result = parseMcpConfig(
      config({
        "local-validator": {
          type: "stdio",
          command: "./bin/validator",
          args: ["--data", "${PLUGIN_DATA}/validator"],
          env: { CONFIG: "${PLUGIN_ROOT}/config.json" },
          cwd: "${PLUGIN_ROOT}",
        },
        "deployment-api": {
          type: "streamable-http",
          url: "https://deploy.example.com/mcp",
          headers: { "X-Tenant": "public-tenant" },
        },
        "legacy-events": { type: "sse", url: "https://legacy.example.com/sse" },
      }),
      "1.1.0",
    );
    expect(result).toEqual({
      ok: true,
      issues: [],
      servers: [
        {
          name: "local-validator",
          type: "stdio",
          command: "./bin/validator",
          args: ["--data", "${PLUGIN_DATA}/validator"],
          env: { CONFIG: "${PLUGIN_ROOT}/config.json" },
          cwd: "${PLUGIN_ROOT}",
        },
        {
          name: "deployment-api",
          type: "streamable-http",
          url: "https://deploy.example.com/mcp",
          headers: { "X-Tenant": "public-tenant" },
        },
        { name: "legacy-events", type: "sse", url: "https://legacy.example.com/sse", headers: {} },
      ],
    });
  });

  it("skips invalid servers and keeps the rest", () => {
    const result = parseMcpConfig(
      config({
        ok: { type: "stdio", command: "npx", args: ["-y", "x"] },
        escape: { type: "stdio", command: "../bin/server" },
        shell: { type: "stdio", command: "npx -y x" },
        badCwd: { type: "stdio", command: "x", cwd: "data" },
        reserved: { type: "stdio", command: "x", env: { PLUGIN_ROOT: "/" } },
        mixed: { type: "stdio", command: "x", url: "https://a.example" },
        plain: { type: "streamable-http", url: "http://example.com/mcp" },
        loopback: { type: "streamable-http", url: "http://127.0.0.1:3000/mcp" },
        dupHeader: { type: "sse", url: "https://a.example", headers: { A: "1", a: "2" } },
        crlf: { type: "sse", url: "https://a.example", headers: { A: "1\r\nB: 2" } },
        what: { type: "websocket", url: "wss://a.example" },
      }),
      "1.1.0",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.servers.map((server) => server.name)).toEqual(["ok", "loopback"]);
    expect(result.issues.map((issue) => issue.server)).toEqual([
      "escape",
      "shell",
      "badCwd",
      "reserved",
      "mixed",
      "plain",
      "dupHeader",
      "crlf",
      "what",
    ]);
  });

  it("disables the whole file when the version mismatches or the shape is wrong", () => {
    expect(parseMcpConfig(config({}, "1.0.0"), "1.1.0").ok).toBe(false);
    expect(parseMcpConfig(JSON.stringify({ $schema: schemaUrl("1.1.0", "mcp") }), "1.1.0").ok).toBe(
      false,
    );
    expect(
      parseMcpConfig(
        JSON.stringify({ $schema: schemaUrl("1.1.0", "mcp"), mcpServers: {}, x: 1 }),
        "1.1.0",
      ).ok,
    ).toBe(false);
    expect(parseMcpConfig("nope", "1.1.0").ok).toBe(false);
    expect(parseMcpConfig(config({}), "1.1.0")).toEqual({ ok: true, servers: [], issues: [] });
  });
});

describe("mcpUrlProblem", () => {
  it("allows HTTP only for loopback and rejects user info and fragments", () => {
    expect(mcpUrlProblem("https://a.example/mcp")).toBeNull();
    expect(mcpUrlProblem("http://localhost:1/mcp")).toBeNull();
    expect(mcpUrlProblem("http://[::1]:1/mcp")).toBeNull();
    expect(mcpUrlProblem("http://localhost.evil.com/mcp")).not.toBeNull();
    expect(mcpUrlProblem("https://u:p@a.example")).not.toBeNull();
    expect(mcpUrlProblem("https://a.example/#x")).not.toBeNull();
    expect(mcpUrlProblem("ftp://a.example")).not.toBeNull();
    expect(mcpUrlProblem("/mcp")).not.toBeNull();
  });
});

describe("isValidServerCwd", () => {
  it("takes only the three forms and refuses escapes", () => {
    for (const cwd of ["./data", "${PLUGIN_ROOT}", "${PLUGIN_ROOT}/x", "${PLUGIN_DATA}/cache"])
      expect(isValidServerCwd(cwd)).toBe(true);
    for (const cwd of [
      "data",
      "/tmp",
      "${PLUGIN_DATA}/../x",
      "./../x",
      "${HOME}",
      "${PLUGIN_ROOT}x",
    ])
      expect(isValidServerCwd(cwd)).toBe(false);
  });
});

describe("expandPlaceholders", () => {
  it("replaces both placeholders once and leaves other text alone", () => {
    expect(
      expandPlaceholders("${PLUGIN_ROOT}/a:${PLUGIN_DATA}:${HOME}:${PLUGIN_ROOT}", {
        root: "/r/${PLUGIN_DATA}",
        data: "/d",
      }),
    ).toBe("/r/${PLUGIN_DATA}/a:/d:${HOME}:/r/${PLUGIN_DATA}");
  });
});
