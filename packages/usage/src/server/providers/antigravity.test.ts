import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  antigravityQuotaProbe,
  createAntigravityQuotaProbe,
  parseAntigravityQuota,
  resolveAntigravityCli,
} from "./antigravity.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fakeCli(body: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "zulv-agy-usage-"));
  tempDirs.push(dir);
  const file = path.join(dir, "antigravity");
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
}

const SAMPLE_RESPONSE = {
  conversation_id: "",
  status: "SUCCESS",
  response:
    "Gemini Models\tWeekly Limit Remaining\t70%\t2026-12-13T01:23:58Z\nGemini Models\tFive Hour Limit Remaining\t69%\t2026-12-12T13:11:26Z\n",
  command: {
    name: "usage",
    data: {
      description: "Within each group, models share a weekly limit and a 5-hour limit.",
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.70104,
              reset_time: "2026-12-13T01:23:58Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 0.69401,
              reset_time: "2026-12-12T13:11:26Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            {
              id: "3p-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.98069,
              reset_time: "2026-12-19T08:10:54Z",
            },
            {
              id: "3p-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 0,
              reset_time: "2026-12-12T13:10:54Z",
            },
          ],
        },
      ],
    },
  },
};

describe("antigravity quota probe", () => {
  it("matches built-in antigravity and custom agy commands", () => {
    expect(
      antigravityQuotaProbe.matches({
        agentId: "antigravity",
        provider: "antigravity",
        command: ["antigravity", "acp", "--process-per-session"],
      }),
    ).toBe(true);
    expect(
      antigravityQuotaProbe.matches({
        agentId: "custom",
        provider: "custom",
        command: ["/Users/me/.local/bin/agy", "acp"],
      }),
    ).toBe(true);
    expect(
      antigravityQuotaProbe.matches({
        agentId: "codex",
        provider: "codex",
        command: ["codex-acp"],
      }),
    ).toBe(false);
  });

  it("resolves the CLI binary path while preserving custom agy or managed paths", () => {
    expect(resolveAntigravityCli(["/opt/tools/antigravity/1.5.29/antigravity", "acp"])).toBe(
      "/opt/tools/antigravity/1.5.29/antigravity",
    );
    expect(resolveAntigravityCli(["/Users/me/.local/bin/agy", "acp"])).toBe(
      "/Users/me/.local/bin/agy",
    );
    expect(resolveAntigravityCli(["other"])).toBe("antigravity");
  });

  it("attaches the models that share each group's quota", () => {
    const groups = SAMPLE_RESPONSE.command.data.groups;
    const response = {
      ...SAMPLE_RESPONSE,
      command: {
        ...SAMPLE_RESPONSE.command,
        data: {
          ...SAMPLE_RESPONSE.command.data,
          groups: [
            {
              ...groups[0],
              description: "Models within this group: Gemini Neon, Orchestrator (Neon)",
            },
            { ...groups[1], description: "Something else" },
          ],
        },
      },
    };
    const snapshot = parseAntigravityQuota("antigravity", "antigravity", response, 1);
    expect(snapshot.primary?.models).toEqual(["Gemini Neon", "Orchestrator (Neon)"]);
    expect(snapshot.secondary?.models).toEqual(["Gemini Neon", "Orchestrator (Neon)"]);
    expect(snapshot.extra?.map((window) => window.models)).toEqual([undefined, undefined]);
  });

  it("parses Gemini and Claude/GPT quota groups into ordered windows", () => {
    const snapshot = parseAntigravityQuota("antigravity", "antigravity", SAMPLE_RESPONSE, 123456);
    expect(snapshot).toEqual({
      agentId: "antigravity",
      provider: "antigravity",
      status: "ok",
      accountType: "subscription",
      checkedAt: 123456,
      primary: {
        id: "antigravityGeminiRolling",
        usedPercent: 30.6,
        windowDurationMins: 300,
        resetsAt: Math.floor(Date.parse("2026-12-12T13:11:26Z") / 1000),
      },
      secondary: {
        id: "antigravityGeminiWeekly",
        usedPercent: 29.9,
        windowDurationMins: 10080,
        resetsAt: Math.floor(Date.parse("2026-12-13T01:23:58Z") / 1000),
      },
      extra: [
        {
          id: "antigravityThirdPartyRolling",
          usedPercent: 100,
          windowDurationMins: 300,
          resetsAt: Math.floor(Date.parse("2026-12-12T13:10:54Z") / 1000),
          limited: true,
        },
        {
          id: "antigravityThirdPartyWeekly",
          usedPercent: 1.9,
          windowDurationMins: 10080,
          resetsAt: Math.floor(Date.parse("2026-12-19T08:10:54Z") / 1000),
        },
      ],
    });
  });

  it("keeps unknown future groups with clean fallback labels", () => {
    const snapshot = parseAntigravityQuota(
      "antigravity",
      "antigravity",
      {
        status: "SUCCESS",
        command: {
          name: "usage",
          data: {
            groups: [
              {
                name: "Image Models",
                buckets: [
                  {
                    id: "image-daily",
                    name: "Daily Limit Remaining",
                    window: "daily",
                    remaining_fraction: 0.25,
                    reset_time: "2026-12-13T00:00:00Z",
                  },
                ],
              },
            ],
          },
        },
      },
      100,
    );
    expect(snapshot).toMatchObject({
      status: "ok",
      accountType: "subscription",
      primary: {
        usedPercent: 75,
        windowDurationMins: 1440,
        label: "Image Models · Daily Limit",
      },
      secondary: null,
    });
  });

  it.skipIf(process.platform === "win32")("runs `usage --json` and parses the output", async () => {
    const bin = fakeCli(
      `[ "$1" = "usage" ] && [ "$2" = "--json" ] && printf '%s\\n' '${JSON.stringify(SAMPLE_RESPONSE)}'`,
    );
    const probe = createAntigravityQuotaProbe({ resolveCommand: () => bin });
    const snapshot = await probe.probe({
      agentId: "antigravity",
      provider: "antigravity",
      command: [bin, "acp", "--process-per-session"],
    });
    expect(snapshot.status).toBe("ok");
    expect(snapshot.primary?.id).toBe("antigravityGeminiRolling");
    expect(snapshot.secondary?.id).toBe("antigravityGeminiWeekly");
    expect(snapshot.extra?.map((w) => w.id)).toEqual([
      "antigravityThirdPartyRolling",
      "antigravityThirdPartyWeekly",
    ]);
  });

  it.skipIf(process.platform === "win32")("maps sign-in errors to unauthenticated", async () => {
    const bin = fakeCli(
      `echo "Error: Please sign in to view account usage. Launch the CLI without arguments to sign in." >&2; exit 1`,
    );
    const probe = createAntigravityQuotaProbe({ resolveCommand: () => bin });
    const snapshot = await probe.probe({
      agentId: "antigravity",
      provider: "antigravity",
      command: [bin, "acp"],
    });
    expect(snapshot).toMatchObject({ status: "unauthenticated", accountType: "unknown" });
  });

  it("marks legacy agy-acp-server binaries as unsupported without spawning them", async () => {
    const snapshot = await antigravityQuotaProbe.probe({
      agentId: "antigravity",
      provider: "antigravity",
      command: ["/tmp/tools/antigravity/1.5.2/agy_acp_server.par"],
    });
    expect(snapshot.status).toBe("unsupported");
  });
});
