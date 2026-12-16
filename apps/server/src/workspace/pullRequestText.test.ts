import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { tempDir } from "../../test/helpers.ts";
import {
  buildPullRequestPrompt,
  collectPullRequestContext,
  parsePullRequestText,
} from "./pullRequestText.ts";

const sh = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    encoding: "utf8",
  }).trimEnd();

describe("parsePullRequestText", () => {
  it("splits the title from the body and tolerates fences and headings", () => {
    expect(parsePullRequestText("Add login\n\n- one\n- two")).toEqual({
      title: "Add login",
      body: "- one\n- two",
    });
    expect(parsePullRequestText("```\n# Add login\n\nbody\n```")).toEqual({
      title: "Add login",
      body: "body",
    });
    expect(parsePullRequestText("Only a title")).toEqual({ title: "Only a title", body: "" });
  });
});

describe("collectPullRequestContext", () => {
  function repo() {
    const dir = tempDir("ade-pr-");
    sh(dir, "init", "-q", "-b", "main");
    writeFileSync(join(dir, "a.txt"), "one\n");
    sh(dir, "add", "-A");
    sh(dir, "commit", "-q", "-m", "init");
    return dir;
  }

  it("collects the commits and diff since the base", async () => {
    const dir = repo();
    sh(dir, "checkout", "-q", "-b", "feature");
    writeFileSync(join(dir, "b.txt"), "bee\n");
    sh(dir, "add", "-A");
    sh(dir, "commit", "-q", "-m", "add b");
    const context = (await collectPullRequestContext(dir, "main"))!;
    expect(context.commits).toEqual(["add b"]);
    expect(context.diff).toContain("+bee");
    expect(buildPullRequestPrompt(context)).toContain("add b");
  });

  it("is null without new commits and rejects an unknown base", async () => {
    const dir = repo();
    expect(await collectPullRequestContext(dir, "main")).toBeNull();
    await expect(collectPullRequestContext(dir, "nope")).rejects.toMatchObject({
      code: "rejected",
    });
    await expect(collectPullRequestContext(dir, "--evil")).rejects.toMatchObject({
      code: "invalid",
    });
  });
});
