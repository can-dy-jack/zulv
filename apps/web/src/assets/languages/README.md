# 代码块语言图标

官方彩色图标，来自 [Devicon](https://github.com/devicons/devicon)（MIT），取 `2026-12-07` 的 `@latest`：
`https://cdn.jsdelivr.net/gh/devicons/devicon@latest/icons/<devicon 名>/<devicon 名>-<变体>.svg`，
内容原样保存，没有改路径、没有重新着色。Devicon 的 `original` 就是各家官方 logo 的彩色版本。

- 文件名用我们自己的 key（`languageIcons.ts` 的 `LANGUAGES[].key`），不一定和 Devicon 的名字一样：
  `openjdk`←`java`、`css`←`css3`、`vuedotjs`←`vuejs`、`dotnet`←`dot-net`、`gnubash`←`bash`、
  `graphql`←`graphql-plain`（其余同名，都是 `original`）。
- `LanguageIcon.module.css` 把 SVG 原样当背景图画，颜色是图标自己的品牌色，不跟主题走（和 Provider 的彩色图标一个做法）。
- 例外：`rust`、`markdown` 的官方标本身就是纯黑、SVG 里没有任何颜色声明，在深色主题里会看不见。
  这两个在 `languageIcons.ts` 里标 `mono: true`，改为当遮罩用主题文字色画。`languageIcons.test.ts`
  会核对「标了 mono 的」和「SVG 里没写颜色的」正好是同一批，换图标时不会漏。
- 加一门语言 = 放一个 `<key>.svg`（Devicon 的官方彩色版）+ 在 `LANGUAGE_ICONS` 里加一行。
  Devicon 里没有的语言（PowerShell、Makefile、Protocol Buffers 等）就不画图标，不要自己画或自己配色。
