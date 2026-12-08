import { describe, expect, it } from "vite-plus/test";
import { LANGUAGE_ICONS, languageIcon, languageIconKey } from "./languageIcons.ts";

// 和 LanguageIcon.tsx 一样的 glob:测试里能拿到同一份资源清单,key 打错或多放文件都会被抓到
const FILES = import.meta.glob<string>("../assets/languages/*.svg", {
  query: "?url",
  import: "default",
  eager: true,
});

const RAW = import.meta.glob<string>("../assets/languages/*.svg", {
  query: "?raw",
  import: "default",
  eager: true,
});

const fileKeys = Object.keys(FILES).map((path) =>
  path.replace("../assets/languages/", "").replace(/\.svg$/, ""),
);

const svgOf = (key: string): string => RAW[`../assets/languages/${key}.svg`] ?? "";
/** 图标自己带颜色吗(官方彩色图标);不带的(rust、markdown 的纯黑标)要跟主题文字色走。 */
const declaresColor = (svg: string) =>
  /(?:fill|stop-color)\s*[=:]\s*["']?#[0-9a-f]{3,8}/i.test(svg);

describe("languageIcon", () => {
  it("maps the fence language and its aliases to an icon", () => {
    expect(languageIconKey("ts")).toBe("typescript");
    expect(languageIconKey("TypeScript")).toBe("typescript");
    expect(languageIconKey(" tsx ")).toBe("react");
    expect(languageIconKey("py")).toBe("python");
    expect(languageIconKey("dockerfile")).toBe("docker");
    expect(languageIconKey("c++")).toBe("cplusplus");
    // 泛 SQL 用中性的 database glyph,具体数据库各有各的官方图标
    expect(languageIconKey("sql")).toBe("database");
    expect(languageIconKey("sqlite")).toBe("sqlite");
    expect(languageIconKey("diff")).toBe("diff");
    expect(languageIconKey("patch")).toBe("diff");
    expect(languageIconKey("mermaid")).toBe("mermaid");
    expect(languageIconKey("pwsh")).toBe("powershell");
  });

  it("only looks at the first word of the fence language", () => {
    expect(languageIconKey("sh title=run.sh")).toBe("gnubash");
  });

  it("has no icon for unknown languages", () => {
    for (const value of ["klingon", "output"]) expect(languageIcon(value)).toBe(null);
  });

  // 没写语言的围栏算纯文本:显示"纯文本"的同时也画 text 图标(plaintext / txt / text 同样认)
  it("treats a missing language as plain text", () => {
    for (const value of [null, undefined, "", "   "]) expect(languageIconKey(value)).toBe("text");
    expect(languageIconKey("plaintext")).toBe("text");
    expect(languageIconKey("txt")).toBe("text");
  });

  it("keeps every alias unique, so the first match cannot shadow a later one", () => {
    const seen = new Map<string, string>();
    const clashes: string[] = [];
    // key 自己也算一个名字(预览页直接拿 key 查),所以 key 和别名之间也不能撞
    for (const language of LANGUAGE_ICONS)
      for (const name of [language.key, ...language.names]) {
        const owner = seen.get(name);
        if (owner !== undefined && owner !== language.key)
          clashes.push(`${name}: ${owner}/${language.key}`);
        seen.set(name, language.key);
      }
    expect(clashes).toEqual([]);
  });

  it("resolves a key as well as an alias", () => {
    for (const language of LANGUAGE_ICONS)
      expect(languageIcon(language.key)?.key, language.key).toBe(language.key);
  });

  it("has an svg for every key and no unused svg", () => {
    const keys = LANGUAGE_ICONS.map((language) => language.key).sort();
    expect(keys).toEqual([...fileKeys].sort());
  });

  // 图标一律用官方的彩色 SVG,只有本来就没有颜色的(rust / markdown 的纯黑标、diff / database 的 lucide 线稿)
  // 才标 mono(当遮罩、跟主题文字色画)。换图标时这条会拦住"该着色却标了 mono""无色图标忘了标 mono
  //(深色主题里会看不见)"两种情况。lucide 线稿只有 stroke 没有 fill,declaresColor 同样认不出,行为一致。
  it("marks exactly the colorless icons as mono", () => {
    const mono = LANGUAGE_ICONS.filter((language) => language.mono).map((language) => language.key);
    const colorless = LANGUAGE_ICONS.filter((language) => !declaresColor(svgOf(language.key))).map(
      (language) => language.key,
    );
    expect(mono.sort()).toEqual(colorless.sort());
  });
});
