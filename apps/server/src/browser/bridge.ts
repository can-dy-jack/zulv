/**
 * 注入到预览页面里的桥接脚本(网页版的内置浏览器:iframe 里是跨源的预览页,父页面碰不到它的 DOM):
 * 把地址、标题、控制台消息报给父页面,执行父页面发来的导航和脚本(agent 的快照、点击,元素选择都靠它)。
 *
 * 只认 `parents` 里的来源(打开这个预览的 zulv 页面的来源),消息只发给它们,也只听它们的;
 * 不在 iframe 里(直接打开了预览地址)就什么也不做。消息都带 `zulvBridge: 1`。
 */
export function bridgeScript(parents: ReadonlyArray<string>): string {
  return `(() => {
  if (window.top === window || window.__zulvBridge) return;
  window.__zulvBridge = true;
  const PARENTS = ${JSON.stringify(parents)};
  const post = (message) => {
    for (const origin of PARENTS) {
      try { window.parent.postMessage({ zulvBridge: 1, ...message }, origin); } catch {}
    }
  };
  const state = () => ({ event: "state", url: location.href, title: document.title, canGoBack: history.length > 1 });
  const notify = () => post(state());
  for (const name of ["pushState", "replaceState"]) {
    const original = history[name];
    history[name] = function (...args) { const result = original.apply(this, args); notify(); return result; };
  }
  addEventListener("popstate", notify);
  addEventListener("hashchange", notify);
  addEventListener("load", notify);
  addEventListener("pagehide", () => post({ event: "unload" }));
  addEventListener("DOMContentLoaded", () => {
    notify();
    new MutationObserver(notify).observe(document.head || document.documentElement, { subtree: true, childList: true, characterData: true });
  });
  const LEVELS = { debug: "verbose", log: "info", info: "info", warn: "warning", error: "error" };
  const text = (value) => {
    if (typeof value === "string") return value;
    if (value instanceof Error) return value.stack || value.message;
    try { return JSON.stringify(value); } catch { return String(value); }
  };
  for (const [method, level] of Object.entries(LEVELS)) {
    const original = console[method];
    console[method] = function (...args) {
      try { post({ event: "console", level, text: args.map(text).join(" ").slice(0, 2000), source: "" }); } catch {}
      return original.apply(this, args);
    };
  }
  addEventListener("error", (event) => post({ event: "console", level: "error", text: /^Uncaught/.test(event.message || "") ? event.message : "Uncaught " + (event.message || "error"), source: event.filename ? event.filename + ":" + event.lineno : "" }));
  addEventListener("unhandledrejection", (event) => post({ event: "console", level: "error", text: "Uncaught (in promise) " + text(event.reason), source: "" }));
  addEventListener("message", async (event) => {
    if (event.source !== window.parent || !PARENTS.includes(event.origin)) return;
    const message = event.data;
    if (!message || message.zulvBridge !== 1 || typeof message.id !== "number") return;
    try {
      let result = null;
      if (message.op === "back") history.back();
      else if (message.op === "forward") history.forward();
      else if (message.op === "reload") location.reload();
      else if (message.op === "navigate") location.href = message.url;
      else if (message.op === "evaluate") result = await (0, eval)(message.code);
      else throw new Error("Unknown bridge operation: " + message.op);
      window.parent.postMessage({ zulvBridge: 1, reply: message.id, result: result === undefined ? null : result }, event.origin);
    } catch (error) {
      window.parent.postMessage({ zulvBridge: 1, reply: message.id, error: String((error && error.message) || error) }, event.origin);
    }
  });
  post({ ...state(), event: "ready" });
})();
`;
}
