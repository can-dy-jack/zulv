// 复制选中的公式时给 LaTeX 源码(而不是 KaTeX 渲染出的 HTML + MathML 混合文字)。
// 这个模块一加载就往 document 上挂 copy 监听,所以不放进 mathPlugins.ts(那里要能在没有 DOM 的测试里 import)。
import "katex/contrib/copy-tex";
