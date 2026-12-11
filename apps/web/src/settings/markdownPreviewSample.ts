/**
 * Markdown 预览页(settings/MarkdownPreviewPage.tsx)用的示例文档,只在 ZULV_DIAGNOSTICS=1 时可见。
 * 用对话里同款的渲染组件渲染,覆盖目前支持的所有语法(含嵌套和各种边界情况)。
 * 给 Markdown 渲染组件新增任何支持,都要在这里补对应的用例。
 *
 * 两份文档分别覆盖两条渲染路径:
 * - FULL 含跨块语法(脚注、引用式链接、原始 HTML、:::、$$),splitMarkdownBlocks 返回 null,整篇渲染;
 * - STREAMING 不含跨块语法,streaming 渲染时按空行切块、每块一个 memo。
 */

export const MARKDOWN_PREVIEW_FULL = `# Markdown 预览(整篇渲染)

下面覆盖目前支持的所有语法。这一份含跨块语法(脚注、引用式链接、原始 HTML、\`:::\`、\`$$\`),整篇走单块渲染路径。

## 各级标题

# H1
## H2
### H3
#### H4
##### H5
###### H6

Setext H1
=========

Setext H2
---------

## 行内格式

**粗体** *斜体* ***粗斜体*** ~~删除线~~ \`行内代码\` \`\`含 \` 反引号的行内代码\`\` 实体 &amp; &copy;

扩展行内语法:==高亮== ++插入++ x^2^ 与 **粗体** 嵌套 ==**粗体高亮**==;不会误伤:C++ 和 C++、a==b、2 ^ 3 ^ 4、\`==代码里的==\`

[普通链接](https://example.com) [带标题的链接](https://example.com "悬停标题") 自动链接 <https://example.com> 裸链接 www.example.com 邮箱 <hi@example.com>

引用式链接见 [参考链接]。

文件链接(只在对话里、有写权限时可点,点了在右侧面板打开;这里没有工作目录,原样显示):行内代码 \`apps/web/src/main.tsx\`、带行号的 \`src/app.ts:42\`、\`src/app.ts#L10-L20\`,相对地址的链接 [入口文件](apps/web/src/main.tsx);不算文件的:\`npm run dev\`、\`app.ts\`(没有目录也没有行号)、\`github.com/a/b.ts\`、\`v1.2.3\`

同源/https 图片正常加载(懒加载、不带 referrer):

![应用图标](/favicon-32x32.png)

加载失败或危险协议(javascript: 等)退回 alt 占位(虚线框):

![这张图加载失败,显示 alt](https://example.com/logo.png)

## 列表

- 无序项
  - 嵌套无序
    - 三级嵌套
1. 有序项
   1. 嵌套有序
   2. 再来一项
2. 第二项
- [ ] 未完成任务
- [x] 已完成任务

松散列表(项之间有空行):

- 一

- 二

## 提示块

> [!NOTE]
> 备注:补充说明,**可带格式**和 \`代码\`。

> [!TIP]
> 提示:小技巧。
>
> - 里面也能放列表

> [!IMPORTANT]
> 重要:必须知道的信息。

> [!WARNING]
> 警告:需要立即注意。

> [!CAUTION]
> 注意:可能带来风险。

标记不认识、或不在第一行时仍是普通引用:

> [!UNKNOWN]
> 不认识的类型

## 引用

> 一级引用,**可带格式**
> > 二级嵌套引用
> > > 三级嵌套引用
>
> 引用里也可以放列表:
> - a
> - b

## 分隔线

---

***

___

## 表格

| 左对齐 | 居中 | 右对齐 | 默认 |
| :----- | :--: | -----: | ---- |
| \`code\` | **bold** | 右 | [链接](https://example.com) |
| a | b | c | d |

## 代码块

语言高亮 + info 串文件名(\`title=") + 下载按钮:

\`\`\`ts title="src/main.ts"
const x: number = 1;
console.log(x);
\`\`\`

VitePress 风格的 [文件名]:

\`\`\`ts [docs/read me.md]
console.log("hello");
\`\`\`

未知语言不高亮、原样显示:

\`\`\`nonsense-lang
whatever ???
\`\`\`

没有语言:

\`\`\`
plain text
\`\`\`

波浪线围栏:

~~~python title="scripts/hello.py"
def hello():
    print("hi")
~~~

列表里的缩进围栏:

- 列表项
  \`\`\`js
  nested();
  \`\`\`

超长行(试试顶栏的自动换行按钮):

\`\`\`txt
${"a".repeat(160)}
\`\`\`

行高亮(行号写在 info 串的花括号里,可与 title 共存):

\`\`\`ts title="src/highlight.ts" {1,3-4}
line 1
line 2
line 3
line 4
\`\`\`

diff 语言的 +/- 行自动红绿底色(+++/--- 文件头除外):

\`\`\`diff
--- a/file.ts
+++ b/file.ts
@@ -1,2 +1,2 @@
 keep
-old
+new
\`\`\`

## 长代码块

超过 20 行默认折叠(顶栏按钮展开/收起,底部淡出提示下面还有内容;折叠时行号只渲染看得见的部分)。行号默认开启,可在 设置 → 外观 里关闭;自动换行时行号自动隐藏:

\`\`\`ts title="src/long.ts"
${Array.from({ length: 30 }, (_, i) => "// line " + (i + 1)).join("\n")}
\`\`\`

## 脚注

正文里的脚注[^1]和多行脚注[^long]。

[^1]: 脚注内容
[^long]: 第一行
    缩进续行

## 引用式链接定义

[参考链接]: https://example.com/ref "参考标题"

## 白名单里的原始 HTML

只放行不带任何属性的 \`<details>\`(可带 \`open\`)、\`<summary>\`、\`<kbd>\`、\`<mark>\`、\`<sub>\`、\`<sup>\`、\`<br>\`:

按 <kbd>⌘</kbd> + <kbd>K</kbd> 打开命令面板,H<sub>2</sub>O,x<sup>2</sup>,<mark>标记</mark>。

<details>
<summary>点击展开(默认折叠)</summary>

折叠里的内容照常按 **Markdown** 渲染:

- 列表项
- \`行内代码\`

</details>

<details open>
<summary>默认展开</summary>

\`<details open>\` 默认是展开的。

</details>

## 其余原始 HTML 会被转义

<div onclick="alert(1)">不会渲染成元素</div>
<script>alert(1)</script>

## 图表(Mermaid)

围栏写完后画成图(按需加载 mermaid,配色跟主题;顶栏可切换"源码"、下载 SVG);流式输出时围栏没闭合先显示代码:

\`\`\`mermaid
graph TD
  A[开始] --> B{条件}
  B -- 是 --> C[处理]
  B -- 否 --> D[结束]
  C --> D
\`\`\`

\`\`\`mermaid
sequenceDiagram
  participant U as 用户
  participant S as 服务
  U->>S: 请求
  S-->>U: 响应
\`\`\`

语法有误的图表退回代码块,并在顶栏下提示错误:

\`\`\`mermaid
graph TD
  A --> -->
\`\`\`

## 数学公式

行内:$E=mc^2$ 和 \\(\\sum_{i=1}^n i = \\frac{n(n+1)}{2}\\);金额 $5 和 $10 不会被当成公式;\`$代码里的$\` 不处理。

块公式(\`$$…$$\` 和 \`\\[…\\]\` 两种写法):

$$
\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}
$$

\\[
\\begin{aligned} a &= b + c \\\\ d &= e \\end{aligned}
\\]

写错的公式不抛异常,按源码加错误色显示:$\\frac{1$

## 目前不渲染、但会触发整篇渲染路径的语法

容器指令(原样显示):

:::note
内容
:::
`;

export const MARKDOWN_PREVIEW_STREAMING = `## 流式分块渲染示例

这一份不含跨块语法,streaming 渲染时会按空行切块、每块一个 memo(只有最后一块 live)。

段落 with **bold** ~~del~~ ==mark== ++ins++ x^2^ 公式 $a^2+b^2=c^2$ \`code\` [link](https://example.com) ![alt](https://example.com/i.png)

- 嵌套
  - 列表
- [ ] 任务
- [x] 完成

> 嵌套引用
> > 二级

---

| h1 | h2 |
| -- | -- |
| a  | b  |

Setext 标题
===========

\`\`\`ts title="src/app.ts"
export const app = 1;
\`\`\`

\`\`\`py [script.py]
print("hi")
\`\`\`

\`\`\`unknown-lang
原样显示
\`\`\`

\`\`\`
无语言
\`\`\`

## 长代码块(分块渲染路径下同样折叠)

\`\`\`txt
${Array.from({ length: 25 }, (_, i) => "row " + (i + 1)).join("\n")}
\`\`\`

## 行高亮和 diff 红绿行(分块路径同样生效)

\`\`\`ts {2}
a
b
c
\`\`\`

\`\`\`diff
-old
+new
\`\`\`
`;
