import type { BrowserHostItem } from "@zulv/contracts";
import { agentUrlAllowed } from "@zulv/shared/browser";
import { loadRightPanel } from "../panels/rightPanelState.ts";
import { connection } from "../state/runtime.ts";
import { browserStore, type AgentTab } from "./browserStore.ts";
import { webviewSupported } from "./driver.ts";
import { clampViewport } from "./viewport.ts";
import { evaluateScript, pageAgentCall, parseKeyCombo, type PageAgent } from "./pageAgent.ts";

/**
 * 页面当内置浏览器的宿主(桌面版 webview;网页版 iframe,能力少一些:不能截图,点击和按键在页面里合成):订阅 `subscribeBrowserHost`,执行服务端转来的 agent 命令(MCP 的 `browser_*` 工具),
 * 用 `respondBrowserCommand` 回结果。每条命令只操作线程里 agent 自己的那个标签页(`open` 没有就新开一个并切过去)。
 * 报错是英文,原样给 agent 看。
 */

/** 回给服务端的一帧最大 1MB:截图压成 JPEG、限制宽度,太大就再降质量。 */
const MAX_SCREENSHOT_WIDTH = 1280;
const MAX_IMAGE_BASE64 = 700_000;
const MAX_EVALUATE_CHARS = 20_000;
const MAX_WAIT_MS = 20_000;

class AgentCommandError extends Error {}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const num = (value: unknown, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;
const str = (value: unknown) => (typeof value === "string" ? value : "");

async function page<M extends keyof PageAgent>(
  tab: AgentTab,
  method: M,
  ...args: Parameters<PageAgent[M]>
): Promise<ReturnType<PageAgent[M]>> {
  await tab.ready();
  try {
    return (await tab.driver.evaluate(pageAgentCall(method, ...args))) as ReturnType<PageAgent[M]>;
  } catch (error) {
    // executeJavaScript 的错误信息前面带着 "Error invoking remote method..." 之类,只留页面里抛的那句
    const message = error instanceof Error ? error.message : String(error);
    throw new AgentCommandError(message.replace(/^.*?Error: /s, ""));
  }
}

const summary = (tab: AgentTab) => {
  const view = tab.view();
  return {
    url: view.url,
    title: view.title,
    ...(view.error === null ? {} : { loadError: view.error.description }),
  };
};

/** data URL(PNG)→ 缩到不超过 MAX_SCREENSHOT_WIDTH 宽的 JPEG(base64,不带前缀)。 */
async function compress(dataUrl: string): Promise<{ mimeType: string; data: string }> {
  const image = new Image();
  image.src = dataUrl;
  await image.decode();
  if (image.naturalWidth === 0) throw new AgentCommandError("The screenshot is empty.");
  const scale = Math.min(1, MAX_SCREENSHOT_WIDTH / image.naturalWidth);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
  for (const quality of [0.8, 0.6, 0.4]) {
    const data = canvas.toDataURL("image/jpeg", quality).slice("data:image/jpeg;base64,".length);
    if (data.length <= MAX_IMAGE_BASE64) return { mimeType: "image/jpeg", data };
  }
  throw new AgentCommandError("The screenshot is too large; take one of a single element instead.");
}

async function click(tab: AgentTab, args: Record<string, unknown>) {
  const button =
    args["button"] === "right" || args["button"] === "middle" ? args["button"] : "left";
  const clicks = args["doubleClick"] === true ? 2 : 1;
  // 网页版(iframe)发不了可信事件:在页面里合成
  if (tab.driver.kind === "iframe") {
    await page(tab, "click", str(args["ref"]), clicks, button);
    return;
  }
  const { x, y } = await page(tab, "point", str(args["ref"]));
  tab.driver.sendInput({ type: "mouseMove", x, y });
  for (let clickCount = 1; clickCount <= clicks; clickCount += 1) {
    tab.driver.sendInput({ type: "mouseDown", x, y, button, clickCount });
    tab.driver.sendInput({ type: "mouseUp", x, y, button, clickCount });
  }
}

async function press(tab: AgentTab, combo: string) {
  const { keyCode, modifiers, char } = parseKeyCombo(combo);
  if (keyCode === "") throw new AgentCommandError(`Unknown key "${combo}".`);
  if (tab.driver.kind === "iframe") {
    // 页面里的 KeyboardEvent 用浏览器自己的键名
    const DOM_KEYS: Record<string, string> = {
      Return: "Enter",
      Up: "ArrowUp",
      Down: "ArrowDown",
      Left: "ArrowLeft",
      Right: "ArrowRight",
      Space: " ",
    };
    await page(tab, "press", DOM_KEYS[keyCode] ?? keyCode, modifiers);
    return;
  }
  tab.driver.sendInput({ type: "keyDown", keyCode, modifiers });
  if (char !== null) tab.driver.sendInput({ type: "char", keyCode: char, modifiers });
  tab.driver.sendInput({ type: "keyUp", keyCode, modifiers });
}

async function wait(tab: AgentTab, args: Record<string, unknown>) {
  const text = str(args["text"]);
  const gone = str(args["textGone"]);
  if (text === "" && gone === "") {
    await sleep(Math.min(Math.max(num(args["ms"], 1000), 0), MAX_WAIT_MS));
    return summary(tab);
  }
  const deadline = Date.now() + Math.min(num(args["ms"], 10_000), MAX_WAIT_MS);
  for (;;) {
    const ok =
      (text === "" || (await page(tab, "hasText", text))) &&
      (gone === "" || !(await page(tab, "hasText", gone)));
    if (ok) return summary(tab);
    if (Date.now() >= deadline)
      throw new AgentCommandError(
        text === "" ? `"${gone}" is still on the page.` : `"${text}" did not appear on the page.`,
      );
    await sleep(250);
  }
}

/** 执行一条命令,返回给 agent 的结果。 */
async function execute(item: BrowserHostItem): Promise<unknown> {
  const { threadId, op, args, policy } = item;
  let tab = browserStore.agentTab(threadId);
  if (op === "open") {
    const url = str(args["url"]);
    if (!agentUrlAllowed(url, policy)) throw new AgentCommandError(`Not allowed: ${url}.`);
    if (tab === null) {
      // 刷新过页面:标签页还在(存在本机),只是实例没了,接着用它,别再开一个
      const previous = loadRightPanel(threadId).surfaces.find(
        (surface) => surface.kind === "browser" && surface.owner === "agent",
      );
      browserStore.open(threadId, url, "agent", previous?.id);
      tab = browserStore.agentTab(threadId)!;
    } else {
      if (tab.view().agentPaused) throw paused();
      await tab.ready();
      tab.driver.navigate(url);
    }
    const opened = tab;
    return opened.busy(async () => {
      await opened.ready();
      await opened.settle();
      return summary(opened);
    });
  }
  if (tab === null)
    throw new AgentCommandError(
      "You have no browser tab in this thread yet. Call browser_open first.",
    );
  const current = tab;
  if (current.view().agentPaused) throw paused();
  // 页面被点击、跳转带到了不允许的地址:先停下(用户自己导航不受限,但 agent 不能接着操作那个页面)
  const where = current.view().url;
  if (op !== "navigate" && !agentUrlAllowed(where, policy))
    throw new AgentCommandError(
      `Your browser tab is now at ${where}, which agents may not use. Open a local address with browser_open.`,
    );
  return current.busy(async () => {
    switch (op) {
      case "navigate": {
        const action = args["action"];
        if (action === "back") current.driver.back();
        else if (action === "forward") current.driver.forward();
        else current.driver.reload();
        await current.settle();
        return summary(current);
      }
      case "snapshot":
        return { ...summary(current), snapshot: await page(current, "snapshot") };
      case "screenshot": {
        const ref = str(args["ref"]);
        const rect = ref === "" ? undefined : await page(current, "rect", ref);
        if (rect !== undefined) await sleep(50);
        return compress(await current.driver.screenshot(rect));
      }
      case "click":
        await click(current, args);
        await current.settle();
        return summary(current);
      case "type":
        // 先让标签页(iframe)拿到焦点,再聚焦里面的输入框:反过来的话,iframe 拿焦点时会把里面的焦点重置掉
        current.driver.focus();
        await page(current, "focus", str(args["ref"]), args["clear"] === true);
        await current.driver.insertText(str(args["text"]));
        if (args["submit"] === true) await press(current, "Enter");
        await current.settle();
        return summary(current);
      case "press":
        await press(current, str(args["key"]));
        await current.settle();
        return summary(current);
      case "scroll": {
        const amount = num(args["amount"], 600);
        const direction = args["direction"];
        const dx = direction === "left" ? -amount : direction === "right" ? amount : 0;
        const dy = direction === "up" ? -amount : direction === "down" ? amount : 0;
        const ref = str(args["ref"]);
        return { scroll: await page(current, "scroll", ref === "" ? null : ref, dx, dy) };
      }
      case "wait":
        return wait(current, args);
      case "console": {
        const messages = [...current.console()];
        if (args["clear"] === true) current.clearConsole();
        return { messages: messages.map(({ level, text, source }) => ({ level, text, source })) };
      }
      case "evaluate": {
        await current.ready();
        let value: unknown;
        try {
          value = await current.driver.evaluate(evaluateScript(str(args["expression"])));
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          throw new AgentCommandError(message.replace(/^.*?Error: /s, ""));
        }
        const json = JSON.stringify(value) ?? "null";
        return json.length > MAX_EVALUATE_CHARS
          ? { value: `${json.slice(0, MAX_EVALUATE_CHARS)}…(truncated)` }
          : { value };
      }
      case "resize": {
        const viewport =
          args["reset"] === true
            ? null
            : clampViewport(num(args["width"], NaN), num(args["height"], NaN));
        if (viewport === null && args["reset"] !== true)
          throw new AgentCommandError("Pass both width and height (CSS pixels), or reset=true.");
        browserStore.setViewport(threadId, current.surfaceId, viewport);
        // 等页面按新尺寸重新排版,再问页面它现在看到的尺寸
        await sleep(150);
        await current.ready();
        const seen = await current.driver
          .evaluate("({width:innerWidth,height:innerHeight})")
          .catch(() => null);
        return { ...summary(current), viewport: seen };
      }
      default:
        throw new AgentCommandError(`Unsupported browser operation: ${String(op)}.`);
    }
  });
}

const paused = () =>
  new AgentCommandError(
    "The user has paused your control of this browser tab. Ask them to resume it (the button in the tab's toolbar).",
  );

async function handle(item: BrowserHostItem): Promise<void> {
  let response: { requestId: string; result?: unknown; error?: string };
  try {
    response = { requestId: item.requestId, result: await execute(item) };
  } catch (error) {
    response = {
      requestId: item.requestId,
      error:
        error instanceof AgentCommandError
          ? error.message
          : `The browser failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  await connection.request("respondBrowserCommand", response).catch(() => {});
}

/** 开始当浏览器宿主(断线重连后自动重新订阅);返回停止函数。 */
export function startBrowserHost(): () => void {
  return connection.subscribe({
    method: "subscribeBrowserHost",
    // 网页版(iframe)不能截图、发不了可信事件
    params: () => ({ capabilities: webviewSupported() ? ["screenshot", "input"] : [] }),
    onItem: (raw) => {
      const item = raw as BrowserHostItem;
      if (item.kind === "browserCommand") void handle(item);
    },
  });
}
