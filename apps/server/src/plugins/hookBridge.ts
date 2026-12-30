import type { IncomingMessage, ServerResponse } from "node:http";
import {
  claudeFormat,
  codexFormat,
  deepseekFormat,
  droidFormat,
  kiloFormat,
  ompFormat,
  opencodeFormat,
  piFormat,
  type BridgeFormat,
} from "@zulv/plugins";
import type { BridgeFormatId } from "./deliver.ts";
import type { HookEvents, HookTarget } from "./hookEvents.ts";
import type { HookSession } from "./index.ts";

// 回环接口 POST /plugin-hooks:agent 里的桥接把原生的 hook 输入交过来,zulv 跑处理器、回原生输出。
// 只认本会话签发的令牌(会话关闭即作废);浏览器发来的(带 Origin)一律拒绝,免得网页借 DNS rebinding 调它。

const FORMATS: Record<BridgeFormatId, BridgeFormat> = {
  claude: claudeFormat,
  codex: codexFormat,
  pi: piFormat,
  omp: ompFormat,
  opencode: opencodeFormat,
  kilo: kiloFormat,
  deepseek: deepseekFormat,
  droid: droidFormat,
};

/** 工具结果可能很大(读了个大文件);超过就当作没法处理、不表态。 */
const MAX_BODY_BYTES = 16 * 1024 * 1024;

export interface HookBridgeDeps {
  readonly resolve: (token: string) => HookSession | null;
  readonly hooks: Pick<HookEvents, "toolHook">;
  /** 令牌所属线程的工作目录(原生输入里没有 cwd 时用)。 */
  readonly cwdOf: (threadId: string) => string | null;
}

async function readBody(request: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function serveHookBridge(
  request: IncomingMessage,
  response: ServerResponse,
  deps: HookBridgeDeps,
): Promise<void> {
  const send = (status: number, body = "") => {
    response.writeHead(status, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    });
    response.end(body);
  };
  if (request.method !== "POST") return send(405);
  if (request.headers.origin !== undefined) return send(403);
  const header = request.headers.authorization ?? "";
  const session = header.startsWith("Bearer ") ? deps.resolve(header.slice(7)) : null;
  if (session === null) return send(401);
  const body = await readBody(request);
  if (body === null) return send(413);
  let native: unknown;
  try {
    const parsed = JSON.parse(body) as { input?: unknown };
    native = typeof parsed.input === "string" ? JSON.parse(parsed.input) : null;
  } catch {
    return send(400);
  }
  const format = FORMATS[session.format];
  const call = format.parse(native);
  // 不是要处理的事件(或认不出的输入):不表态
  if (call === null) return send(200);
  const target: HookTarget = {
    projectId: session.projectId,
    threadId: session.threadId,
    agentId: session.agentId,
    sessionId: call.sessionId === "" ? session.threadId : call.sessionId,
    cwd: call.cwd === "" ? (deps.cwdOf(session.threadId) ?? "") : call.cwd,
  };
  const verdict = await deps.hooks.toolHook(target, {
    ...call,
    cwd: target.cwd,
    sessionId: target.sessionId,
  });
  send(200, format.render(call, verdict));
}
