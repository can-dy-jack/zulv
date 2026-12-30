import { describe, expect, it } from "vite-plus/test";
import { isValidPluginName, parseManifest, pluginTitle } from "./manifest.ts";
import { schemaUrl } from "./spec.ts";

const manifest = (fields: Record<string, unknown>) =>
  JSON.stringify({ $schema: schemaUrl("1.1.0", "plugin"), name: "demo", ...fields });

describe("isValidPluginName", () => {
  it("accepts the spec's valid examples and rejects the invalid ones", () => {
    for (const name of ["my-plugin", "acme.tools", "lint3r", "a"])
      expect(isValidPluginName(name)).toBe(true);
    for (const name of [
      "My-Plugin",
      "-start",
      "has--double",
      "too.many..dots",
      "",
      "end-",
      "x".repeat(65),
    ])
      expect(isValidPluginName(name)).toBe(false);
  });
});

describe("parseManifest", () => {
  it("reads a full 1.1.0 manifest", () => {
    const result = parseManifest(
      manifest({
        displayName: "Demo",
        version: "1.2.0",
        author: { name: "A", email: "a@example.com" },
        keywords: ["x"],
        extensions: { "com.example.client": { setting: true } },
      }),
    );
    expect(result).toEqual({
      ok: true,
      manifest: {
        specVersion: "1.1.0",
        name: "demo",
        displayName: "Demo",
        version: "1.2.0",
        author: { name: "A", email: "a@example.com" },
        keywords: ["x"],
      },
      warnings: [],
    });
  });

  it("accepts 1.0.0", () => {
    const result = parseManifest(
      JSON.stringify({ $schema: schemaUrl("1.0.0", "plugin"), name: "old" }),
    );
    expect(result.ok && result.manifest.specVersion).toBe("1.0.0");
  });

  it("reports and ignores unknown top-level fields", () => {
    const result = parseManifest(manifest({ commands: ["x"] }));
    expect(result.ok).toBe(true);
    expect(result.ok && result.warnings).toEqual([
      'plugin.json has an unknown field "commands"; it is ignored.',
    ]);
    expect(result.ok && "commands" in result.manifest).toBe(false);
  });

  it("rejects unsupported versions, bad names and wrong types", () => {
    expect(
      parseManifest(
        JSON.stringify({
          $schema: "https://agent-plugins.org/schemas/9.0.0/plugin.schema.json",
          name: "a",
        }),
      ).ok,
    ).toBe(false);
    expect(parseManifest(JSON.stringify({ name: "a" })).ok).toBe(false);
    expect(parseManifest(manifest({ name: "Bad" })).ok).toBe(false);
    expect(parseManifest(manifest({ version: 1 })).ok).toBe(false);
    expect(parseManifest(manifest({ keywords: "x" })).ok).toBe(false);
    expect(parseManifest(manifest({ author: { name: "a", twitter: "b" } })).ok).toBe(false);
    expect(parseManifest(manifest({ extensions: { client: {} } })).ok).toBe(false);
    expect(parseManifest(manifest({ extensions: { "com.x": 1 } })).ok).toBe(false);
    expect(parseManifest("[]").ok).toBe(false);
    expect(parseManifest("{").ok).toBe(false);
  });

  it("does not validate URLs or versions beyond their type", () => {
    expect(parseManifest(manifest({ version: "latest", homepage: "not a url" })).ok).toBe(true);
  });
});

describe("pluginTitle", () => {
  it("prefers a nonblank displayName", () => {
    expect(pluginTitle({ name: "a", displayName: " A " })).toBe("A");
    expect(pluginTitle({ name: "a", displayName: "  " })).toBe("a");
    expect(pluginTitle({ name: "a" })).toBe("a");
  });
});
