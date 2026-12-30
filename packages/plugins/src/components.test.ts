import { describe, expect, it } from "vite-plus/test";
import { parseHooksConfig } from "./hooks.ts";
import { deliveredServerName, MAX_SERVER_NAME, uniqueNames } from "./names.ts";
import { parseSkillFile } from "./skills.ts";
import { isValidCommandToken, schemaUrl } from "./spec.ts";
import { effectsChanged, pluginEffects } from "./summary.ts";

describe("parseHooksConfig", () => {
  const hooks = (value: unknown) =>
    JSON.stringify({ $schema: schemaUrl("1.1.0", "hooks"), hooks: value });

  it("reads handlers and skips unknown events and bad handlers", () => {
    const result = parseHooksConfig(
      hooks({
        PreToolUse: [
          { command: "./hooks/check", args: ["--policy", "${PLUGIN_ROOT}/p.json"] },
          { command: "bash -c x" },
          { command: "x", timeout: 3 },
        ],
        Stop: [{ command: "node" }],
        OnSave: [{ command: "x" }],
        PostToolUse: [],
      }),
      "1.1.0",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.handlers).toEqual([
      {
        event: "PreToolUse",
        command: "./hooks/check",
        args: ["--policy", "${PLUGIN_ROOT}/p.json"],
      },
      { event: "Stop", command: "node", args: [] },
    ]);
    expect(result.issues).toHaveLength(4);
  });

  it("does not accept hooks for 1.0.0 plugins", () => {
    expect(parseHooksConfig(hooks({}), "1.0.0").ok).toBe(false);
    expect(
      parseHooksConfig(
        JSON.stringify({
          $schema: "https://agent-plugins.org/schemas/1.0.0/hooks.schema.json",
          hooks: {},
        }),
        "1.1.0",
      ).ok,
    ).toBe(false);
  });
});

describe("parseSkillFile", () => {
  it("reads name and description, including folded YAML", () => {
    expect(
      parseSkillFile(
        "---\nname: deploy\ndescription: >-\n  Ship it.\n  Carefully.\n---\n# Body\n",
        "deploy",
      ),
    ).toEqual({ ok: true, skill: { name: "deploy", description: "Ship it. Carefully." } });
  });

  it("rejects missing frontmatter, wrong names and bad fields", () => {
    expect(parseSkillFile("# no frontmatter", "x").ok).toBe(false);
    expect(parseSkillFile("---\nname: other\ndescription: d\n---\n", "x").ok).toBe(false);
    expect(parseSkillFile("---\nname: Bad\ndescription: d\n---\n", "Bad").ok).toBe(false);
    expect(parseSkillFile("---\nname: x\n---\n", "x").ok).toBe(false);
    expect(parseSkillFile("---\nname: x\ndescription: d\nmetadata:\n  n: 1\n---\n", "x").ok).toBe(
      false,
    );
    expect(parseSkillFile("---\nname: x\ndescription: [\n---\n", "x").ok).toBe(false);
  });
});

describe("isValidCommandToken", () => {
  it("takes a bare name or a contained ./ path", () => {
    for (const command of ["node", "npx", "./bin/server", "./bin/my server", "uvx.exe"])
      expect(isValidCommandToken(command)).toBe(true);
    for (const command of [
      "",
      "npx -y x",
      "/usr/bin/node",
      "bin/x",
      "../x",
      "./../x",
      "./",
      "C:\\x",
    ])
      expect(isValidCommandToken(command)).toBe(false);
  });
});

describe("delivered server names", () => {
  it("keeps only [A-Za-z0-9_] and caps the length with a stable suffix", () => {
    expect(deliveredServerName("acme.tools", "my-server")).toBe("acme_tools_my_server");
    const long = deliveredServerName("p".repeat(60), "server");
    expect(long.length).toBe(MAX_SERVER_NAME);
    expect(deliveredServerName("p".repeat(60), "server")).toBe(long);
    expect(deliveredServerName("p".repeat(60), "other")).not.toBe(long);
  });

  it("dedupes against zulv and earlier names", () => {
    expect(uniqueNames(["a_b", "a_b", "zulv", "A_B"])).toEqual(["a_b", "a_b_2", "zulv_2", "A_B_3"]);
  });
});

describe("pluginEffects", () => {
  it("lists commands and URLs and spots changes", () => {
    const before = pluginEffects({
      servers: [
        { name: "s", type: "stdio", command: "node", args: ["a"], env: {} },
        { name: "r", type: "streamable-http", url: "https://a.example", headers: {} },
      ],
      hooks: [{ event: "Stop", command: "./h", args: [] }],
    });
    expect(before).toEqual([
      { kind: "command", source: "mcp:s", command: "node", args: ["a"] },
      { kind: "url", source: "mcp:r", url: "https://a.example" },
      { kind: "command", source: "hook:Stop", command: "./h", args: [] },
    ]);
    expect(effectsChanged(before, [...before])).toBe(false);
    expect(effectsChanged(before, before.slice(1))).toBe(true);
    expect(
      effectsChanged(before, [
        { kind: "command", source: "mcp:s", command: "node", args: ["b"] },
        ...before.slice(1),
      ]),
    ).toBe(true);
  });
});
