/**
 * Windows 桌面版的标题栏在桌面壳和网页之间共用的约定。
 * 窗口用 `titleBarStyle: "hidden"` + `titleBarOverlay`(Window Controls Overlay):内容延伸到标题栏下面,
 * 右上角是系统画的最小化 / 最大化 / 关闭,标题栏那一行由网页自己画(和 macOS 的 hiddenInset 一样),
 * 系统菜单栏跟着去掉了,左上角放一个应用菜单按钮代替它。
 * 桌面壳没有 preload:网页 → 主进程用 `window.open("zulv-titlebar://…")`,由主进程的 `setWindowOpenHandler` 拦下来执行。
 */

/** 标题栏那一行的高度(CSS px;页面缩放为 1 时等于 DIP),和 base.css 里 overlay 的 `--titlebar-inset` 一致。 */
export const TITLEBAR_OVERLAY_HEIGHT = 40;

const SCHEME = "zulv-titlebar:";

export type TitlebarAction =
  /** 系统窗口按钮跟着主题换色:`background` 是按钮底下网页的底色,`symbol` 是按钮符号的颜色,都是 `#rrggbb`。 */
  | { readonly kind: "overlay"; readonly background: string; readonly symbol: string }
  /** 弹出应用菜单,`x`、`y` 是菜单左上角在页面里的位置(CSS px)。 */
  | { readonly kind: "menu"; readonly x: number; readonly y: number };

const HEX = /^#[0-9a-f]{6}$/;
const MAX_COORDINATE = 100_000;

/** 网页拼出交给 `window.open` 的地址。 */
export function titlebarActionUrl(action: TitlebarAction): string {
  if (action.kind === "menu")
    return `${SCHEME}//menu?x=${Math.round(action.x)}&y=${Math.round(action.y)}`;
  const params = new URLSearchParams({ background: action.background, symbol: action.symbol });
  return `${SCHEME}//overlay?${params.toString()}`;
}

/** 主进程在 `setWindowOpenHandler` 里认出网页发来的标题栏动作;不是合法的动作一律返回 null。 */
export function parseTitlebarAction(url: string): TitlebarAction | null {
  if (!url.startsWith(SCHEME)) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.pathname !== "" && parsed.pathname !== "/") return null;
  const params = parsed.searchParams;
  if (parsed.hostname === "overlay") {
    const background = params.get("background")?.toLowerCase() ?? "";
    const symbol = params.get("symbol")?.toLowerCase() ?? "";
    return HEX.test(background) && HEX.test(symbol)
      ? { kind: "overlay", background, symbol }
      : null;
  }
  if (parsed.hostname === "menu") {
    const x = Number(params.get("x"));
    const y = Number(params.get("y"));
    const valid = (value: number) =>
      Number.isFinite(value) && value >= 0 && value <= MAX_COORDINATE;
    return valid(x) && valid(y) ? { kind: "menu", x, y } : null;
  }
  return null;
}

/**
 * 主进程交给 `titleBarOverlay` 的颜色。底色透明:按钮底下露出网页自己画的标题栏,打开对话框时遮罩也能盖过去;
 * 但 RGB 保留网页的底色——系统按钮悬停时那层浅色或深色是按这个 RGB 算的,浅色主题得给浅色才有深色的悬停底。
 * 避开全 0:有报告说 `rgba(0, 0, 0, 0)` 在一些版本里等于"没设",会退回系统默认的不透明色。
 */
export function overlayColors(
  background: string,
  symbol: string,
): { readonly color: string; readonly symbolColor: string } {
  const channels = [1, 3, 5].map((index) =>
    Number.parseInt(background.slice(index, index + 2), 16),
  );
  const rgb = channels.every((value) => value === 0) ? [1, 1, 1] : channels;
  return { color: `rgba(${rgb.join(", ")}, 0)`, symbolColor: symbol };
}
