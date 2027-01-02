import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { createOmpQuotaProbe, parseOmpQuota, supportsOmpUsage } from "./omp.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const tempDir = (): string => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "zulv-omp-usage-"));
  tempDirs.push(dir);
  return dir;
};

const limit = (windowId: string, usedFraction: number, status = "ok") => ({
  id: `stencil:${windowId}`,
  window: { id: windowId, resetsAt: 1798914177000 },
  amount: { usedFraction, unit: "percent" },
  status,
});

// 形状按 omp 19.9.0 的 `packages/ai/src/usage/stencil.ts` 写,没有用订阅账号实测过
const RESPONSE = {
  generatedAt: 1798896195924,
  reports: [
    {
      provider: "stencil",
      limits: [limit("30d", 0.5), limit("7d", 1.02, "exhausted"), limit("5h", 0.1234)],
      metadata: { subscriptionPlan: "Pro", planStatus: "active", email: "a@example.com" },
    },
  ],
  accountsWithoutUsage: [],
  disabledCredentials: [],
};

const parse = (response: unknown) => parseOmpQuota("omp", "omp", response, 1);

describe("parseOmpQuota", () => {
  it("reads the omp pass windows in a stable order", () => {
    expect(parse(RESPONSE)).toEqual({
      agentId: "omp",
      provider: "omp",
      checkedAt: 1,
      status: "ok",
      accountType: "subscription",
      planType: "Pro",
      email: "a@example.com",
      primary: {
        id: "ompPassFiveHour",
        usedPercent: 12.3,
        windowDurationMins: 300,
        resetsAt: 1798914177,
      },
      secondary: {
        id: "ompPassWeekly",
        usedPercent: 100,
        windowDurationMins: 10080,
        resetsAt: 1798914177,
        limited: true,
      },
      extra: [
        {
          id: "ompPassMedia",
          usedPercent: 50,
          windowDurationMins: 43200,
          resetsAt: 1798914177,
        },
      ],
    });
  });

  it("tells apart no sign-in, a failed fetch and an account without a pass", () => {
    expect(parse({ reports: [], accountsWithoutUsage: [] }).status).toBe("unauthenticated");
    expect(parse({ reports: [], accountsWithoutUsage: [{ provider: "stencil" }] }).status).toBe(
      "error",
    );
    expect(
      parse({ reports: [{ provider: "stencil", limits: [], metadata: { planStatus: "none" } }] })
        .status,
    ).toBe("unsupported");
    // 别的 Provider 的报告不算 omp pass
    expect(parse({ reports: [{ provider: "opencode-go", limits: [] }] }).status).toBe(
      "unauthenticated",
    );
  });

  it("shows unmetered accounts as unlimited", () => {
    const quota = parse({
      reports: [{ provider: "stencil", limits: [], notes: ["Usage is not metered."] }],
    });
    expect(quota).toMatchObject({ status: "ok", credits: { unlimited: true } });
  });
});

describe("omp quota probe", () => {
  it("accepts only versions that have omp pass usage", () => {
    expect(supportsOmpUsage("omp/19.8.0\n")).toBe(true);
    expect(supportsOmpUsage("omp/20.0.1")).toBe(true);
    expect(supportsOmpUsage("omp/19.7.9")).toBe(false);
    expect(supportsOmpUsage("")).toBe(false);
  });

  const fakeOmp = (version: string) => {
    const dir = tempDir();
    const file = path.join(dir, "omp");
    const marker = path.join(dir, "ran-usage");
    writeFileSync(
      file,
      `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 'omp/${version}'; exit 0; fi\n` +
        `echo "$@" > '${marker}'\necho '${JSON.stringify(RESPONSE)}'\n`,
    );
    chmodSync(file, 0o755);
    return { file, marker };
  };
  const target = (file: string) => ({ agentId: "omp", provider: "omp", command: [file, "acp"] });

  it.skipIf(process.platform === "win32")("queries omp pass usage", async () => {
    const { file } = fakeOmp("19.9.0");
    await expect(createOmpQuotaProbe().probe(target(file))).resolves.toMatchObject({
      status: "ok",
      planType: "Pro",
    });
  });

  it.skipIf(process.platform === "win32")(
    "never passes `usage` to an omp that would treat it as a prompt",
    async () => {
      const { file, marker } = fakeOmp("19.7.0");
      await expect(createOmpQuotaProbe().probe(target(file))).resolves.toMatchObject({
        status: "unsupported",
      });
      expect(existsSync(marker)).toBe(false);
    },
  );
});
