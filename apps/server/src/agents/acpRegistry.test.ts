import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  createAcpRegistry,
  parseRegistryAgent,
  parseRegistryBinaryAgent,
  parseRegistryListing,
  searchRank,
} from "./acpRegistry.ts";
import { tempDir } from "../../test/helpers.ts";

const entry = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: id.toUpperCase(),
  version: "1.0.0",
  description: `The ${id} agent`,
  authors: ["Acme"],
  website: "https://example.com/" + id,
  repository: "https://github.com/acme/" + id,
  distribution: { npx: { package: `@acme/${id}@1.2.3`, args: ["--acp"], env: { A: "1" } } },
  ...extra,
});

const index = (...agents: unknown[]) => JSON.stringify({ version: "1.0.0", agents });

const respond =
  (body: string, status = 200) =>
  () =>
    Promise.resolve(new Response(body, { status }));

describe("parseRegistryAgent", () => {
  it("keeps npx agents with an exact version", () => {
    expect(parseRegistryAgent(entry("auggie"))).toMatchObject({
      id: "auggie",
      package: "@acme/auggie",
      packageVersion: "1.2.3",
      args: ["--acp"],
      env: { A: "1" },
      website: "https://example.com/auggie",
    });
  });

  it("strips a leading v from the version", () => {
    const agent = parseRegistryAgent(
      entry("a", { distribution: { npx: { package: "tool@v2.0.0" } } }),
    );
    expect(agent).toMatchObject({ package: "tool", packageVersion: "2.0.0", args: [], env: {} });
  });

  it("drops uvx only agents, binary agents without a usable target, and unpinned or malformed packages", () => {
    expect(parseRegistryAgent(entry("a", { distribution: { binary: {} } }))).toBeNull();
    expect(
      parseRegistryAgent(entry("a", { distribution: { uvx: { package: "x==1.0.0" } } })),
    ).toBeNull();
    expect(
      parseRegistryAgent(entry("a", { distribution: { npx: { package: "tool" } } })),
    ).toBeNull();
    expect(
      parseRegistryAgent(entry("a", { distribution: { npx: { package: "tool@latest" } } })),
    ).toBeNull();
    expect(
      parseRegistryAgent(entry("a", { distribution: { npx: { package: "tool@^1.0.0" } } })),
    ).toBeNull();
    expect(parseRegistryAgent(entry("../x"))).toBeNull();
    expect(parseRegistryAgent("nope")).toBeNull();
  });

  it("keeps only https links without credentials", () => {
    const agent = parseRegistryAgent(
      entry("a", { website: "http://example.com", repository: "https://u:p@example.com/x" }),
    );
    expect(agent).toMatchObject({ website: null, repository: null });
  });
});

describe("parseRegistryAgent with a binary distribution", () => {
  const sha = "b".repeat(64);
  const target = (extra: Record<string, unknown> = {}) => ({
    archive: "https://example.com/tool.tar.gz",
    sha256: sha,
    cmd: "./tool",
    args: ["acp"],
    ...extra,
  });

  it("lists agents with extractable binary targets, keeping a checksum only when one is given", () => {
    const agent = parseRegistryAgent(
      entry("goose", {
        version: "1.63.0",
        distribution: {
          binary: {
            "darwin-aarch64": target(),
            "linux-x86_64": target({ archive: "https://example.com/tool.zip" }),
            "darwin-x86_64": target({ sha256: undefined }),
            "linux-aarch64": target({ archive: "https://example.com/tool.exe" }),
            "windows-x86_64": target({ env: { A: "1" } }),
          },
        },
      }),
    );
    expect(agent).toMatchObject({
      id: "goose",
      distribution: "binary",
      package: "goose",
      packageVersion: "1.63.0",
      args: [],
      env: {},
    });
    expect(Object.keys(agent?.binary ?? {}).sort()).toEqual([
      "darwin-aarch64",
      "darwin-x86_64",
      "linux-x86_64",
    ]);
    expect(agent?.binary?.["darwin-aarch64"]?.sha256).toBe(sha);
    expect(agent?.binary?.["darwin-x86_64"]?.sha256).toBeUndefined();
  });

  it("accepts a target without a checksum but not one with a malformed checksum", () => {
    expect(
      parseRegistryAgent(
        entry("junie", {
          distribution: { binary: { "darwin-aarch64": target({ sha256: undefined }) } },
        }),
      ),
    ).toMatchObject({ distribution: "binary" });
    expect(
      parseRegistryAgent(
        entry("bad", {
          distribution: { binary: { "darwin-aarch64": target({ sha256: "not-a-sha" }) } },
        }),
      ),
    ).toBeNull();
  });

  it("drops binary agents with no extractable target", () => {
    expect(
      parseRegistryAgent(
        entry("raw", {
          distribution: { binary: { "darwin-aarch64": target({ archive: "https://x.io/raw" }) } },
        }),
      ),
    ).toBeNull();
  });

  it("prefers npx when both are offered", () => {
    expect(
      parseRegistryAgent(
        entry("both", {
          distribution: {
            npx: { package: "both@2.0.0" },
            binary: { "darwin-aarch64": target() },
          },
        }),
      ),
    ).toMatchObject({ distribution: "npx", package: "both", packageVersion: "2.0.0" });
  });
});

describe("parseRegistryBinaryAgent", () => {
  const sha = "a".repeat(64);
  it("keeps binary targets with valid sha256, safe cmd, and optional args", () => {
    const parsed = parseRegistryBinaryAgent(
      entry("antigravity-acp", {
        version: "1.5.29",
        distribution: {
          binary: {
            "darwin-aarch64": {
              archive: "https://storage.googleapis.com/example/cli.tar.gz",
              sha256: sha.toUpperCase(),
              cmd: "./antigravity",
              args: ["acp", "--process-per-session"],
            },
            "bad-sha": {
              archive: "https://example.com/a.tar.gz",
              sha256: "not-a-sha",
              cmd: "./a",
            },
            // 内置预设的升级只信带校验和的目标
            "no-sha": { archive: "https://example.com/a.tar.gz", cmd: "./a" },
            "bad-cmd": {
              archive: "https://example.com/a.tar.gz",
              sha256: sha,
              cmd: "../escape",
            },
            "bad-url": {
              archive: "http://example.com/a.tar.gz",
              sha256: sha,
              cmd: "./a",
            },
          },
        },
      }),
    );
    expect(parsed).toEqual({
      id: "antigravity-acp",
      name: "ANTIGRAVITY-ACP",
      version: "1.5.29",
      binary: {
        "darwin-aarch64": {
          archive: "https://storage.googleapis.com/example/cli.tar.gz",
          sha256: sha,
          cmd: "./antigravity",
          args: ["acp", "--process-per-session"],
        },
      },
    });
  });

  it("exposes binary entries through findBinary and lists them in search", async () => {
    const body = index(
      entry("antigravity-acp", {
        version: "1.5.29",
        distribution: {
          binary: {
            "darwin-aarch64": {
              archive: "https://storage.googleapis.com/example/cli.tar.gz",
              sha256: sha,
              cmd: "./antigravity",
              args: ["acp"],
            },
          },
        },
      }),
    );
    const registry = createAcpRegistry({ fetch: respond(body) });
    expect(await registry.search("")).toMatchObject([
      { id: "antigravity-acp", distribution: "binary" },
    ]);
    expect(await registry.findBinary("antigravity-acp")).toMatchObject({
      id: "antigravity-acp",
      version: "1.5.29",
    });
    expect(await registry.findBinary("missing")).toBeNull();
  });
});

describe("searchRank", () => {
  const agent = parseRegistryAgent(entry("qwen-code"))!;
  it("ranks exact, prefix, token and description matches", () => {
    expect(searchRank(agent, "qwen-code")).toBe(0);
    expect(searchRank(agent, "qwen")).toBe(10);
    expect(searchRank(agent, "code")).toBe(20);
    expect(searchRank(agent, "wen")).toBe(30);
    expect(searchRank(agent, "acme")).toBe(40);
    expect(searchRank(agent, "agent")).toBe(50);
    expect(searchRank(agent, "zzz")).toBeUndefined();
    expect(searchRank(agent, "")).toBe(100);
  });
});

describe("registry versions", () => {
  it("knows the version of binary and uvx entries that cannot be installed", async () => {
    const body = index(
      entry("npxer", { version: "1.0.0" }),
      entry("binary", { version: "3.10.0", distribution: { binary: { "darwin-aarch64": {} } } }),
      entry("bad id!", { version: "9.9.9" }),
    );
    const registry = createAcpRegistry({ fetch: respond(body) });
    expect(await registry.version("binary")).toBe("3.10.0");
    expect(await registry.version("npxer")).toBe("1.0.0");
    expect(await registry.version("bad id!")).toBeNull();
    expect(await registry.version("missing")).toBeNull();
    // 搜索仍然只列能装的
    expect((await registry.search("")).map((agent) => agent.id)).toEqual(["npxer"]);
  });
});
describe("registry client", () => {
  const body = index(entry("alpha"), entry("beta"), entry("bin", { distribution: { binary: {} } }));

  it("searches, skips excluded ids and applies the limit", async () => {
    const registry = createAcpRegistry({ fetch: respond(body) });
    expect((await registry.search("")).map((agent) => agent.id)).toEqual(["alpha", "beta"]);
    expect(
      (await registry.search("", { exclude: new Set(["alpha"]) })).map((agent) => agent.id),
    ).toEqual(["beta"]);
    expect(await registry.search("", { limit: 1 })).toHaveLength(1);
    expect((await registry.search("bet")).map((agent) => agent.id)).toEqual(["beta"]);
  });

  it("reuses a recent index for search but prepare can ask for a fresh one", async () => {
    let calls = 0;
    let time = 0;
    const registry = createAcpRegistry({
      fetch: () => {
        calls += 1;
        return Promise.resolve(new Response(body));
      },
      now: () => time,
    });
    await registry.search("");
    await registry.search("a");
    expect(calls).toBe(1);
    await registry.find("alpha", { fresh: true });
    expect(calls).toBe(2);
    time = 6 * 60_000;
    await registry.search("");
    expect(calls).toBe(3);
  });

  it("shares one download between concurrent callers", async () => {
    let calls = 0;
    const registry = createAcpRegistry({
      fetch: () => {
        calls += 1;
        return Promise.resolve(new Response(body));
      },
    });
    await Promise.all([registry.search(""), registry.search(""), registry.find("alpha")]);
    expect(calls).toBe(1);
  });

  it("falls back to the copy on disk when the network fails", async () => {
    const cachePath = join(tempDir("zulv-registry-"), "registry.json");
    const online = createAcpRegistry({ fetch: respond(body), cachePath });
    await online.search("");
    const offline = createAcpRegistry({
      fetch: () => Promise.reject(new Error("offline")),
      cachePath,
    });
    expect((await offline.search("")).map((agent) => agent.id)).toEqual(["alpha", "beta"]);
  });

  it("fails without a usable copy, and on bad responses", async () => {
    await expect(
      createAcpRegistry({ fetch: () => Promise.reject(new Error("offline")) }).search(""),
    ).rejects.toThrow(/offline/);
    await expect(createAcpRegistry({ fetch: respond("x", 500) }).search("")).rejects.toThrow(/500/);
    await expect(createAcpRegistry({ fetch: respond("{}") }).search("")).rejects.toThrow(/format/);
    const cachePath = join(tempDir("zulv-registry-"), "registry.json");
    writeFileSync(cachePath, "not json");
    await expect(
      createAcpRegistry({ fetch: respond("x", 503), cachePath }).search(""),
    ).rejects.toThrow(/503/);
  });
});

describe("parseRegistryListing", () => {
  it("keeps entries zulv cannot install, with the distribution kinds they declare", () => {
    const uvx = entry("pyagent", { distribution: { uvx: { package: "pyagent==1.0.0" } } });
    expect(parseRegistryAgent(uvx)).toBeNull();
    expect(parseRegistryListing(uvx)).toMatchObject({ id: "pyagent", kinds: ["uvx"], agent: null });

    const bareExecutable = entry("muse", {
      distribution: { binary: { "linux-x86_64": { archive: "https://x.io/muse", cmd: "./muse" } } },
    });
    expect(parseRegistryListing(bareExecutable)).toMatchObject({ kinds: ["binary"], agent: null });

    const npx = parseRegistryListing(entry("alpha"));
    expect(npx).toMatchObject({ id: "alpha", kinds: ["npx"], authors: ["Acme"] });
    expect(npx?.agent?.package).toBe("@acme/alpha");
  });

  it("drops records without a valid id, name or version", () => {
    expect(parseRegistryListing(entry("Bad Id"))).toBeNull();
    expect(parseRegistryListing({ ...entry("a"), name: "" })).toBeNull();
    expect(parseRegistryListing({ ...entry("a"), version: "../x" })).toBeNull();
    expect(parseRegistryListing(null)).toBeNull();
  });
});
