import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { tempDir } from "../../test/helpers.ts";
import {
  buildWorkspaceIndex,
  listIndexDirectory,
  scoreEntry,
  searchWorkspaceIndex,
  withDirectories,
  type WorkspaceIndex,
} from "./fileSearch.ts";

const write = (root: string, path: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), "x");
};
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "ignore" });

describe("withDirectories", () => {
  it("补上上级目录,目录在它下面的文件前面,不重复", () => {
    expect(withDirectories(["a/b/c.ts", "a/d.ts", "e.ts"])).toEqual([
      { path: "a", kind: "directory" },
      { path: "a/b", kind: "directory" },
      { path: "a/b/c.ts", kind: "file" },
      { path: "a/d.ts", kind: "file" },
      { path: "e.ts", kind: "file" },
    ]);
  });
});

describe("buildWorkspaceIndex", () => {
  it("Git 仓库:跟踪的和没被忽略的未跟踪文件,路径相对子目录", async () => {
    const repo = tempDir("ade-files-git-");
    git(repo, "init", "-q");
    write(repo, ".gitignore");
    writeFileSync(join(repo, ".gitignore"), "dist/\n");
    write(repo, "src/app.ts");
    write(repo, "dist/bundle.js");
    git(repo, "add", ".");
    git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
    write(repo, "src/new.ts");
    write(repo, "pkg/sub/inner.ts");

    const paths = (await buildWorkspaceIndex(repo)).entries.map((entry) => entry.path).sort();
    expect(paths).toEqual([
      ".gitignore",
      "pkg",
      "pkg/sub",
      "pkg/sub/inner.ts",
      "src",
      "src/app.ts",
      "src/new.ts",
    ]);
    const sub = (await buildWorkspaceIndex(join(repo, "pkg"))).entries.map((entry) => entry.path);
    expect(sub).toEqual(["sub", "sub/inner.ts"]);
  });

  it("不是 Git 仓库:自己遍历,跳过 node_modules 和 .git", async () => {
    const dir = tempDir("ade-files-plain-");
    write(dir, "notes.md");
    write(dir, "lib/util.js");
    write(dir, "node_modules/x/index.js");
    write(dir, ".git/config");

    const paths = (await buildWorkspaceIndex(dir)).entries.map((entry) => entry.path).sort();
    expect(paths).toEqual(["lib", "lib/util.js", "notes.md"]);
  });

  it("Git 仓库:.kiro/specs/ 下的文件即使被 gitignore 也进索引", async () => {
    const repo = tempDir("ade-files-kiro-specs-");
    git(repo, "init", "-q");
    write(repo, ".gitignore");
    writeFileSync(join(repo, ".gitignore"), ".kiro/\n");
    write(repo, "src/app.ts");
    write(repo, ".kiro/specs/my-spec/tasks.md");
    write(repo, ".kiro/specs/my-spec/design.md");
    write(repo, ".kiro/specs/another/requirements.md");
    git(repo, "add", ".");
    git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");

    const paths = (await buildWorkspaceIndex(repo)).entries.map((entry) => entry.path).sort();
    expect(paths).toEqual([
      ".gitignore",
      ".kiro",
      ".kiro/specs",
      ".kiro/specs/another",
      ".kiro/specs/another/requirements.md",
      ".kiro/specs/my-spec",
      ".kiro/specs/my-spec/design.md",
      ".kiro/specs/my-spec/tasks.md",
      "src",
      "src/app.ts",
    ]);
  });

  it("spec 文件已被 git 跟踪时不重复", async () => {
    const repo = tempDir("ade-files-kiro-tracked-");
    git(repo, "init", "-q");
    write(repo, ".kiro/specs/my-spec/tasks.md");
    write(repo, "src/app.ts");
    git(repo, "add", ".");
    git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");

    const paths = (await buildWorkspaceIndex(repo)).entries.map((entry) => entry.path).sort();
    // tasks.md 只出现一次
    expect(paths.filter((p) => p === ".kiro/specs/my-spec/tasks.md")).toHaveLength(1);
    expect(paths).toContain(".kiro/specs/my-spec/tasks.md");
    expect(paths).toContain("src/app.ts");
  });
});

describe("listIndexDirectory", () => {
  const index: WorkspaceIndex = {
    entries: withDirectories([
      ".env.example",
      "README.md",
      "a10.ts",
      "a2.ts",
      "src/b/deep/x.ts",
      "src/app.ts",
      "src/.hidden",
      "srcery/z.ts",
    ]),
    truncated: false,
  };
  const list = (directory: string, limit?: number) =>
    listIndexDirectory(index, directory, limit).entries.map((entry) => entry.path);

  it("根层:目录在前,自然排序,点开头的最后", () => {
    expect(list("")).toEqual(["src", "srcery", "a2.ts", "a10.ts", "README.md", ".env.example"]);
  });

  it("子目录只给直接子项,不把名字前缀相同的目录算进来", () => {
    expect(list("src")).toEqual(["src/b", "src/app.ts", "src/.hidden"]);
    expect(list("src/b/deep")).toEqual(["src/b/deep/x.ts"]);
  });

  it("规范化路径,拒绝 ..,不存在的目录是空", () => {
    expect(list("./src/")).toEqual(list("src"));
    expect(list("../src")).toEqual([]);
    expect(list("nope")).toEqual([]);
  });

  it("超过上限或索引没收全时标 truncated", () => {
    expect(listIndexDirectory(index, "", 2)).toMatchObject({ truncated: true });
    expect(list("", 2)).toHaveLength(2);
    expect(listIndexDirectory({ ...index, truncated: true }, "src").truncated).toBe(true);
    expect(listIndexDirectory(index, "src").truncated).toBe(false);
  });
});

describe("scoreEntry / searchWorkspaceIndex", () => {
  const index: WorkspaceIndex = {
    entries: withDirectories([
      ".github/ci.yml",
      "README.md",
      "apps/web/src/composer/Composer.tsx",
      "apps/web/src/composer/Composer.module.css",
      "apps/web/src/composer/composerInsert.ts",
      "apps/server/src/core.ts",
      "docs/compose.md",
    ]),
    truncated: false,
  };
  const search = (query: string, limit?: number) =>
    searchWorkspaceIndex(index, query, limit).entries.map((entry) => entry.path);

  it("空查询给最上面一层,点开头的排最后,其余目录在前", () => {
    expect(search("")).toEqual(["apps", "docs", "README.md", ".github"]);
  });

  it("文件名相等 > 文件名开头 > 文件名包含 > 路径包含 > 子序列", () => {
    expect(search("core.ts")[0]).toBe("apps/server/src/core.ts");
    expect(search("composer").slice(0, 4)).toEqual([
      "apps/web/src/composer",
      "apps/web/src/composer/Composer.tsx",
      "apps/web/src/composer/composerInsert.ts",
      "apps/web/src/composer/Composer.module.css",
    ]);
    expect(search("server")).toEqual(["apps/server", "apps/server/src", "apps/server/src/core.ts"]);
    expect(search("cmpsr")[0]).toBe("apps/web/src/composer");
    expect(search("zzzz")).toEqual([]);
  });

  it("查询里有 / 时按整条路径比", () => {
    expect(search("web/src/comp").slice(0, 2)).toEqual([
      "apps/web/src/composer",
      "apps/web/src/composer/Composer.tsx",
    ]);
  });

  it("结果超过上限时截断并标出来", () => {
    expect(searchWorkspaceIndex(index, "s", 2)).toMatchObject({ truncated: true });
    expect(search("s", 2)).toHaveLength(2);
  });

  it("越浅越靠前", () => {
    expect(scoreEntry("a.ts", "a.ts")!).toBeLessThan(scoreEntry("x/a.ts", "a.ts")!);
  });
});
