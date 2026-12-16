import type { PickRect, PickResult } from "./picker.ts";

/**
 * 在浏览器里选中的元素 / 区域 → 发给 agent 的内容:一段文字(插进输入框)+ 截图附件。纯函数,方便测试。
 */

export interface AnnotationLabels {
  readonly page: string;
  readonly element: string;
  readonly region: string;
  readonly note: string;
}

/** 截图时在元素四周多留一点,看得清上下文。 */
export const SCREENSHOT_PADDING = 8;

/** 往外扩一圈并限制在视口里;返回整数像素。 */
export function padRect(
  rect: PickRect,
  padding: number,
  viewport: { width: number; height: number },
): PickRect {
  const x = Math.max(0, Math.floor(rect.x - padding));
  const y = Math.max(0, Math.floor(rect.y - padding));
  const right = Math.min(viewport.width, Math.ceil(rect.x + rect.width + padding));
  const bottom = Math.min(viewport.height, Math.ceil(rect.y + rect.height + padding));
  return { x, y, width: Math.max(1, right - x), height: Math.max(1, bottom - y) };
}

/** 代码块的围栏:比内容里最长的一串反引号多一个,内容里有 ``` 也不会提前结束。 */
function fence(content: string): string {
  const longest = Math.max(0, ...[...content.matchAll(/`+/g)].map((match) => match[0].length));
  return "`".repeat(Math.max(3, longest + 1));
}

/** 插进输入框的文字:页面地址、选择器和文字摘要、截短的 HTML(代码块)、用户写的说明。 */
export function annotationText(result: PickResult, note: string, labels: AnnotationLabels): string {
  const lines = [`${labels.page}: ${result.url}`];
  if (result.kind === "element") {
    const summary = result.text === "" ? "" : ` "${result.text.slice(0, 120)}"`;
    lines.push(`${labels.element}: \`${result.selector}\` (<${result.tag}>${summary})`);
    const marks = fence(result.html);
    lines.push(`${marks}html\n${result.html}\n${marks}`);
  } else {
    const { x, y, width, height } = result.rect;
    lines.push(
      `${labels.region}: ${Math.round(width)} × ${Math.round(height)} @ (${Math.round(x)}, ${Math.round(y)})`,
    );
  }
  const trimmed = note.trim();
  if (trimmed !== "") lines.push(`${labels.note}: ${trimmed}`);
  return lines.join("\n");
}

/** PNG/JPEG 的 data URL → File(页面的 CSP 不许 fetch data:,只能自己解)。 */
export function dataUrlToFile(dataUrl: string, name: string): File {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl);
  if (match === null) throw new Error("Not a base64 data URL.");
  const binary = atob(match[2]!);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new File([bytes], name, { type: match[1]! });
}
