import { describe, expect, it } from "vite-plus/test";
import { escapePiValue, piMcpEnv } from "./mcpExtension.ts";

describe("escapePiValue", () => {
  it("keeps pi from interpolating variables or running commands", () => {
    expect(escapePiValue("Bearer abc")).toBe("Bearer abc");
    expect(escapePiValue("$HOME/${X}")).toBe("$$HOME/$${X}");
    expect(escapePiValue("!rm -rf /")).toBe("$!rm -rf /");
    expect(escapePiValue("a!b")).toBe("a!b");
  });
});

describe("piMcpEnv", () => {
  it("passes HTTP and stdio servers and drops SSE, which pi rejects", () => {
    expect(
      JSON.parse(
        piMcpEnv([
          {
            type: "http",
            name: "zulv",
            url: "http://127.0.0.1/mcp",
            headers: [{ name: "A", value: "$x" }],
          },
          { type: "sse", name: "old", url: "https://a.example/sse", headers: [] },
          {
            type: "stdio",
            name: "local",
            command: "/bin/node",
            args: ["launch.mjs"],
            env: [{ name: "K", value: "!v" }],
          },
        ]),
      ),
    ).toEqual([
      { name: "zulv", url: "http://127.0.0.1/mcp", headers: { A: "$$x" } },
      { name: "local", command: "/bin/node", args: ["launch.mjs"], env: { K: "$!v" } },
    ]);
  });
});
