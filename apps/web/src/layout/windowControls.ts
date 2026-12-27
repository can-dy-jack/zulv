import { titlebarActionUrl } from "@zulv/shared/titlebar";
import type { ThemeDefinition } from "../theme/tokens.ts";

/** 主题里写的颜色 → `#rrggbb`(认 `#rgb`、`#rrggbb`、`#rrggbbaa`,透明度不要);别的写法返回 null。 */
export function hexColor(value: string): string | null {
  const text = value.trim().toLowerCase();
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(text);
  if (short !== null) return `#${short[1]!.repeat(2)}${short[2]!.repeat(2)}${short[3]!.repeat(2)}`;
  const long = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/.exec(text);
  return long === null ? null : `#${long[1]}`;
}

/**
 * Windows 右上角系统按钮的配色:底下是面板的底色(线程顶栏、面板标签栏都是 bg-panel),符号和旁边的图标按钮一样用 text-2。
 * 自定义主题写了认不出的颜色,按深浅色兜底。纯函数,方便测试。
 */
export function overlayColorsOf(theme: Pick<ThemeDefinition, "tokens" | "colorScheme">): {
  readonly background: string;
  readonly symbol: string;
} {
  const dark = theme.colorScheme === "dark";
  return {
    background: hexColor(theme.tokens["bg-panel"]) ?? (dark ? "#000000" : "#ffffff"),
    symbol: hexColor(theme.tokens["text-2"]) ?? (dark ? "#ffffff" : "#000000"),
  };
}

interface ThemeSource {
  readonly getState: () => { readonly resolved: ThemeDefinition };
  readonly subscribe: (listener: () => void) => () => void;
}

/**
 * Windows 桌面版(`data-titlebar="overlay"`)才做:把主题配色报给桌面壳,换主题时再报一次。
 * 页面缩放、拖到分辨率不同的屏幕上(devicePixelRatio 变了)也报:桌面壳按缩放倍数换按钮的高度。
 */
export function startWindowControlsSync(theme: ThemeSource): () => void {
  if (document.documentElement.dataset.titlebar !== "overlay") return () => {};
  let last = "";
  const sync = () => {
    const url = titlebarActionUrl({
      kind: "overlay",
      ...overlayColorsOf(theme.getState().resolved),
    });
    const key = `${url} ${window.devicePixelRatio}`;
    if (key === last) return;
    last = key;
    window.open(url, "_blank");
  };
  sync();
  const unsubscribe = theme.subscribe(sync);
  window.addEventListener("resize", sync);
  return () => {
    unsubscribe();
    window.removeEventListener("resize", sync);
  };
}
