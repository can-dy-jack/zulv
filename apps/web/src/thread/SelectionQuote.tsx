import { TextQuote } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { insertIntoComposer } from "../composer/composerInsert.ts";
import { Button } from "../ui/Button.tsx";
import { citableRange, toQuote } from "./quote.ts";
import styles from "./SelectionQuote.module.css";

interface Anchor {
  readonly x: number;
  readonly y: number;
  readonly below: boolean;
}

const GAP_PX = 6;
// 按钮中心离窗口左右边的最小距离,和放在选区上方需要的最小空间
const SIDE_PX = 72;
const TOP_PX = 48;

/** 当前选区该在哪浮出按钮;不在某条回复里、或看不见(滚到顶栏、输入框下面)时为 null。 */
function readAnchor(): Anchor | null {
  const selection = window.getSelection();
  if (selection === null || selection.rangeCount === 0 || selection.isCollapsed) return null;
  const found = citableRange(selection.getRangeAt(0));
  if (found === null || selection.toString().trim() === "") return null;
  // 第一处露在外面的选中行
  const visible = Array.from(found.range.getClientRects()).find((rect) => {
    if (rect.width === 0 || rect.height === 0) return false;
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return hit !== null && found.host.contains(hit);
  });
  if (visible === undefined) return null;
  const bounds = found.range.getBoundingClientRect();
  const below = visible.top < TOP_PX;
  return {
    x: Math.min(
      Math.max(bounds.left + bounds.width / 2, SIDE_PX),
      Math.max(window.innerWidth - SIDE_PX, SIDE_PX),
    ),
    y: below ? visible.bottom + GAP_PX : visible.top - GAP_PX,
    below,
  };
}

/** 选中的文字,不带代码块标题栏这类界面文字(和查找一样认 `data-find-ignore`)。 */
function selectedText(): string {
  const selection = window.getSelection();
  if (selection === null || selection.rangeCount === 0) return "";
  const found = citableRange(selection.getRangeAt(0));
  if (found === null) return "";
  // 浏览器的 toString 会跳过 user-select: none 的内容:只在读的这一下设上,平时照常能选能复制
  const chrome = Array.from(found.host.querySelectorAll<HTMLElement>("[data-find-ignore]"));
  for (const element of chrome) element.style.userSelect = "none";
  const text = selection.toString();
  for (const element of chrome) element.style.removeProperty("user-select");
  return text;
}

/** 在 agent 回复里选中文字后浮出"添加到对话":把选中的部分作为引用追加进输入框。 */
export function SelectionQuote() {
  const { t } = useTranslation();
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let pressed = false;
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setAnchor(pressed ? null : readAnchor()));
    };
    const onButton = (event: Event) =>
      event.target instanceof Node && button.current?.contains(event.target) === true;
    // 拖选过程中不出按钮,松开鼠标才算选完
    const down = (event: PointerEvent) => {
      if (onButton(event)) return;
      pressed = true;
      setAnchor(null);
    };
    const up = () => {
      pressed = false;
      update();
    };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("pointercancel", up, true);
    document.addEventListener("selectionchange", update);
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("pointercancel", up, true);
      document.removeEventListener("selectionchange", update);
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, []);

  if (anchor === null) return null;
  return createPortal(
    <div
      className={styles.root}
      data-below={anchor.below || undefined}
      style={{ left: anchor.x, top: anchor.y }}
    >
      <Button
        ref={button}
        variant="ghost"
        size="sm"
        // 按下时不清掉选区
        onPointerDown={(event) => event.preventDefault()}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          const text = selectedText();
          // 结尾空一行,光标停在引用下面接着写
          if (text.trim() !== "") insertIntoComposer(`${toQuote(text)}\n\n`);
          window.getSelection()?.removeAllRanges();
          setAnchor(null);
        }}
      >
        <TextQuote size={14} strokeWidth={1.75} aria-hidden />
        {t("timeline.cite")}
      </Button>
    </div>,
    document.body,
  );
}
