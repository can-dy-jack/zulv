import { describe, expect, it } from "vite-plus/test";
import { fileTarget, hrefTarget, mentionSegments, toolTarget } from "./fileLinks.ts";

const cwd = "/work/repo";

describe("fileTarget", () => {
  it("相对路径、带行号的、工作目录里的绝对路径", () => {
    expect(fileTarget("src/app.ts", cwd)).toEqual({ path: "src/app.ts", line: null });
    expect(fileTarget("./src/app.ts:42", cwd)).toEqual({ path: "src/app.ts", line: 42 });
    expect(fileTarget("src/app.ts:42:7", cwd)).toEqual({ path: "src/app.ts", line: 42 });
    expect(fileTarget("src/app.ts#L10-L20", cwd)).toEqual({ path: "src/app.ts", line: 10 });
    expect(fileTarget("app.ts:3", cwd)).toEqual({ path: "app.ts", line: 3 });
    expect(fileTarget("/work/repo/apps/web/Dockerfile", cwd)).toEqual({
      path: "apps/web/Dockerfile",
      line: null,
    });
    expect(fileTarget(".github/workflows/ci.yml", cwd)).toEqual({
      path: ".github/workflows/ci.yml",
      line: null,
    });
    expect(fileTarget("file:///work/repo/a/b.md", cwd)).toEqual({ path: "a/b.md", line: null });
  });

  it("工作目录外的只认图片和视频", () => {
    for (const path of ["/tmp/a.png", "/tmp/a.mp4", "/tmp/a.webm"])
      expect(fileTarget(path, cwd)).toEqual({ path, line: null });
    expect(fileTarget("/tmp/a.mov", cwd)).toBeNull();
  });

  it("Windows 的绝对路径:反斜杠、盘符大小写、file:/// 都认,工作目录外的不算", () => {
    const win = "C:\\Users\\me\\repo";
    expect(fileTarget("C:\\Users\\me\\repo\\src\\app.ts:12", win)).toEqual({
      path: "src/app.ts",
      line: 12,
    });
    expect(fileTarget("c:/users/me/repo/src/app.ts", win)).toEqual({
      path: "src/app.ts",
      line: null,
    });
    expect(fileTarget("file:///C:/Users/me/repo/a/b.md", win)).toEqual({
      path: "a/b.md",
      line: null,
    });
    expect(fileTarget("src\\lib\\x.ts", win)).toEqual({ path: "src/lib/x.ts", line: null });
    expect(fileTarget("D:\\other\\a.ts", win)).toBeNull();
    expect(fileTarget("C:\\Users\\me\\repo2\\a.ts", win)).toBeNull();
    expect(hrefTarget("C:\\Users\\me\\repo\\docs\\guide.md", win)).toEqual({
      path: "docs/guide.md",
      line: null,
    });
  });

  it("不像文件的不算", () => {
    for (const text of [
      "app.ts",
      "src/lib/",
      "useState()",
      "npm run dev",
      "github.com/foo/bar.ts",
      "../outside/a.ts",
      "~/notes/a.md",
      "/etc/passwd.txt",
      "src/.../a.ts",
      "packages/v1.2.3",
      "src/README-ish",
      "http://example.com/a.ts",
      "",
    ])
      expect(fileTarget(text, cwd), text).toBeNull();
  });
});

describe("hrefTarget", () => {
  it("相对地址和光秃秃的文件名算,带协议、锚点、//host 的不算", () => {
    expect(hrefTarget("src/a.ts#L3", cwd)).toEqual({ path: "src/a.ts", line: 3 });
    expect(hrefTarget("README.md", cwd)).toEqual({ path: "README.md", line: null });
    expect(hrefTarget("./docs/My%20Notes.md", cwd)).toBeNull();
    expect(hrefTarget("docs/guide.md", cwd)).toEqual({ path: "docs/guide.md", line: null });
    expect(hrefTarget("https://example.com/a.ts", cwd)).toBeNull();
    expect(hrefTarget("mailto:a@b.c", cwd)).toBeNull();
    expect(hrefTarget("#fn-1", cwd)).toBeNull();
    expect(hrefTarget("//cdn.example.com/x.js", cwd)).toBeNull();
  });
});

describe("mentionSegments", () => {
  it('拆出 @相对路径 和 @"带空格的",句末标点不算,文件夹和非路径不算', () => {
    expect(
      mentionSegments('看下 @src/app.ts，再看 @"my notes/a b.md" 和 @docs/ 以及 @someone'),
    ).toEqual([
      { type: "text", text: "看下 " },
      { type: "mention", text: "@src/app.ts", path: "src/app.ts" },
      { type: "text", text: "，再看 " },
      { type: "mention", text: '@"my notes/a b.md"', path: "my notes/a b.md" },
      { type: "text", text: " 和 @docs/ 以及 @someone" },
    ]);
    expect(mentionSegments("@README.md")).toEqual([
      { type: "mention", text: "@README.md", path: "README.md" },
    ]);
    expect(mentionSegments("me@example.com")).toEqual([{ type: "text", text: "me@example.com" }]);
  });

  it("拼回去和原文一样", () => {
    const text = 'a @x/y.ts. b @"c d.md" e';
    expect(
      mentionSegments(text)
        .map((segment) => segment.text)
        .join(""),
    ).toBe(text);
  });
});

describe("toolTarget", () => {
  it("工具标题里最后一个像路径的词", () => {
    expect(toolTarget("Read src/thread/Timeline.tsx", cwd)).toEqual({
      path: "src/thread/Timeline.tsx",
      line: null,
    });
    expect(toolTarget("edit /work/repo/a/b.ts", cwd)).toEqual({ path: "a/b.ts", line: null });
    expect(toolTarget("Read package.json", cwd)).toEqual({ path: "package.json", line: null });
    expect(toolTarget("Search `buildTimelineRows`", cwd)).toBeNull();
    expect(toolTarget("bash: npm test", cwd)).toBeNull();
  });
});
