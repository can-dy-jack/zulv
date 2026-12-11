import { describe, expect, it } from "vite-plus/test";
import { fileExtension, mentionItems, mentionText } from "./fileMentions.ts";

describe("mentionItems", () => {
  it("拆出文件名和所在目录", () => {
    expect(
      mentionItems([
        { path: "src/composer/Composer.tsx", kind: "file" },
        { path: "docs", kind: "directory" },
      ]),
    ).toEqual([
      {
        id: "file:src/composer/Composer.tsx",
        kind: "file",
        path: "src/composer/Composer.tsx",
        name: "Composer.tsx",
        parent: "src/composer",
      },
      { id: "directory:docs", kind: "directory", path: "docs", name: "docs", parent: "" },
    ]);
  });
});

describe("mentionText", () => {
  it("@相对路径加空格;文件夹带 /;有空白的加引号", () => {
    expect(mentionText({ kind: "file", path: "src/app.ts" })).toBe("@src/app.ts ");
    expect(mentionText({ kind: "directory", path: "src/lib" })).toBe("@src/lib/ ");
    expect(mentionText({ kind: "file", path: "my notes/a b.md" })).toBe('@"my notes/a b.md" ');
  });
});

describe("fileExtension", () => {
  it("小写扩展名;没有扩展名或点开头的隐藏文件是 null", () => {
    expect(fileExtension("Composer.TSX")).toBe("tsx");
    expect(fileExtension("Makefile")).toBeNull();
    expect(fileExtension(".gitignore")).toBeNull();
    expect(fileExtension("a.")).toBeNull();
  });
});
