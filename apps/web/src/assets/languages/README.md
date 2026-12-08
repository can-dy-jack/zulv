# 代码块语言图标

官方彩色图标，来自 [Devicon](https://github.com/devicons/devicon)（MIT），取 `2026-12-07` 的 `@latest`：
`https://cdn.jsdelivr.net/gh/devicons/devicon@latest/icons/<devicon 名>/<devicon 名>-<变体>.svg`，
`https://raw.githubusercontent.com/devicons/devicon/master/icons/<名>/<名>-<变体>.svg` 也可以（`@latest` 有时取不到）。
没有品牌可用的语言不要自己配色。

- 文件名用我们自己的 key（`languageIcons.ts` 的 `LANGUAGE_ICONS[].key`），不一定和 Devicon 的名字一样：
  `openjdk`←`java`、`css`←`css3`、`vuedotjs`←`vuejs`、`dotnet`←`dot-net`、`gnubash`←`bash`、
  `graphql`←`graphql-plain`（其余同名，都是 `original`）。
- `LanguageIcon.module.css` 把 SVG 原样当背景图画，颜色是图标自己的品牌色，不跟主题走（和 Provider 的彩色图标一个做法）。
- 例外：`rust`、`markdown` 的官方标本身就是纯黑、SVG 里没有任何颜色声明，在深色主题里会看不见。
  这两个在 `languageIcons.ts` 里标 `mono: true`，改为当遮罩用主题文字色画。`languageIcons.test.ts`
  会核对「标了 mono 的」和「SVG 里没写颜色的」正好是同一批，换图标时不会漏。
- 没有品牌的语言用 lucide 的线稿（ ISC，项目里到处都在用 lucide-react ），无色、标 `mono: true` 跟主题文字色走：
  `diff`←lucide `diff`、`database`（给 `sql` / `plsql` / `tsql`）←lucide `database`、
  `text`（纯文本：没写语言的围栏、`plaintext` / `txt`）←lucide `file-text`。
  `mermaid` 用 [simple-icons](https://simple-icons.dev)（CC0）的官方标志 + 官方品牌色 `#FF3670`。
- 主题适配的修色（形状一律不动，只把在某一档主题下会消失的颜色换成同色系里能看见的一档；
  官方图标都是按白底设计的，深色主题里纯黑/纯深色的部件会整块消失）：
  - `json`：官方标是从黑到白的渐变，深浅主题下各消失一半 → 两档中性灰（`#4b5563`/`#9ca3af`），保留交错的立体感。
  - `toml`（黑色的 T）、`yaml`（黑色的 Y/M/L 三个字母）、`zsh`（黑色的圆角方块）、`go`（gopher 的黑色线稿）：
    这些无 fill 的黑色部件 → 中性灰（`#737373` 或石板灰 `#4c5a66`），品牌的彩色部件保留。
  - `lua`：海军蓝 `#000080` 深色下不可见 → 宝蓝 `#2b4acb`；`c`：浅灰蓝 `#a9bacd` 浅色下不可见 → 加深的 `#5f7d99`；
    `gnubash`：深灰 `#293138` → 石板灰 `#4c5a66`；`sqlite`：羽轴 `#003956` → 中蓝 `#0e6ea0`。
  - `sass`：手写体只占 128 画布一角，13px 下只剩 5px 高 → 收紧 viewBox 到内容本身，其余不动。
  - 品牌色只是偏暗但还能看清的（`mysql`、`erlang`、`haskell`、`postgresql` 等）保持原样，不改品牌色。
- 加一门语言 = 放一个 `<key>.svg`（官方彩色版）+ 在 `LANGUAGE_ICONS` 里加一行。
  Devicon 里没有、也没有中性 glyph 可代表的语言（Makefile、Protocol Buffers 等）就不画图标，只显示语言名。
