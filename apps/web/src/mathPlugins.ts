// KaTeX 体积大(JS + CSS + 字体),单独成块,只在文本里出现公式定界符时才由 Markdown.tsx 动态加载。
import "katex/dist/katex.min.css";
import rehypeKatex from "rehype-katex";
import type { Options } from "react-markdown";
import remarkMath from "remark-math";

// 单个 `$` 的行内公式由 mathDelimiters.ts 先按保守规则改写成 `$$x$$`,这里关掉 remark-math 自己的单 `$`,
// 免得把金额当成公式。
export const mathRemarkPlugins: NonNullable<Options["remarkPlugins"]> = [
  [remarkMath, { singleDollarTextMath: false }],
];

// 公式写错不抛异常,按源码加错误色显示;不开 trust(\href、\includegraphics 之类不放行)。
export const mathRehypePlugins: NonNullable<Options["rehypePlugins"]> = [
  [rehypeKatex, { throwOnError: false, errorColor: "var(--danger)", strict: "ignore" }],
];
