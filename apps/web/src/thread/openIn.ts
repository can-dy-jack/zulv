import type { EditorInfo } from "@zulv/contracts";

const LAST_EDITOR_KEY = "zulv.editor.last";

export function readLastEditor(): string | null {
  try {
    return localStorage.getItem(LAST_EDITOR_KEY);
  } catch {
    return null;
  }
}

export function rememberEditor(editorId: string): void {
  try {
    localStorage.setItem(LAST_EDITOR_KEY, editorId);
  } catch {
    // 存不下就算了:下次还是默认的第一个
  }
}

/** 按钮默认用哪个:上次选的还在就用它,否则用文件管理器(访达),没有就是列表里第一项。纯函数。 */
export function pickEditor(
  editors: ReadonlyArray<EditorInfo>,
  lastId: string | null,
): EditorInfo | undefined {
  return (
    editors.find((editor) => editor.id === lastId) ??
    editors.find((editor) => editor.kind === "file-manager") ??
    editors[0]
  );
}
