/**
 * 在网页里选元素 / 框选区域(浏览器标签页工具栏的"选择元素""框选区域"):
 * 注入一段脚本,悬停高亮(标签名和尺寸),点一下选中,或按住拖出一个矩形;Esc 取消。
 * 脚本返回一个 promise(`executeJavaScript` 会等它),选完才 resolve,所以不需要别的通道把结果传回来。
 *
 * `runPicker` 整段 `toString()` 后注入页面,函数体必须自给自足。页面上同时只有一个选择器,
 * 再开一个会先取消上一个;`cancelPickerScript` 从外面取消(切走标签页、再点一次按钮)。
 */

export type PickMode = "element" | "region";

export interface PickRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** 选中的东西;取消是 null。坐标是视口里的 CSS 像素(截图用)。 */
export type PickResult =
  | {
      readonly kind: "element";
      readonly url: string;
      readonly title: string;
      readonly rect: PickRect;
      readonly selector: string;
      readonly tag: string;
      /** 元素里的文字(截短)。 */
      readonly text: string;
      /** 截短的 outerHTML。 */
      readonly html: string;
    }
  | {
      readonly kind: "region";
      readonly url: string;
      readonly title: string;
      readonly rect: PickRect;
    };

/* eslint-disable */
function runPicker(mode: PickMode, color: string, hint: string): Promise<PickResult | null> {
  const host = window as unknown as { __zulvPicker?: { cancel(): void } };
  host.__zulvPicker?.cancel();

  const MAX_HTML = 2000;
  const MAX_TEXT = 300;
  const root = document.createElement("div");
  root.setAttribute("data-zulv-picker", "");
  root.style.cssText =
    "position:fixed;inset:0;z-index:2147483647;pointer-events:none;font:12px/1.4 system-ui,sans-serif;";
  const box = document.createElement("div");
  box.style.cssText = `position:fixed;display:none;box-sizing:border-box;border:2px solid ${color};background:${color}22;border-radius:2px;pointer-events:none;`;
  const label = document.createElement("div");
  label.style.cssText = `position:fixed;display:none;padding:2px 6px;border-radius:4px;background:${color};color:#fff;white-space:nowrap;pointer-events:none;`;
  const banner = document.createElement("div");
  banner.textContent = hint;
  banner.style.cssText =
    "position:fixed;top:8px;left:50%;transform:translateX(-50%);padding:4px 10px;border-radius:6px;background:rgba(0,0,0,.75);color:#fff;white-space:nowrap;pointer-events:none;";
  root.append(box, label, banner);
  if (mode === "region") {
    root.style.pointerEvents = "auto";
    root.style.cursor = "crosshair";
  }
  document.documentElement.append(root);

  const show = (
    rect: { left: number; top: number; width: number; height: number },
    text: string,
  ) => {
    box.style.display = "block";
    box.style.left = `${rect.left}px`;
    box.style.top = `${rect.top}px`;
    box.style.width = `${rect.width}px`;
    box.style.height = `${rect.height}px`;
    label.style.display = text === "" ? "none" : "block";
    label.textContent = text;
    const above = rect.top - 22;
    label.style.left = `${Math.max(0, rect.left)}px`;
    label.style.top = `${above >= 0 ? above : rect.top + rect.height + 2}px`;
  };

  const describe = (el: Element) => {
    const tag = el.tagName.toLowerCase();
    const id = el.id === "" ? "" : `#${el.id}`;
    const classes = [...el.classList]
      .slice(0, 2)
      .map((name) => `.${name}`)
      .join("");
    return `${tag}${id}${classes}`;
  };

  const escape = (value: string) =>
    typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(value) : value;

  /** 一个(尽量短、尽量稳)能唯一找到它的 CSS 选择器。 */
  const selectorOf = (el: Element): string => {
    if (el.id !== "" && document.querySelectorAll(`#${escape(el.id)}`).length === 1)
      return `#${escape(el.id)}`;
    const parts: string[] = [];
    let current: Element | null = el;
    while (current !== null && current !== document.documentElement && parts.length < 6) {
      let part = current.tagName.toLowerCase();
      if (current.id !== "") {
        parts.unshift(`#${escape(current.id)}`);
        break;
      }
      const classes = [...current.classList]
        .filter((name) => /^[A-Za-z][\w-]{0,40}$/.test(name))
        .slice(0, 2);
      if (classes.length > 0) part += classes.map((name) => `.${escape(name)}`).join("");
      const parent: Element | null = current.parentElement;
      if (parent !== null) {
        const same = [...parent.children].filter((child) => child.tagName === current!.tagName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(current) + 1})`;
      }
      parts.unshift(part);
      const selector = parts.join(" > ");
      try {
        if (document.querySelectorAll(selector).length === 1) return selector;
      } catch {
        // 拼出了不合法的选择器:接着往上
      }
      current = parent;
    }
    return parts.join(" > ");
  };

  return new Promise<PickResult | null>((resolve) => {
    let target: Element | null = null;
    let start: { x: number; y: number } | null = null;
    let done = false;
    const finish = (result: PickResult | null) => {
      if (done) return;
      done = true;
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointerup", onUp, true);
      for (const type of SWALLOWED) window.removeEventListener(type, swallow, true);
      window.removeEventListener("keydown", onKey, true);
      root.remove();
      if (host.__zulvPicker === controller) delete host.__zulvPicker;
      // 等遮罩真的从画面上消失再交出结果(调用方接着要截图)
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(result)));
    };
    const controller = { cancel: () => finish(null) };
    // 用 pointer 事件选;之后的鼠标兼容事件和点击都吞掉,别让页面自己响应
    // (在 pointerdown 上 preventDefault 会让浏览器不再发 mousedown/mouseup,所以不能拿它们来选)
    const SWALLOWED = ["mousedown", "mouseup", "click", "dblclick", "auxclick", "contextmenu"];
    host.__zulvPicker = controller;

    const swallow = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      swallow(event);
      finish(null);
    };
    const onMove = (event: PointerEvent) => {
      if (mode === "region") {
        if (start === null) return;
        const left = Math.min(start.x, event.clientX);
        const top = Math.min(start.y, event.clientY);
        show(
          {
            left,
            top,
            width: Math.abs(event.clientX - start.x),
            height: Math.abs(event.clientY - start.y),
          },
          `${Math.abs(event.clientX - start.x)} × ${Math.abs(event.clientY - start.y)}`,
        );
        return;
      }
      const el = document.elementFromPoint(event.clientX, event.clientY);
      if (el === null || el === target || root.contains(el)) return;
      target = el;
      const rect = el.getBoundingClientRect();
      show(rect, `${describe(el)}  ${Math.round(rect.width)} × ${Math.round(rect.height)}`);
    };
    const onDown = (event: PointerEvent) => {
      swallow(event);
      if (event.button !== 0) return;
      if (mode === "region") start = { x: event.clientX, y: event.clientY };
    };
    const onUp = (event: PointerEvent) => {
      swallow(event);
      if (event.button !== 0) return;
      const base = { url: location.href, title: document.title };
      if (mode === "region") {
        if (start === null) return;
        const x = Math.max(0, Math.min(start.x, event.clientX));
        const y = Math.max(0, Math.min(start.y, event.clientY));
        const width = Math.abs(event.clientX - start.x);
        const height = Math.abs(event.clientY - start.y);
        start = null;
        // 只点了一下、没拖:不算
        if (width < 4 || height < 4) {
          box.style.display = "none";
          label.style.display = "none";
          return;
        }
        finish({ kind: "region", ...base, rect: { x, y, width, height } });
        return;
      }
      const el = target ?? document.elementFromPoint(event.clientX, event.clientY);
      if (el === null) return;
      const rect = el.getBoundingClientRect();
      const html = el.outerHTML;
      const text = ((el as HTMLElement).innerText ?? el.textContent ?? "")
        .replace(/\s+/g, " ")
        .trim();
      finish({
        kind: "element",
        ...base,
        rect: {
          x: Math.max(0, rect.left),
          y: Math.max(0, rect.top),
          width: Math.min(rect.width, window.innerWidth - Math.max(0, rect.left)),
          height: Math.min(rect.height, window.innerHeight - Math.max(0, rect.top)),
        },
        selector: selectorOf(el),
        tag: el.tagName.toLowerCase(),
        text: text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text,
        html: html.length > MAX_HTML ? `${html.slice(0, MAX_HTML)}…` : html,
      });
    };
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointerup", onUp, true);
    for (const type of SWALLOWED) window.addEventListener(type, swallow, true);
    window.addEventListener("keydown", onKey, true);
  });
}
/* eslint-enable */

/** 开始选择的脚本(promise 在选中或取消时 resolve)。 */
export function pickerScript(mode: PickMode, color: string, hint: string): string {
  return `(${runPicker.toString()})(${JSON.stringify(mode)}, ${JSON.stringify(color)}, ${JSON.stringify(hint)})`;
}

/** 从外面取消正在进行的选择(没有就什么也不做)。 */
export const cancelPickerScript = "window.__zulvPicker?.cancel(); null";
