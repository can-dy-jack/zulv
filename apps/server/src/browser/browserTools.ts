import type {
  BrowserAgentMode,
  BrowserHostCapability,
  BrowserOp,
  ThreadPort,
} from "@zulv/contracts";
import { agentUrlAllowed } from "@zulv/shared/browser";
import * as Schema from "effect/Schema";
import {
  decodeArgs,
  ToolContent,
  ToolError,
  type McpPrincipal,
  type Tool,
} from "../api/mcpTool.ts";
import { BrowserHostError, type BrowserHosts } from "./hosts.ts";

/**
 * agent 控制内置浏览器的 MCP 工具(`browser_*`):只给 agent 令牌(带 threadId),服务端设置 `browserAgent`
 * 不是 off 时才出现。每个工具只操作这个线程里 agent 自己的那个标签页(`browser_open` 没有就新开);
 * 真正的执行在浏览器宿主(桌面版页面)里,见 hosts.ts。`browser_list_ports` 在服务端自己查。
 * 写法尽量和 Playwright MCP 一致(snapshot 里的 `ref`)。
 */

export interface BrowserToolDeps {
  readonly hosts: BrowserHosts;
  readonly ports: { list(threadId: string): Promise<ThreadPort[]> };
  readonly policy: () => BrowserAgentMode;
}

const REF = {
  type: "string",
  description: "Element ref from the latest browser_snapshot, e.g. e12.",
};

const OpenArgs = Schema.Struct({ url: Schema.String });
const NavigateArgs = Schema.Struct({ action: Schema.Literals(["back", "forward", "reload"]) });
const ScreenshotArgs = Schema.Struct({ ref: Schema.optionalKey(Schema.String) });
const ClickArgs = Schema.Struct({
  ref: Schema.String,
  doubleClick: Schema.optionalKey(Schema.Boolean),
  button: Schema.optionalKey(Schema.Literals(["left", "right", "middle"])),
});
const TypeArgs = Schema.Struct({
  ref: Schema.String,
  text: Schema.String,
  submit: Schema.optionalKey(Schema.Boolean),
  clear: Schema.optionalKey(Schema.Boolean),
});
const PressArgs = Schema.Struct({ key: Schema.String });
const ScrollArgs = Schema.Struct({
  ref: Schema.optionalKey(Schema.String),
  direction: Schema.Literals(["up", "down", "left", "right"]),
  amount: Schema.optionalKey(Schema.Number),
});
const WaitArgs = Schema.Struct({
  text: Schema.optionalKey(Schema.String),
  textGone: Schema.optionalKey(Schema.String),
  ms: Schema.optionalKey(Schema.Number),
});
const ConsoleArgs = Schema.Struct({ clear: Schema.optionalKey(Schema.Boolean) });
const EvaluateArgs = Schema.Struct({ expression: Schema.String });
const ResizeArgs = Schema.Struct({
  width: Schema.optionalKey(Schema.Number),
  height: Schema.optionalKey(Schema.Number),
  reset: Schema.optionalKey(Schema.Boolean),
});

/** `localhost:5173` 这种没写协议的补上 http://。 */
export function agentAddress(raw: string): string {
  const text = raw.trim();
  return /^[a-z][a-z\d+.-]*:\/\//i.test(text) || text === "about:blank" ? text : `http://${text}`;
}

export function browserTools(deps: BrowserToolDeps): Tool[] {
  const visible = (principal: McpPrincipal) =>
    principal.threadId !== undefined && deps.policy() !== "off";

  /** 交给宿主执行;宿主的错误原样给 agent 看。 */
  async function run(
    principal: McpPrincipal,
    op: BrowserOp,
    args: Record<string, unknown>,
    needs: ReadonlyArray<BrowserHostCapability> = [],
  ): Promise<unknown> {
    const policy = deps.policy();
    if (principal.threadId === undefined || policy === "off")
      throw new ToolError("The built-in browser is turned off for agents in zulv's settings.");
    try {
      return await deps.hosts.call({ threadId: principal.threadId, op, args, policy, needs });
    } catch (error) {
      if (error instanceof BrowserHostError) throw new ToolError(error.message);
      throw error;
    }
  }

  const tool = (
    name: string,
    description: string,
    properties: Record<string, unknown>,
    required: string[],
    handler: (args: unknown, principal: McpPrincipal) => unknown,
    readOnly = false,
  ): Tool => ({
    name,
    description,
    scope: "read",
    readOnly,
    visible,
    inputSchema: { type: "object", properties, required, additionalProperties: false },
    run: handler,
  });

  return [
    tool(
      "browser_open",
      "Open a URL in the built-in browser of the user's zulv app (a tab in this thread's right panel that belongs to you; it is created on first use and reused after). Waits for the page to load and returns its URL and title. By default only local and private-network addresses (localhost, 127.0.0.1, 192.168.x.x, …) are allowed. Use browser_list_ports to find dev servers started in this thread.",
      { url: { type: "string", description: "e.g. http://localhost:5173/" } },
      ["url"],
      (args, principal) => {
        const url = agentAddress(decodeArgs(OpenArgs, args).url);
        const policy = deps.policy();
        if (policy !== "off" && !agentUrlAllowed(url, policy))
          throw new ToolError(
            policy === "local"
              ? `Not allowed: ${url}. Agents may only open local and private-network http(s) addresses (localhost, 127.0.0.1, 10.x, 172.16–31.x, 192.168.x). The user can change this in zulv's settings.`
              : `Not allowed: ${url}. Only http(s) addresses can be opened.`,
          );
        return run(principal, "open", { url });
      },
    ),
    tool(
      "browser_navigate",
      "Go back, go forward or reload your browser tab, then wait for the page to load.",
      { action: { type: "string", enum: ["back", "forward", "reload"] } },
      ["action"],
      (args, principal) => run(principal, "navigate", { ...decodeArgs(NavigateArgs, args) }),
    ),
    tool(
      "browser_snapshot",
      "Read the current page of your browser tab as an accessibility tree (roles, names, values). Elements you can act on carry a ref like [ref=e12]; pass it to browser_click / browser_type / browser_scroll / browser_screenshot. Refs are only valid until the next snapshot.",
      {},
      [],
      async (_args, principal) => {
        const page = (await run(principal, "snapshot", {})) as Record<string, unknown>;
        const text = (key: string) => (typeof page[key] === "string" ? page[key] : "");
        return new ToolContent([
          {
            type: "text",
            text: `URL: ${text("url")}\nTitle: ${text("title")}\n\n${text("snapshot")}`,
          },
        ]);
      },
      true,
    ),
    tool(
      "browser_screenshot",
      "Take a screenshot of the visible part of your browser tab, or of one element (ref from browser_snapshot). Returns an image.",
      { ref: REF },
      [],
      async (args, principal) => {
        const shot = (await run(principal, "screenshot", { ...decodeArgs(ScreenshotArgs, args) }, [
          "screenshot",
        ])) as { data?: unknown; mimeType?: unknown };
        if (typeof shot.data !== "string" || typeof shot.mimeType !== "string")
          throw new ToolError("The browser returned no image.");
        return new ToolContent([{ type: "image", data: shot.data, mimeType: shot.mimeType }]);
      },
      true,
    ),
    tool(
      "browser_click",
      "Click an element (ref from browser_snapshot) with real mouse events, then wait briefly for any navigation.",
      {
        ref: REF,
        doubleClick: { type: "boolean" },
        button: { type: "string", enum: ["left", "right", "middle"] },
      },
      ["ref"],
      (args, principal) => run(principal, "click", { ...decodeArgs(ClickArgs, args) }),
    ),
    tool(
      "browser_type",
      "Focus an editable element (ref from browser_snapshot) and type text into it. clear=true replaces the current value; submit=true presses Enter afterwards.",
      {
        ref: REF,
        text: { type: "string" },
        clear: { type: "boolean" },
        submit: { type: "boolean" },
      },
      ["ref", "text"],
      (args, principal) => run(principal, "type", { ...decodeArgs(TypeArgs, args) }),
    ),
    tool(
      "browser_press",
      "Press a key in your browser tab, optionally with modifiers: Enter, Tab, Escape, Backspace, ArrowDown, PageDown, a, Shift+Tab, Control+a, Meta+Enter …",
      { key: { type: "string" } },
      ["key"],
      (args, principal) => run(principal, "press", { ...decodeArgs(PressArgs, args) }),
    ),
    tool(
      "browser_scroll",
      "Scroll the page, or a scrollable element (ref from browser_snapshot). amount is in pixels (default: most of a screen).",
      {
        ref: REF,
        direction: { type: "string", enum: ["up", "down", "left", "right"] },
        amount: { type: "number" },
      },
      ["direction"],
      (args, principal) => run(principal, "scroll", { ...decodeArgs(ScrollArgs, args) }),
    ),
    tool(
      "browser_wait",
      "Wait until some text appears on the page, until some text is gone, or for a number of milliseconds (at most 20000).",
      { text: { type: "string" }, textGone: { type: "string" }, ms: { type: "number" } },
      [],
      (args, principal) => run(principal, "wait", { ...decodeArgs(WaitArgs, args) }),
      true,
    ),
    tool(
      "browser_console",
      "Read the console messages and errors your browser tab has logged (most recent last). clear=true empties the list afterwards.",
      { clear: { type: "boolean" } },
      [],
      (args, principal) => run(principal, "console", { ...decodeArgs(ConsoleArgs, args) }),
      true,
    ),
    tool(
      "browser_evaluate",
      "Run JavaScript in the page of your browser tab and return the result as JSON. Pass an expression (`document.title`) or a function (`() => [...document.querySelectorAll('a')].length`); promises are awaited.",
      { expression: { type: "string" } },
      ["expression"],
      (args, principal) => run(principal, "evaluate", { ...decodeArgs(EvaluateArgs, args) }),
    ),
    tool(
      "browser_resize",
      "Set the viewport size of your browser tab (CSS pixels, 100–4000) to test responsive layouts, e.g. 390×844 for a phone or 768×1024 for a tablet. The page sees this as window.innerWidth/innerHeight and media queries match it; take a browser_screenshot afterwards to look at the result. reset=true goes back to following the size of the user's panel. Returns the size the page now sees.",
      {
        width: { type: "number", description: "Viewport width in CSS pixels." },
        height: { type: "number", description: "Viewport height in CSS pixels." },
        reset: {
          type: "boolean",
          description: "Stop emulating a size (width and height are ignored).",
        },
      },
      [],
      (args, principal) => {
        const resize = decodeArgs(ResizeArgs, args);
        if (resize.reset !== true && (resize.width === undefined || resize.height === undefined))
          throw new ToolError("Pass both width and height, or reset=true.");
        return run(principal, "resize", { ...resize });
      },
    ),
    tool(
      "browser_list_ports",
      "List the local services (dev servers) that this thread's terminals and your own processes are listening on, with a URL to open in the browser.",
      {},
      [],
      async (_args, principal) => {
        if (principal.threadId === undefined) throw new ToolError("No thread.");
        const ports = await deps.ports.list(principal.threadId);
        return ports.map(({ port, url, process, pid }) => ({ port, url, process, pid }));
      },
      true,
    ),
  ];
}
