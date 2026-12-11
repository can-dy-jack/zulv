import { describe, expect, it } from "vite-plus/test";
import { languageForFile, MAX_HIGHLIGHT_CHARS, renderFile } from "./fileRender.ts";

describe("languageForFile", () => {
  it("按扩展名(和几个固定文件名)认语言,认不出是 null", () => {
    expect(languageForFile("src/app.ts")).toBe("ts");
    expect(languageForFile("a/B.TSX")).toBe("tsx");
    expect(languageForFile("docs/x.md")).toBe("md");
    expect(languageForFile("Dockerfile")).toBe("dockerfile");
    expect(languageForFile("notes.unknownext")).toBeNull();
    expect(languageForFile(".gitignore")).toBeNull();
  });
});

describe("renderFile", () => {
  it("末尾的换行不算多一行;认得的语言高亮,认不得的只转义", () => {
    const ts = renderFile("a.ts", "const a = 1;\nconst b = 2;\n");
    expect(ts.lines).toBe(2);
    expect(ts.html).toContain('<span class="hljs-keyword">const</span>');
    expect(renderFile("a.txt", "<b>&</b>")).toEqual({ lines: 1, html: "&lt;b&gt;&amp;&lt;/b&gt;" });
    expect(renderFile("a.txt", "")).toEqual({ lines: 1, html: "" });
  });

  it("太大的不高亮", () => {
    const big = renderFile("a.ts", "const a = 1;\n".repeat(MAX_HIGHLIGHT_CHARS / 10));
    expect(big.html).not.toContain("hljs-");
  });
});
