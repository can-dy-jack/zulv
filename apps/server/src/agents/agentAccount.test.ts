import { describe, expect, it } from "vite-plus/test";
import { parseCodexAccountRead, parseGithubUser } from "./agentAccount.ts";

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
