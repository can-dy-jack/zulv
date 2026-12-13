import { describe, expect, it } from "vite-plus/test";
import { parseCodexAccountRead, parseGithubUser, parseVibeAccount } from "./agentAccount.ts";

describe("parseCodexAccountRead", () => {
  it("extracts email and planType for ChatGPT subscription accounts", () => {
    expect(
      parseCodexAccountRead({
        account: { type: "chatgpt", email: "alice@example.com", planType: "pro" },
        requiresOpenaiAuth: true,
      }),
    ).toEqual({
      auth: "authenticated",
      account: { label: "alice@example.com", detail: "pro" },
    });
  });

  it("handles apiKey accounts and unauthenticated state", () => {
    expect(
      parseCodexAccountRead({
        account: { type: "apiKey" },
        requiresOpenaiAuth: true,
      }),
    ).toEqual({
      auth: "authenticated",
      account: { label: "API Key" },
    });
    expect(
      parseCodexAccountRead({
        account: null,
        requiresOpenaiAuth: true,
      }),
    ).toEqual({
      auth: "unauthenticated",
      login: "codex login",
    });
    expect(parseCodexAccountRead(null)).toBeNull();
  });
});

describe("parseGithubUser", () => {
  it("extracts login and optional email", () => {
    expect(parseGithubUser('{"login":"octocat","email":"octo@github.com"}')).toEqual({
      auth: "authenticated",
      account: { label: "octocat", detail: "octo@github.com" },
    });
    expect(parseGithubUser('{"login":"octocat","email":null}')).toEqual({
      auth: "authenticated",
      account: { label: "octocat" },
    });
    expect(parseGithubUser("not json")).toBeNull();
  });
});

describe("parseVibeAccount", () => {
  it("extracts email and plan title for authenticated Mistral Vibe accounts", () => {
    expect(
      parseVibeAccount({
        authStatus: { authenticated: true },
        account: { status: "ready", plan: { kind: "chat", name: "pro", title: "Vibe Pro" } },
        identity: { email: "dev@example.com", workspace: { name: "Acme" } },
        accountError: null,
      }),
    ).toEqual({
      auth: "authenticated",
      account: { label: "dev@example.com", detail: "Vibe Pro" },
    });
  });

  it("handles API key, name-only, and unauthenticated states", () => {
    expect(
      parseVibeAccount({
        authStatus: { authenticated: true },
        account: { status: "ready", plan: { kind: "api", name: "api" } },
        identity: null,
        accountError: null,
      }),
    ).toEqual({
      auth: "authenticated",
      account: { label: "API Key", detail: "api" },
    });
    expect(
      parseVibeAccount({
        authStatus: { authenticated: true },
        account: null,
        identity: { first_name: "Ada", last_name: "Lovelace" },
        accountError: null,
      }),
    ).toEqual({
      auth: "authenticated",
      account: { label: "Ada Lovelace" },
    });
    expect(
      parseVibeAccount({
        authStatus: { authenticated: false },
        account: null,
        identity: null,
        accountError: null,
      }),
    ).toEqual({
      auth: "unauthenticated",
      login: "vibe-acp --setup",
    });
  });
});
