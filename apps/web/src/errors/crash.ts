/** 页面报错兜底的纯逻辑:认出错误种类、整理"复制错误详情"的文字、记下最近几条没被接住的错误。 */

export interface ErrorSummary {
  readonly name: string;
  readonly message: string;
  readonly stack: string;
}

export function describeError(error: unknown): ErrorSummary {
  if (error instanceof Error)
    return { name: error.name, message: error.message, stack: error.stack ?? "" };
  if (typeof error === "string") return { name: "Error", message: error, stack: "" };
  try {
    return { name: "Error", message: JSON.stringify(error) ?? String(error), stack: "" };
  } catch {
    return { name: "Error", message: String(error), stack: "" };
  }
}

const CHUNK_PATTERNS = [
  /Failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /Importing a module script failed/i,
  /Loading (CSS )?chunk [\w-]+ failed/i,
  /ChunkLoadError/i,
];

/** 懒加载的代码块取不到(多半是服务更新后,旧页面还开着):重新加载就能好。 */
export function isChunkLoadError(error: unknown): boolean {
  const { name, message } = describeError(error);
  return CHUNK_PATTERNS.some((pattern) => pattern.test(message) || pattern.test(name));
}

const MAX_RECENT = 8;
const recent: string[] = [];

/** 记下一条没被任何边界接住的错误(全局 `error` / `unhandledrejection`),只留最近几条给"复制详情"用。 */
export function recordGlobalError(error: unknown): void {
  const { name, message } = describeError(error);
  recent.push(`${new Date().toISOString()} ${name}: ${message}`);
  if (recent.length > MAX_RECENT) recent.shift();
}

export const recentErrors = (): ReadonlyArray<string> => [...recent];

/** 监听全局错误;只记录,不弹界面(很多是无害的,比如被取消的请求)。返回取消监听的函数。 */
export function installGlobalErrorTrap(target: Window = window): () => void {
  const onError = (event: ErrorEvent) => recordGlobalError(event.error ?? event.message);
  const onRejection = (event: PromiseRejectionEvent) => recordGlobalError(event.reason);
  target.addEventListener("error", onError);
  target.addEventListener("unhandledrejection", onRejection);
  return () => {
    target.removeEventListener("error", onError);
    target.removeEventListener("unhandledrejection", onRejection);
  };
}

/** "复制错误详情"的文字:错误、堆栈、组件栈、当前地址和浏览器、最近没被接住的错误。不含任何对话内容。 */
export function formatCrashReport(input: {
  readonly error: unknown;
  readonly componentStack?: string | null | undefined;
  readonly url: string;
  readonly userAgent: string;
  readonly now?: Date;
  readonly recent?: ReadonlyArray<string>;
}): string {
  const { name, message, stack } = describeError(input.error);
  const parts = [
    `${name}: ${message}`,
    `Time: ${(input.now ?? new Date()).toISOString()}`,
    `URL: ${input.url.replace(/#.*$/, "")}`,
    `User agent: ${input.userAgent}`,
  ];
  if (stack !== "") parts.push("", "Stack:", stack);
  if (input.componentStack != null && input.componentStack.trim() !== "")
    parts.push("", "Component stack:", input.componentStack.trim());
  const others = input.recent ?? recentErrors();
  if (others.length > 0) parts.push("", "Recent errors:", ...others);
  return parts.join("\n");
}
