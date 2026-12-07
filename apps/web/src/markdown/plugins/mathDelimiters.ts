/**
 * 把模型常用的数学定界符统一成 remark-math(关掉单 `$`)认的写法,在解析前对源码做:
 *   \(x\)  → $$x$$        行内公式
 *   $x$    → $$x$$        行内公式,按保守规则配对,避免把金额当公式
 *   \[x\]  → $$ 块 $$     独占一行(可带缩进、引用前缀)时是块公式,否则退化成行内
 * 已有的 `$$…$$` 原样保留。围栏代码块、行内代码里的内容不动。
 *
 * `$x$` 的规则照 pandoc 再收紧:开 `$` 后面不能是空白、前面不能紧挨字母数字(`US$5`);开 `$` 之后的
 * 第一个 `$` 必须是合法的闭 `$`(前面不能是空白、后面不能紧跟数字),否则放弃,所以 `$5 和 $10` 不是公式,
 * 也不会和后面的 `$x$` 错配;必须在同一行、不跨行内代码;公式里要写字面美元符号用 `\$`。
 */

const FENCE = /^ {0,3}(`{3,}(?![^`\n]*`)|~{3,})/;

/** 文本里有没有可能含公式的定界符:没有就不用加载 KaTeX。 */
export const MATH_HINT = /\$|\\[([]/;

const isSpace = (char: string | undefined) => char === undefined || /\s/.test(char);
const isAlnum = (char: string | undefined) => char !== undefined && /[A-Za-z0-9]/.test(char);
const crossesBlankLine = (text: string) => /\n[ \t>]*\n/.test(text);

/** 在一段连续的非围栏文本里转换。 */
function convert(source: string): string {
  let out = "";
  let i = 0;
  const length = source.length;
  while (i < length) {
    const char = source[i]!;
    if (char === "`") {
      let run = 1;
      while (source[i + run] === "`") run += 1;
      let end = -1;
      for (let j = i + run; j < length;) {
        if (source[j] !== "`") {
          j += 1;
          continue;
        }
        let closing = 1;
        while (source[j + closing] === "`") closing += 1;
        if (closing === run) {
          end = j + closing;
          break;
        }
        j += closing;
      }
      const stop = end < 0 ? i + run : end;
      out += source.slice(i, stop);
      i = stop;
      continue;
    }
    if (char === "\\") {
      const next = source[i + 1];
      if (next === "(" || next === "[") {
        const close = source.indexOf(next === "(" ? "\\)" : "\\]", i + 2);
        const body = close < 0 ? "" : source.slice(i + 2, close);
        if (close >= 0 && body.trim() !== "" && !crossesBlankLine(body)) {
          if (next === "[") {
            const lineStart = source.lastIndexOf("\n", i - 1) + 1;
            const prefix = source.slice(lineStart, i);
            const lineEnd = source.indexOf("\n", close);
            const rest = source.slice(close + 2, lineEnd < 0 ? length : lineEnd);
            if (/^[ \t>]*$/.test(prefix) && rest.trim() === "") {
              const lines = body
                .split("\n")
                .map((line, index) => (index === 0 ? line : line.replace(/^[ \t>]*/, "")).trim())
                .filter((line) => line !== "");
              out += `$$\n${lines.map((line) => `${prefix}${line}\n`).join("")}${prefix}$$`;
              i = close + 2;
              continue;
            }
          }
          out += `$$${body.replace(/\s*\n[ \t>]*/g, " ").trim()}$$`;
          i = close + 2;
          continue;
        }
      }
      out += char + (next ?? "");
      i += 2;
      continue;
    }
    if (char === "$") {
      if (source[i + 1] === "$") {
        // 独占一行开头的 $$ 是块公式围栏:一直跳到收尾的 $$(块里可以有空行);
        // 行内的 $$…$$ 只在同一段里找收尾,找不到就当字面文字,不能吞掉后面的内容。
        const lineStart = source.lastIndexOf("\n", i - 1) + 1;
        const fence = /^[ \t>]*$/.test(source.slice(lineStart, i));
        const close = source.indexOf("$$", i + 2);
        const inner = close < 0 ? "" : source.slice(i + 2, close);
        const stop = close >= 0 && (fence || !crossesBlankLine(inner)) ? close + 2 : i + 2;
        out += source.slice(i, stop);
        i = stop;
        continue;
      }
      const open = source[i + 1];
      if (!isSpace(open) && !isAlnum(source[i - 1])) {
        // 开 $ 之后的第一个 $ 必须就是合法的闭 $,否则放弃(`$5 和 $10` 不会和后面的 $x$ 配成一对);
        // 碰到反引号也放弃,公式不跨行内代码
        let close = -1;
        for (let j = i + 1; j < length && source[j] !== "\n" && source[j] !== "`"; j += 1) {
          if (source[j] === "\\") j += 1;
          else if (source[j] === "$") {
            if (!isSpace(source[j - 1]) && !/\d/.test(source[j + 1] ?? "")) close = j;
            break;
          }
        }
        if (close > i + 1) {
          out += `$$${source.slice(i + 1, close)}$$`;
          i = close + 1;
          continue;
        }
      }
    }
    out += char;
    i += 1;
  }
  return out;
}

export function normalizeMathDelimiters(text: string): string {
  if (!MATH_HINT.test(text)) return text;
  const lines = text.split("\n");
  const result: string[] = [];
  let pending: string[] = [];
  let fence: string | null = null;
  const flush = () => {
    if (pending.length > 0) result.push(convert(pending.join("\n")));
    pending = [];
  };
  for (const line of lines) {
    const opener = FENCE.exec(line)?.[1];
    if (fence !== null) {
      result.push(line);
      if (
        opener &&
        opener[0] === fence[0] &&
        opener.length >= fence.length &&
        line.trim() === opener
      )
        fence = null;
    } else if (opener) {
      flush();
      result.push(line);
      fence = opener;
    } else pending.push(line);
  }
  flush();
  return result.join("\n");
}
