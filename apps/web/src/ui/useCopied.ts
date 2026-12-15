import { useCallback, useEffect, useRef, useState } from "react";

/** 写剪贴板;给了 html 就同时写 text/html(粘到表格软件、文档里保留结构),不支持时退回纯文本。 */
function writeClipboard(text: string, html?: string) {
  const clipboard = navigator.clipboard;
  if (clipboard === undefined) return;
  if (html !== undefined && typeof ClipboardItem !== "undefined") {
    const item = new ClipboardItem({
      "text/plain": new Blob([text], { type: "text/plain" }),
      "text/html": new Blob([html], { type: "text/html" }),
    });
    void clipboard.write([item]).catch(() => clipboard.writeText(text));
    return;
  }
  void clipboard.writeText(text);
}

/** 复制到剪贴板,并在 1.5 秒内保持 `copied`;连点会重新计时,卸载时清掉计时器。 */
export function useCopied(): readonly [
  copied: boolean,
  copy: (text: string, html?: string) => void,
] {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = useCallback((text: string, html?: string) => {
    writeClipboard(text, html);
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  }, []);
  return [copied, copy];
}
