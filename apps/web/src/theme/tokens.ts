import type { ThemeDecor } from "./decor/types.ts";

/**
 * 语义 token:组件样式只允许引用这一层(`var(--bg-panel)` 之类),不直接写颜色。
 * 主题 = 给每个 token 一个值。新增 token 必须在这里登记,所有内置主题随之被类型检查强制补全。
 */
export const COLOR_TOKENS = [
  // 表面:只有"画布 / 抬升"两级,层级靠明度区分;边框用半透明前景色,浮层另有毛玻璃和多层阴影
  "bg-app",
  "bg-sidebar",
  "bg-sidebar-hover",
  "bg-sidebar-active",
  "bg-panel",
  "bg-raised",
  "bg-overlay",
  "bg-inset",
  "bg-hover",
  "bg-active",
  // 用户消息气泡(半透明,叠在任何表面上都协调)和浮层的毛玻璃底色
  "bg-message",
  "bg-glass",
  // 文字
  "text-1",
  "text-2",
  "text-3",
  "text-disabled",
  // 边框
  "border-subtle",
  "border",
  "border-strong",
  "border-sidebar-active",
  // 强调色:焦点环、主按钮、"正在运行"
  "accent",
  "accent-hover",
  "accent-subtle",
  "accent-fg",
  "accent-glow",
  "link",
  // 状态
  "success",
  "success-subtle",
  "warning",
  "warning-subtle",
  "danger",
  "danger-subtle",
  "danger-fg",
  // 其他
  "selection",
  // 对话内查找的命中高亮(::highlight):全部命中 / 当前这一个
  "find-match",
  "find-match-active",
  "scrim",
  // macOS 窗口红绿灯:品牌固定色,所有内置主题取值相同
  "traffic-light-red",
  "traffic-light-yellow",
  "traffic-light-green",
  // 代码块行底色:diff 的新增/删除行(行高亮直接用 accent-subtle)
  "line-added",
  "line-removed",
  "shadow-popover",
  "shadow-control",
  "shadow-composer",
  // 代码高亮(highlight.js 的 .hljs-* 映射到这里)
  "syntax-comment",
  "syntax-keyword",
  "syntax-string",
  "syntax-number",
  "syntax-function",
  "syntax-type",
  "syntax-variable",
  "syntax-attr",
  "syntax-meta",
  // 用量图表等分类数据的系列色板:每个主题给一组彼此分得开的颜色,按固定顺序取用
  "chart-1",
  "chart-2",
  "chart-3",
  "chart-4",
  "chart-5",
  "chart-6",
  "chart-7",
  "chart-8",
  "chart-9",
  "chart-10",
] as const;

export const SHAPE_TOKENS = ["radius-sm", "radius-md", "radius-lg", "radius-xl"] as const;

export const TOKEN_NAMES = [...COLOR_TOKENS, ...SHAPE_TOKENS] as const;

export type TokenName = (typeof TOKEN_NAMES)[number];
export type ThemeTokens = Readonly<Record<TokenName, string>>;

const tokenNameSet: ReadonlySet<string> = new Set(TOKEN_NAMES);
export const isTokenName = (name: string): name is TokenName => tokenNameSet.has(name);

/** xterm 需要具体的颜色值(不能是 CSS 变量),所以终端配色随主题单独携带,值用 #rrggbb / rgba()。 */
export interface TerminalPalette {
  readonly background: string;
  readonly foreground: string;
  readonly cursor: string;
  readonly selection: string;
  /** 0-7 普通色,8-15 亮色。 */
  readonly ansi: readonly [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
}

export type ColorScheme = "light" | "dark";

export interface ThemeDefinition {
  readonly id: string;
  readonly name: string;
  readonly colorScheme: ColorScheme;
  readonly tokens: ThemeTokens;
  readonly terminal: TerminalPalette;
  /** 颜色之外的装饰(飘落粒子、摆件),见 `decor/types.ts`;没有就是纯配色主题。 */
  readonly decor?: ThemeDecor;
}

/** 自定义主题的输入(例如导入的 JSON):缺的 token 从同 colorScheme 的默认主题补齐。 */
export interface ThemeInput {
  readonly id: string;
  readonly name: string;
  readonly colorScheme: ColorScheme;
  readonly tokens?: Partial<Record<TokenName, string>>;
  readonly terminal?: Partial<Omit<TerminalPalette, "ansi">> & {
    readonly ansi?: Partial<Record<number, string>>;
  };
  /** 只有内置主题能带装饰:导入的 JSON 不读这个字段(`parseThemeInput` 丢弃)。 */
  readonly decor?: ThemeDecor;
}
