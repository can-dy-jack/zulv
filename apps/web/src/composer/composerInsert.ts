import { useEffect, useRef } from "react";

/** 往当前页的输入框里追加一段文字(终端的"添加到对话"用)。页面上同时只有一个输入框。 */
const INSERT_EVENT = "zulv:composer-insert";

export function insertIntoComposer(text: string): void {
  window.dispatchEvent(new CustomEvent<string>(INSERT_EVENT, { detail: text }));
}

/** 追加在已有内容之后,中间空一行。纯函数,方便测试。 */
export function appendToDraft(draft: string, text: string): string {
  const head = draft.replace(/\s+$/, "");
  return head === "" ? text : `${head}\n\n${text}`;
}

/** 输入框里调用:收到插入请求时交给 `onInsert`。 */
export function useComposerInsert(onInsert: (text: string) => void): void {
  const latest = useRef(onInsert);
  latest.current = onInsert;
  useEffect(() => {
    const listener = (event: Event) => {
      const text: unknown = (event as CustomEvent<unknown>).detail;
      if (typeof text === "string" && text !== "") latest.current(text);
    };
    window.addEventListener(INSERT_EVENT, listener);
    return () => window.removeEventListener(INSERT_EVENT, listener);
  }, []);
}
