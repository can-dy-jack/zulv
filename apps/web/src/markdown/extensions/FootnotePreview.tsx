import { useCallback, useState, type AnchorHTMLAttributes } from "react";
import { HoverCard } from "../../ui/HoverCard.tsx";

/** 脚注引用 `<a href="#…fn-1">` 指向的脚注条目(`<li id>`);找不到(流式输出时定义还没到)返回 null。 */
function footnoteItem(href: string): HTMLElement | null {
  try {
    return document.getElementById(decodeURIComponent(href.slice(1)));
  } catch {
    return null;
  }
}

/**
 * 把脚注条目复制进预览卡片。复制的是已经渲染好的 DOM(同一份 React 输出,仍是转义过的),
 * 去掉回跳链接,并去掉所有 id,否则页面里会出现重复 id,脚注锚点可能跳到预览里的副本。
 */
function fillPreview(element: HTMLElement | null, href: string) {
  const item = footnoteItem(href);
  if (element === null || item === null) return;
  element.replaceChildren(...Array.from(item.childNodes, (node) => node.cloneNode(true)));
  for (const backref of element.querySelectorAll("[data-footnote-backref]")) backref.remove();
  for (const node of element.querySelectorAll("[id]")) node.removeAttribute("id");
}

/** 脚注引用:悬停或聚焦时在卡片里预览脚注内容,点击仍是页内跳转。 */
export function FootnoteRef({
  href,
  ...props
}: AnchorHTMLAttributes<HTMLAnchorElement> & { readonly href: string }) {
  const [open, setOpen] = useState(false);
  const fill = useCallback((element: HTMLElement | null) => fillPreview(element, href), [href]);
  return (
    <HoverCard
      open={open}
      onOpenChange={(next) => setOpen(next && footnoteItem(href) !== null)}
      trigger={<a href={href} {...props} />}
    >
      <div className="markdown" ref={fill} />
    </HoverCard>
  );
}
