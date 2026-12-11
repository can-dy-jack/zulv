import { MAX_THREAD_TITLE_CHARS } from "@zulv/contracts";
import { useState, type KeyboardEvent } from "react";

/**
 * 就地改名的输入框(线程顶栏、侧栏共用):回车或失焦提交,Esc 取消;空的或没变的不提交。
 * 外观由调用处的 `className` 决定。
 */
export function TitleInput({
  title,
  label,
  className,
  onCommit,
  onCancel,
}: {
  readonly title: string;
  readonly label: string;
  readonly className: string | undefined;
  readonly onCommit: (title: string) => void;
  readonly onCancel: () => void;
}) {
  const [draft, setDraft] = useState(title);
  const [done, setDone] = useState(false);
  const finish = (commit: boolean) => {
    if (done) return;
    setDone(true);
    const next = draft.trim();
    if (commit && next !== "" && next !== title) onCommit(next);
    else onCancel();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      finish(true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      // 侧栏里 Esc 还会清空搜索,这里吃掉
      event.stopPropagation();
      finish(false);
    }
  };
  return (
    <input
      className={`${className ?? ""} no-drag`}
      value={draft}
      aria-label={label}
      maxLength={MAX_THREAD_TITLE_CHARS}
      spellCheck={false}
      autoFocus
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={onKeyDown}
      onBlur={() => finish(true)}
    />
  );
}
