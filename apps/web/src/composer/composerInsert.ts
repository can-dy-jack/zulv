import { useEffect, useRef } from "react";

/**
 * 往当前页的输入框里追加一段文字,可以带上附件(终端的"添加到对话"、浏览器里选中的元素用)。
 * 页面上同时只有一个输入框。附件走输入框自己的上传(数量、大小、模型收不收图片的限制照旧)。
 */
const INSERT_EVENT = "zulv:composer-insert";

interface InsertDetail {
  readonly text: string;
  readonly files: ReadonlyArray<File>;
}

export function insertIntoComposer(text: string, files: ReadonlyArray<File> = []): void {
  window.dispatchEvent(new CustomEvent<InsertDetail>(INSERT_EVENT, { detail: { text, files } }));
}

/** 追加在已有内容之后,中间空一行。纯函数,方便测试。 */
export function appendToDraft(draft: string, text: string): string {
  const head = draft.replace(/\s+$/, "");
  return head === "" ? text : `${head}\n\n${text}`;
}

/** 输入框里调用:收到插入请求时交给 `onInsert`。 */
export function useComposerInsert(
  onInsert: (text: string, files: ReadonlyArray<File>) => void,
): void {
  const latest = useRef(onInsert);
  latest.current = onInsert;
  useEffect(() => {
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<Partial<InsertDetail> | undefined>).detail;
      const text = typeof detail?.text === "string" ? detail.text : "";
      const files = Array.isArray(detail?.files) ? detail.files : [];
      if (text !== "" || files.length > 0) latest.current(text, files);
    };
    window.addEventListener(INSERT_EVENT, listener);
    return () => window.removeEventListener(INSERT_EVENT, listener);
  }, []);
}
