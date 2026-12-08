/**
 * 代码块语言 → 图标 key(对应 `assets/languages/<key>.svg`,图标是 Devicon 的官方彩色 SVG)。
 * 认不出的语言返回 null:`CodeBlock` 只显示语言名,不画图标(不做"猜一门语言"的兜底);
 * 没写语言的围栏算纯文本,给 `text` 图标(`CodeBlock` 的语言名同样显示"纯文本")。
 */
export interface Language {
  /** 就是 assets/languages 里的文件名。 */
  readonly key: string;
  /** highlight.js 的 `language-*` 名字加常见别名,不分大小写。 */
  readonly names: ReadonlyArray<string>;
  /**
   * 图标本身没有颜色(纯黑标如 rust、markdown,或 lucide 线稿如 diff、database、text):
   * 当遮罩用主题文字色画,其余都用官方彩色图标原样显示(`LanguageIcon.module.css`)。
   */
  readonly mono?: true;
}

// 没写语言的围栏按纯文本给这条(languageIcon 直接引用它,别处只读 LANGUAGE_ICONS)
const PLAIN_TEXT: Language = { key: "text", names: ["plaintext", "txt"], mono: true };

export const LANGUAGE_ICONS: ReadonlyArray<Language> = [
  { key: "typescript", names: ["ts", "typescript", "mts", "cts"] },
  { key: "javascript", names: ["js", "javascript", "mjs", "cjs", "node"] },
  { key: "react", names: ["jsx", "tsx"] },
  { key: "python", names: ["py", "python", "python3"] },
  { key: "go", names: ["go", "golang"] },
  { key: "rust", names: ["rs", "rust"], mono: true },
  { key: "openjdk", names: ["java"] },
  { key: "kotlin", names: ["kt", "kts", "kotlin"] },
  { key: "swift", names: ["swift"] },
  { key: "c", names: ["c", "h"] },
  { key: "cplusplus", names: ["cpp", "c++", "cc", "cxx", "hpp", "hxx"] },
  { key: "dotnet", names: ["cs", "csharp", "c#", "dotnet"] },
  { key: "ruby", names: ["rb", "ruby"] },
  { key: "php", names: ["php"] },
  { key: "gnubash", names: ["sh", "bash", "shell", "console", "shellsession"] },
  { key: "zsh", names: ["zsh"] },
  { key: "powershell", names: ["powershell", "pwsh", "ps1"] },
  { key: "json", names: ["json", "jsonc", "json5"] },
  { key: "yaml", names: ["yaml", "yml"] },
  { key: "toml", names: ["toml"] },
  { key: "html5", names: ["html", "htm", "html5"] },
  { key: "xml", names: ["xml", "svg", "xsl"] },
  { key: "css", names: ["css"] },
  { key: "sass", names: ["sass", "scss"] },
  { key: "markdown", names: ["md", "mdx", "markdown"], mono: true },
  { key: "mermaid", names: ["mermaid"] },
  { key: "diff", names: ["diff", "patch"], mono: true },
  PLAIN_TEXT,
  { key: "docker", names: ["docker", "dockerfile"] },
  { key: "database", names: ["sql", "plsql", "tsql"], mono: true },
  { key: "sqlite", names: ["sqlite"] },
  { key: "postgresql", names: ["postgres", "postgresql", "psql"] },
  { key: "mysql", names: ["mysql"] },
  { key: "graphql", names: ["graphql", "gql"] },
  { key: "terraform", names: ["tf", "hcl", "terraform"] },
  { key: "lua", names: ["lua"] },
  { key: "dart", names: ["dart"] },
  { key: "zig", names: ["zig"] },
  { key: "vuedotjs", names: ["vue"] },
  { key: "svelte", names: ["svelte"] },
  { key: "haskell", names: ["hs", "haskell"] },
  { key: "elixir", names: ["ex", "exs", "elixir"] },
  { key: "scala", names: ["scala"] },
  { key: "r", names: ["r"] },
  { key: "nixos", names: ["nix"] },
  { key: "ocaml", names: ["ml", "ocaml"] },
  { key: "perl", names: ["pl", "perl"] },
  { key: "clojure", names: ["clj", "cljs", "clojure"] },
  { key: "erlang", names: ["erl", "erlang"] },
];

// 自己也算一个名字:预览页直接拿 key 来查(SETTINGS → 诊断 → 代码图标)
const BY_NAME: ReadonlyMap<string, Language> = new Map(
  LANGUAGE_ICONS.flatMap((language) =>
    [language.key, ...language.names].map((name) => [name, language] as const),
  ),
);

/** 围栏上写的语言 → 图标;没写语言(纯文本)给 text 图标,认不出返回 null(只显示语言名)。 */
export function languageIcon(language: string | null | undefined): Language | null {
  if (language === null || language === undefined) return PLAIN_TEXT;
  // `language-ts title="x"` 这种后面还带信息的,只取第一段
  const [name] = language.trim().toLowerCase().split(/\s+/);
  if (name === undefined || name === "") return PLAIN_TEXT;
  return BY_NAME.get(name) ?? null;
}

/** 只要图标 key 的简写。 */
export function languageIconKey(language: string | null | undefined): string | null {
  return languageIcon(language)?.key ?? null;
}
