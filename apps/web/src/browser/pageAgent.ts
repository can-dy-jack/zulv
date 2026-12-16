/**
 * 注入到网页里的脚本(agent 控制浏览器用):生成带 ref 的精简可访问性树(写法和 Playwright MCP 的 snapshot 一致)、
 * ref → 元素、元素在视口里的位置、聚焦/清空输入框、滚动、找文字。
 *
 * `installPageAgent` 会被 `toString()` 后整段注入页面(`executeJavaScript`),所以函数体必须自给自足:
 * 不能引用外面的任何东西。每次调用都先带上它(页面一导航就没了),装过同一版本就跳过。
 * 装在 `window.__zulvAgent` 上;页面自己的脚本也看得见它,所以里面不放任何敏感的东西。
 */

/** 页面里那个对象的样子(hostClient 拼调用语句时用)。 */
export interface PageAgent {
  snapshot(): string;
  /** 把元素滚进视口中间,返回它的中心点(视口 CSS 像素);看不见报错。 */
  point(ref: string): { x: number; y: number };
  /** 元素的位置(截图用)。 */
  rect(ref: string): { x: number; y: number; width: number; height: number };
  /** 聚焦可编辑元素;`clear` 时选中已有内容(接着输入就替换掉)。 */
  focus(ref: string, clear: boolean): void;
  scroll(ref: string | null, dx: number, dy: number): { x: number; y: number };
  hasText(text: string): boolean;
  /** 用页面里合成的事件点击(网页版没有可信事件时用)。 */
  click(ref: string, clicks: number, button: "left" | "right" | "middle"): void;
  /** 用页面里合成的事件按键(网页版):回车会提交表单,能输入的字符直接插进焦点。 */
  press(key: string, modifiers: ReadonlyArray<string>): void;
}

const VERSION = 2;

/* eslint-disable */
function installPageAgent(version: number): void {
  const host = window as unknown as { __zulvAgent?: PageAgent & { version: number } };
  if (host.__zulvAgent?.version === version) return;
  let refs = new Map<string, Element>();
  const MAX_CHARS = 40000;
  const MAX_NODES = 6000;

  const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);
  const squash = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();
  const quote = (text: string) => JSON.stringify(text);

  const hidden = (el: Element): boolean => {
    if (el.getAttribute("aria-hidden") === "true" || (el as HTMLElement).hidden) return true;
    const check = (el as Element & { checkVisibility?: (o: object) => boolean }).checkVisibility;
    if (typeof check === "function")
      return !check.call(el, { visibilityProperty: true, contentVisibilityAuto: true });
    const style = getComputedStyle(el);
    return style.display === "none" || style.visibility === "hidden";
  };

  const INPUT_ROLES: Record<string, string> = {
    button: "button",
    submit: "button",
    reset: "button",
    image: "button",
    checkbox: "checkbox",
    radio: "radio",
    range: "slider",
    search: "searchbox",
    file: "button",
    color: "button",
  };

  const roleOf = (el: Element): string | null => {
    const explicit = el.getAttribute("role")?.trim().split(/\s+/)[0];
    if (explicit !== undefined && explicit !== "") return explicit;
    const tag = el.tagName.toLowerCase();
    switch (tag) {
      case "a":
        return el.hasAttribute("href") ? "link" : null;
      case "button":
      case "summary":
        return "button";
      case "input": {
        const type = (el as HTMLInputElement).type;
        if (type === "hidden") return null;
        return INPUT_ROLES[type] ?? "textbox";
      }
      case "textarea":
        return "textbox";
      case "select":
        return (el as HTMLSelectElement).multiple ? "listbox" : "combobox";
      case "option":
        return "option";
      case "img":
        return el.getAttribute("alt") === "" ? null : "img";
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6":
        return "heading";
      case "nav":
        return "navigation";
      case "main":
        return "main";
      case "aside":
        return "complementary";
      case "form":
        return "form";
      case "dialog":
        return "dialog";
      case "ul":
      case "ol":
        return "list";
      case "li":
        return "listitem";
      case "table":
        return "table";
      case "tr":
        return "row";
      case "th":
        return "columnheader";
      case "td":
        return "cell";
      case "p":
        return "paragraph";
      case "progress":
        return "progressbar";
      case "iframe":
        return "iframe";
      case "details":
        return "group";
      default:
        if ((el as HTMLElement).isContentEditable && el.getAttribute("contenteditable") !== null)
          return "textbox";
        return null;
    }
  };

  const textOfIds = (ids: string) =>
    squash(
      ids
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" "),
    );

  /** 名字取自内容的角色:里面的文字已经算进名字,不再往下列。 */
  const NAME_FROM_CONTENT = new Set([
    "link",
    "button",
    "heading",
    "option",
    "tab",
    "menuitem",
    "columnheader",
    "cell",
    "treeitem",
    "switch",
  ]);
  /** 不往下走的角色(叶子)。 */
  const LEAF = new Set([
    ...NAME_FROM_CONTENT,
    "textbox",
    "searchbox",
    "img",
    "checkbox",
    "radio",
    "slider",
    "combobox",
    "progressbar",
    "iframe",
  ]);

  const nameOf = (el: Element, role: string): string => {
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy !== null) {
      const text = textOfIds(labelledBy);
      if (text !== "") return text;
    }
    const aria = squash(el.getAttribute("aria-label"));
    if (aria !== "") return aria;
    if (
      el instanceof HTMLInputElement ||
      el instanceof HTMLTextAreaElement ||
      el instanceof HTMLSelectElement
    ) {
      const labels = el.labels;
      if (labels !== null && labels.length > 0) {
        const text = squash([...labels].map((label) => label.innerText).join(" "));
        if (text !== "") return text;
      }
      if (
        el instanceof HTMLInputElement &&
        (el.type === "submit" || el.type === "button" || el.type === "reset")
      )
        return squash(el.value);
      const placeholder = squash(el.getAttribute("placeholder"));
      if (placeholder !== "") return placeholder;
    }
    if (el instanceof HTMLImageElement) return squash(el.alt);
    if (NAME_FROM_CONTENT.has(role))
      return clip(squash((el as HTMLElement).innerText ?? el.textContent), 120);
    return squash(el.getAttribute("title"));
  };

  const valueOf = (el: Element): string | null => {
    if (el instanceof HTMLInputElement) {
      if (["checkbox", "radio", "button", "submit", "reset", "image", "file"].includes(el.type))
        return null;
      return el.type === "password" ? "•".repeat(Math.min(el.value.length, 8)) : el.value;
    }
    if (el instanceof HTMLTextAreaElement) return el.value;
    if (el instanceof HTMLSelectElement)
      return [...el.selectedOptions].map((option) => squash(option.text)).join(", ");
    if ((el as HTMLElement).isContentEditable) return squash((el as HTMLElement).innerText);
    return null;
  };

  const attrsOf = (el: Element, role: string): string => {
    const parts: string[] = [];
    if (role === "heading") {
      const level = el.getAttribute("aria-level") ?? /^h(\d)$/i.exec(el.tagName)?.[1];
      if (level !== undefined && level !== null) parts.push(`level=${level}`);
    }
    const checked =
      el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")
        ? el.checked
        : el.getAttribute("aria-checked") === "true";
    if (checked) parts.push("checked");
    if ((el as HTMLButtonElement).disabled === true || el.getAttribute("aria-disabled") === "true")
      parts.push("disabled");
    const expanded = el.getAttribute("aria-expanded");
    if (expanded !== null) parts.push(`expanded=${expanded}`);
    if (
      el.getAttribute("aria-selected") === "true" ||
      (el instanceof HTMLOptionElement && el.selected)
    )
      parts.push("selected");
    if (role === "link") {
      const href = el.getAttribute("href") ?? "";
      if (href !== "" && !href.startsWith("javascript:")) parts.push(`url=${clip(href, 120)}`);
    }
    return parts.map((part) => ` [${part}]`).join("");
  };

  /** 没有角色但看起来能点的(React 的 div onClick):cursor:pointer 或可以 tab 到。 */
  const clickable = (el: Element): boolean => {
    const tabIndex = el.getAttribute("tabindex");
    if (tabIndex !== null && Number(tabIndex) >= 0) return true;
    if (getComputedStyle(el).cursor !== "pointer") return false;
    const parent = el.parentElement;
    return parent === null || getComputedStyle(parent).cursor !== "pointer";
  };

  const snapshot = (): string => {
    refs = new Map();
    let counter = 0;
    let nodes = 0;
    let size = 0;
    let truncated = false;
    const lines: string[] = [];
    const push = (depth: number, text: string) => {
      if (truncated) return;
      const line = `${"  ".repeat(depth)}- ${text}`;
      size += line.length + 1;
      if (size > MAX_CHARS) {
        truncated = true;
        return;
      }
      lines.push(line);
    };
    const ref = (el: Element) => {
      counter += 1;
      const id = `e${counter}`;
      refs.set(id, el);
      return ` [ref=${id}]`;
    };
    const visitChildren = (parent: Node, depth: number) => {
      const children = (parent as Element).shadowRoot?.childNodes ?? parent.childNodes;
      for (const child of children) {
        if (truncated) return;
        if (child.nodeType === Node.TEXT_NODE) {
          const text = squash(child.textContent);
          if (text !== "") push(depth, `text: ${quote(clip(text, 300))}`);
        } else if (child instanceof Element) visit(child, depth);
      }
      // 有 shadow root 的元素,light DOM 里的(被 slot 进去的)也要看
      if ((parent as Element).shadowRoot)
        for (const child of parent.childNodes) if (child instanceof Element) visit(child, depth);
    };
    const visit = (el: Element, depth: number) => {
      nodes += 1;
      if (nodes > MAX_NODES) {
        truncated = true;
        return;
      }
      const tag = el.tagName.toLowerCase();
      if (["script", "style", "noscript", "template", "head", "meta", "link"].includes(tag)) return;
      if (hidden(el)) return;
      let role = roleOf(el);
      if (role === "presentation" || role === "none") role = null;
      if (role === null && el instanceof SVGElement) return;
      if (role === null) {
        if (clickable(el)) {
          const name = clip(squash((el as HTMLElement).innerText), 120);
          push(depth, `generic${name === "" ? "" : ` ${quote(name)}`} [cursor=pointer]${ref(el)}`);
          return;
        }
        visitChildren(el, depth);
        return;
      }
      const name = nameOf(el, role);
      const value = LEAF.has(role) ? valueOf(el) : null;
      push(
        depth,
        `${role}${name === "" ? "" : ` ${quote(name)}`}${attrsOf(el, role)}${ref(el)}${
          value === null || value === "" ? "" : `: ${quote(clip(value, 200))}`
        }`,
      );
      if (!LEAF.has(role)) visitChildren(el, depth + 1);
    };
    if (document.body !== null) visitChildren(document.body, 0);
    if (truncated)
      lines.push("- … (truncated: the page is too large; scroll or use browser_evaluate)");
    return lines.join("\n");
  };

  const resolve = (ref: string): Element => {
    const el = refs.get(ref);
    if (el === undefined || !el.isConnected)
      throw new Error(`Unknown or stale ref "${ref}". Take a new browser_snapshot.`);
    return el;
  };

  const agent: PageAgent & { version: number } = {
    version,
    snapshot,
    point(ref) {
      const el = resolve(ref);
      el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      const box = el.getBoundingClientRect();
      if (box.width === 0 && box.height === 0) throw new Error(`Element ${ref} is not visible.`);
      const x = Math.min(Math.max(box.left + box.width / 2, 0), window.innerWidth - 1);
      const y = Math.min(Math.max(box.top + box.height / 2, 0), window.innerHeight - 1);
      return { x: Math.round(x), y: Math.round(y) };
    },
    rect(ref) {
      const el = resolve(ref);
      el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      const box = el.getBoundingClientRect();
      const x = Math.max(0, Math.floor(box.left));
      const y = Math.max(0, Math.floor(box.top));
      return {
        x,
        y,
        width: Math.max(1, Math.min(Math.ceil(box.right), window.innerWidth) - x),
        height: Math.max(1, Math.min(Math.ceil(box.bottom), window.innerHeight) - y),
      };
    },
    focus(ref, clear) {
      const el = resolve(ref) as HTMLElement;
      el.scrollIntoView({ block: "center", behavior: "instant" });
      el.focus();
      if (!clear) {
        // 光标放到最后,接着输入是追加
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
          try {
            el.setSelectionRange(el.value.length, el.value.length);
          } catch {
            // email/number 之类不支持选区
          }
        }
        return;
      }
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) el.select();
      else if (el.isContentEditable) {
        const range = document.createRange();
        range.selectNodeContents(el);
        const selection = getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
    },
    scroll(ref, dx, dy) {
      const target = ref === null ? null : resolve(ref);
      if (target === null) window.scrollBy({ left: dx, top: dy, behavior: "instant" });
      else target.scrollBy({ left: dx, top: dy, behavior: "instant" });
      return { x: Math.round(window.scrollX), y: Math.round(window.scrollY) };
    },
    hasText(text) {
      return (document.body?.innerText ?? "").includes(text);
    },
    click(ref, clicks, button) {
      const el = resolve(ref) as HTMLElement;
      el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      const box = el.getBoundingClientRect();
      const init = {
        bubbles: true,
        cancelable: true,
        composed: true,
        clientX: box.left + box.width / 2,
        clientY: box.top + box.height / 2,
        button: button === "middle" ? 1 : button === "right" ? 2 : 0,
        view: window,
      };
      el.dispatchEvent(
        new PointerEvent("pointerdown", { ...init, pointerType: "mouse", isPrimary: true }),
      );
      el.dispatchEvent(new MouseEvent("mousedown", init));
      if (typeof el.focus === "function") el.focus();
      el.dispatchEvent(
        new PointerEvent("pointerup", { ...init, pointerType: "mouse", isPrimary: true }),
      );
      el.dispatchEvent(new MouseEvent("mouseup", init));
      if (button === "right") {
        el.dispatchEvent(new MouseEvent("contextmenu", init));
        return;
      }
      // click() 会走默认行为(跟链接、勾选、提交),合成的 click 事件不会
      for (let i = 1; i <= clicks; i += 1) el.click();
      if (clicks > 1) el.dispatchEvent(new MouseEvent("dblclick", { ...init, detail: 2 }));
    },
    press(key, modifiers) {
      const target = (document.activeElement ?? document.body) as HTMLElement;
      const init = {
        key,
        bubbles: true,
        cancelable: true,
        composed: true,
        ctrlKey: modifiers.includes("control"),
        shiftKey: modifiers.includes("shift"),
        altKey: modifiers.includes("alt"),
        metaKey: modifiers.includes("meta"),
      };
      const proceed = target.dispatchEvent(new KeyboardEvent("keydown", init));
      if (proceed && !init.ctrlKey && !init.metaKey) {
        if (key === "Enter" && target instanceof HTMLInputElement && target.form !== null)
          target.form.requestSubmit();
        else if (key.length === 1) document.execCommand("insertText", false, key);
        else if (key === "Backspace") document.execCommand("delete");
      }
      target.dispatchEvent(new KeyboardEvent("keyup", init));
    },
  };
  host.__zulvAgent = agent;
}
/* eslint-enable */

/** 装好页面脚本后调用 `__zulvAgent.<method>(...args)` 的语句(参数用 JSON 写进去)。 */
export function pageAgentCall(method: keyof PageAgent, ...args: ReadonlyArray<unknown>): string {
  const call = `window.__zulvAgent.${method}(${args.map((arg) => JSON.stringify(arg)).join(", ")})`;
  return `(${installPageAgent.toString()})(${VERSION});\n${call}`;
}

/** `browser_evaluate` 的表达式包成一段脚本:是函数就调用,promise 等它,结果转成能 JSON 化的值。 */
export function evaluateScript(expression: string): string {
  return `(async () => {
  const __value = (${expression}\n);
  const __result = typeof __value === "function" ? await __value() : await __value;
  return __result === undefined ? null : JSON.parse(JSON.stringify(__result));
})()`;
}

/** 按键写法(`Control+Shift+a`、`ArrowDown`、`Enter`)→ Electron `sendInputEvent` 的 keyCode 和修饰键。 */
export function parseKeyCombo(combo: string): {
  keyCode: string;
  modifiers: string[];
  char: string | null;
} {
  // `Control++`、`+`:键本身就是 +
  const plusKey = combo === "+" || combo.endsWith("++");
  const parts = (plusKey ? combo.slice(0, -1) : combo).split("+").map((part) => part.trim());
  const rawKey = plusKey ? "+" : (parts.pop() ?? "");
  const MODIFIERS: Record<string, string> = {
    control: "control",
    ctrl: "control",
    shift: "shift",
    alt: "alt",
    option: "alt",
    meta: "meta",
    cmd: "meta",
    command: "meta",
  };
  const modifiers = parts
    .filter((part) => part !== "")
    .map((part) => MODIFIERS[part.toLowerCase()])
    .filter((part): part is string => part !== undefined);
  const KEYS: Record<string, string> = {
    arrowup: "Up",
    arrowdown: "Down",
    arrowleft: "Left",
    arrowright: "Right",
    enter: "Return",
    return: "Return",
    escape: "Escape",
    esc: "Escape",
    tab: "Tab",
    backspace: "Backspace",
    delete: "Delete",
    space: "Space",
    " ": "Space",
    pageup: "PageUp",
    pagedown: "PageDown",
    home: "Home",
    end: "End",
  };
  const named = KEYS[rawKey.toLowerCase()];
  const keyCode = named ?? rawKey;
  // 会输入字符的键:没有 ctrl/meta 时另发一个 char 事件(keyDown 本身不输入文字)
  const printable = rawKey.length === 1 || named === "Space" || named === "Return";
  const char =
    printable && !modifiers.includes("control") && !modifiers.includes("meta")
      ? named === "Space"
        ? " "
        : named === "Return"
          ? "\r"
          : rawKey
      : null;
  return { keyCode, modifiers, char };
}
