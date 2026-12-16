import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { insertIntoComposer } from "../composer/composerInsert.ts";
import { useTranslation } from "../i18n/index.ts";
import { useTheme } from "../theme/index.ts";
import { AnnotationCard } from "./AnnotationCard.tsx";
import { annotationText, dataUrlToFile, padRect, SCREENSHOT_PADDING } from "./annotation.ts";
import { browserStore } from "./browserStore.ts";
import { cancelPickerScript, pickerScript, type PickMode, type PickResult } from "./picker.ts";

/**
 * 浏览器标签页的"选择元素 / 框选区域":在网页里选(picker.ts),选中后截图、弹出说明卡片,
 * 确认后把一段描述和截图插进输入框。切走标签页、网页导航、再点一次按钮都会取消。
 */
export function usePicker({
  threadId,
  surfaceId,
  placeholder,
  url,
}: {
  readonly threadId: string;
  readonly surfaceId: string;
  readonly placeholder: RefObject<HTMLDivElement | null>;
  /** 页面当前地址:变了(导航)就取消正在进行的选择。 */
  readonly url: string;
}): {
  readonly mode: PickMode | null;
  readonly toggle: (mode: PickMode) => void;
  readonly card: ReactNode;
} {
  const { t } = useTranslation();
  const accent = useTheme().resolved.tokens["accent"];
  const [mode, setMode] = useState<PickMode | null>(null);
  const [picked, setPicked] = useState<{ result: PickResult; preview: string | null } | null>(null);
  /** 每次开始/取消加一:晚到的旧结果对不上号就丢掉。 */
  const run = useRef(0);
  const modeRef = useRef(mode);
  modeRef.current = mode;

  const driver = () => browserStore.driver(threadId, surfaceId);
  const cancel = () => {
    run.current += 1;
    setMode(null);
    void driver()
      ?.evaluate(cancelPickerScript)
      .catch(() => {});
  };

  const start = async (next: PickMode) => {
    const current = driver();
    if (current === undefined) return;
    const token = ++run.current;
    setMode(next);
    setPicked(null);
    current.focus();
    let result: PickResult | null = null;
    try {
      result = (await current.evaluate(
        pickerScript(
          next,
          accent,
          next === "element" ? t("browser.pick.elementHint") : t("browser.pick.regionHint"),
        ),
      )) as PickResult | null;
    } catch {
      // 页面导航了、webview 没了:当作取消
    }
    if (token !== run.current) return;
    setMode(null);
    if (result === null) return;
    const element = placeholder.current;
    let preview: string | null = null;
    if (element !== null)
      try {
        preview = await current.screenshot(
          padRect(result.rect, result.kind === "element" ? SCREENSHOT_PADDING : 0, {
            width: element.clientWidth,
            height: element.clientHeight,
          }),
        );
      } catch {
        // 截不到图就只发文字
      }
    if (token === run.current) setPicked({ result, preview });
  };

  // 网页导航了:正在进行的选择作废
  useEffect(() => {
    if (modeRef.current !== null) {
      run.current += 1;
      setMode(null);
    }
  }, [url]);

  // 标签页不显示了(切走、换线程):取消页面里的选择器
  useEffect(
    () => () => {
      if (modeRef.current === null) return;
      run.current += 1;
      void browserStore
        .driver(threadId, surfaceId)
        ?.evaluate(cancelPickerScript)
        .catch(() => {});
    },
    [threadId, surfaceId],
  );

  const confirm = (note: string) => {
    if (picked === null) return;
    const text = annotationText(picked.result, note, {
      page: t("browser.annotation.page"),
      element: t("browser.annotation.element"),
      region: t("browser.annotation.region"),
      note: t("browser.annotation.note"),
    });
    let files: File[] = [];
    try {
      if (picked.preview !== null)
        files = [dataUrlToFile(picked.preview, `browser-${picked.result.kind}-${Date.now()}.png`)];
    } catch {
      // 截图坏了:只发文字
    }
    insertIntoComposer(text, files);
    setPicked(null);
  };

  const card =
    picked === null || placeholder.current === null ? null : (
      <AnnotationCard
        anchor={placeholder.current}
        result={picked.result}
        preview={picked.preview}
        onConfirm={confirm}
        onCancel={() => setPicked(null)}
      />
    );

  return {
    mode,
    toggle: (next) => (mode === next ? cancel() : void start(next)),
    card,
  };
}
