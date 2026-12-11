import { useRef, useState } from "react";
import {
  detectComposerTrigger,
  isSameComposerTrigger,
  type ComposerTrigger,
} from "./composerTrigger.ts";

/**
 * 输入框里开着的是哪个触发词(`/` 或 `@`,照 Dispatch 的 `useComposerTriggerState`):改了字才会弹出;
 * 只移动光标只会收起;Esc 收起之后,同一个词里接着打字也不再弹出,换一个词才行。
 */
export function useComposerTrigger() {
  const [trigger, setTrigger] = useState<ComposerTrigger | null>(null);
  // 按键处理在 React 提交之前就要读到
  const active = useRef<ComposerTrigger | null>(null);
  const dismissed = useRef<ComposerTrigger | null>(null);
  const activate = (next: ComposerTrigger | null) => {
    active.current = next;
    setTrigger(next);
  };
  return {
    trigger,
    /** 改了字之后,带上光标位置。 */
    onEdit(text: string, cursor: number) {
      const candidate = detectComposerTrigger(text, cursor);
      if (isSameComposerTrigger(dismissed.current, candidate)) return activate(null);
      dismissed.current = null;
      activate(candidate);
    },
    /** 光标动了但没改字。 */
    onCaret(text: string, cursor: number) {
      const candidate = detectComposerTrigger(text, cursor);
      if (!isSameComposerTrigger(dismissed.current, candidate)) dismissed.current = null;
      activate(isSameComposerTrigger(active.current, candidate) ? candidate : null);
    },
    /** Esc:收起这个词的列表。 */
    dismiss() {
      dismissed.current = active.current;
      activate(null);
    },
    /** 草稿被整个换掉(发出、选中一项、插入):按新的光标重新判断。 */
    reset(text: string, cursor: number) {
      dismissed.current = null;
      activate(detectComposerTrigger(text, cursor));
    },
    /** 失焦:收起,但不算 Esc。 */
    close() {
      activate(null);
    },
  };
}
