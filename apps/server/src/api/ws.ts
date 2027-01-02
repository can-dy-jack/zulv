import {
  ClientFrameFromJson,
  isActiveRunStatus,
  isInlineImage,
  type Scope,
  type ServerChannel,
  type ServerMode,
  ServerFrameFromJson,
  type ClientFrame,
  type RpcResults,
  type ServerFrame,
} from "@zulv/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { extname, resolve, sep } from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import { serveMcp } from "./mcp.ts";
import { serveHookBridge } from "../plugins/hookBridge.ts";
import { createAuth, createThrottle, type Identity, type Throttle } from "./auth.ts";
import { fetchLinkPreview } from "../browser/linkPreview.ts";
import { PreviewError } from "../browser/forward.ts";
import type { Core } from "../core.ts";
import { listDirectory } from "../workspace/directories.ts";
import { RpcError } from "../errors.ts";
import { ref } from "../messages.ts";
import { isAllowedOrigin, isLocalClient } from "./origin.ts";
import { UnavailableEditorError } from "../workspace/editors.ts";
import {
  getRun,
  getThread,
  getToolDetail,
  listActiveRuns,
  listThreadItems,
  listThreadRuns,
  loadProjection,
  loadRunItems,
} from "../orchestration/projection.ts";
import { getPendingBranch, getProviderSession } from "../provider/providerSessions.ts";
import { supportsTerminalResume, terminalResumeCommand } from "../provider/terminalResume.ts";
import { searchThread } from "../threads/search.ts";
import { mentionsPath, readWorkspaceFile } from "../workspace/fileRead.ts";
import { createHtmlPreviews } from "../workspace/htmlPreview.ts";
import { createMediaPreviews } from "../workspace/mediaPreview.ts";
import { workspaceSearchCwd } from "../workspace/fileSearch.ts";
import {
  addProject,
  ensureScratchProject,
  ensureThreadCwd,
  getProject,
  prepareWorktreeEnvironment,
  listProjects,
  updateProject,
} from "../workspace/projects.ts";
import { createProjectIcons, isUsableIconPath } from "../workspace/projectIcon.ts";
import { removeProject } from "../workspace/projectRemoval.ts";
import { getServerSettings, updateServerSettings } from "../persistence/settings.ts";
import {
  clearPromptGroup,
  createPrompt,
  deletePrompt,
  listPrompts,
  PromptNotFoundError,
  PromptValidationError,
  recordPromptUse,
  renamePromptGroup,
  updatePrompt,
} from "../prompts/index.ts";
import { CommandRejected } from "../orchestration/sink.ts";
import { setModelFavorite, updateAgentModels } from "../agents/agentModels.ts";
import { createSubscriptions } from "./subscriptions.ts";
import {
  buildCommitPrompt,
  collectCommitContext,
  sanitizeCommitMessage,
} from "../workspace/commitMessage.ts";
import { gitBlame, gitLog, gitShow } from "../workspace/gitHistory.ts";
import { deleteBranch, sharesWorkingTree, switchBranch } from "../workspace/gitBranches.ts";
import { resolveConflict, runOperation } from "../workspace/gitConflicts.ts";
import { applyHunk } from "../workspace/gitHunk.ts";
import { commitChanges, discardChanges, fileDiff, setStaged } from "../workspace/gitOps.ts";
import { syncRemote } from "../workspace/gitRemote.ts";
import { getSharedGitStatus, invalidateGitStatus } from "../workspace/gitStatus.ts";
import { createPullRequest, getPullRequestState } from "../workspace/github.ts";
import {
  buildPullRequestPrompt,
  collectPullRequestContext,
  parsePullRequestText,
} from "../workspace/pullRequestText.ts";
import { removeWorktree, worktreeBaseRefOf, worktreeInfo } from "../workspace/worktree.ts";
import { getWorktreeSetup } from "../workspace/worktreeSetupState.ts";
import { listBranches, mergeIntoBase, updateFromBase } from "../workspace/worktreeMerge.ts";
import {
  cleanupKeptWorktrees,
  listManagedWorktrees,
  otherWorktreeUsers,
  removeManagedWorktree,
  resolveReusableWorktree,
  worktreeUsage,
} from "../workspace/worktreeCleanup.ts";

const decodeFrame = Schema.decodeUnknownOption(ClientFrameFromJson);
const encodeFrame = Schema.encodeSync(ServerFrameFromJson);

/** 单个连接积压超过它就关闭:客户端会带着游标重连,比在服务端无限堆内存安全。 */
export const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;
const HELLO_TIMEOUT_MS = 5000;
const MAX_FRAME_BYTES = 1024 * 1024;
const MAX_TERMINAL_INPUT = 64 * 1024;

export interface WsServerOptions {
  readonly core: Core;
  /** owner token:全部权限。其他设备通过配对拿到带权限范围的会话。 */
  readonly token: string;
  /** 对外地址(例如 https://zulv.example.com),生成配对链接时用。 */
  readonly publicUrl?: string;
  /** 托管构建好的网页(`apps/web/dist`)。不设置就只提供 /ws。 */
  readonly webDist?: string;
  readonly throttle?: Throttle;
  readonly allowedOrigins: ReadonlySet<string>;
  readonly host?: string;
  readonly port: number;
  /** 开发时访问根路径跳转到 web UI。 */
  readonly devWebUrl?: string;
  /** 默认 prod。 */
  readonly mode?: ServerMode;
  /** 发行渠道,随 hello 告诉客户端。默认跟随 mode。 */
  readonly channel?: ServerChannel;
  readonly helloTimeoutMs?: number;
  readonly maxBufferedBytes?: number;
}

type Method = ClientFrame["method"];

/**
 * 每个方法需要的权限;null 表示不需要(hello 本身就是登录)。新增方法时 TypeScript 会要求在这里写明。
 * `write` 意味着 agent 能在本机执行命令;`terminal` 是直接给 shell;`admin` 管理项目、配对和诊断。
 */
export const REQUIRED_SCOPE: Record<Method, Scope | null> = {
  hello: null,
  unsubscribe: null,
  listProjects: "read",
  listAgents: "read",
  // 会 spawn agent 进程
  checkAgents: "admin",
  getAgentQuotaTargets: "read",
  getAgentQuotas: "read",
  // 用服务端那台机器上的登录态给账号领点数
  claimAgentCheckin: "write",
  // 会联网查 npm 和 ACP Registry;refresh 时还会 spawn agent 进程
  getAgentVersions: "admin",
  // 下载并运行 npm / 预编译包
  installAgent: "admin",
  cancelAgentInstall: "admin",
  removeAgentInstall: "admin",
  upgradeAgent: "admin",
  upgradeAgentPackage: "admin",
  getAgentModels: "admin",
  // 会 spawn agent 进程
  fetchAgentModels: "admin",
  updateAgentModels: "admin",
  // 收藏只影响选择器里的排列,能发消息的连接就能改
  setModelFavorite: "write",
  setAgentEnabled: "admin",
  reorderAgents: "admin",
  getProjectIcon: "read",
  getServerSettings: "admin",
  updateServerSettings: "admin",
  listPrompts: "read",
  createPrompt: "write",
  updatePrompt: "write",
  deletePrompt: "write",
  recordPromptUse: "write",
  renamePromptGroup: "write",
  clearPromptGroup: "write",
  // 装插件等于在服务端那台电脑上装软件:全部要 admin(连列表也是,里面有它会执行的命令)
  listPlugins: "admin",
  previewPlugin: "admin",
  previewPluginUpdate: "admin",
  installPlugin: "admin",
  discardPluginPreview: "admin",
  removePlugin: "admin",
  setPluginEnabled: "admin",
  setPluginProject: "admin",
  setPluginFailClosed: "admin",
  setPluginAutoApprove: "admin",
  listPluginHookRuns: "admin",
  getPluginServerConfig: "admin",
  setPluginServerConfig: "admin",
  saveManualMcpServer: "admin",
  subscribeShell: "read",
  subscribeThread: "read",
  getTurnDiff: "read",
  getDiffFileList: "read",
  getToolDetail: "read",
  getThreadItems: "read",
  searchThread: "read",
  // 没有新近的列表时会开临时会话(spawn agent);只有能发消息的输入框才用得到
  listSlashCommands: "write",
  // 会列出项目里的文件名;只有能发消息的输入框才用得到
  searchWorkspaceFiles: "write",
  // 同样会列出项目里的文件名(查的是 `@` 搜索那份索引),和它同级
  listWorkspaceDirectory: "write",
  // 能读到工作目录里所有文件(含被 .gitignore 的,比如 .env),所以和发消息同级,只读连接不给
  readWorkspaceFile: "write",
  openHtmlPreview: "write",
  getWorktreeDiff: "read",
  previewRewind: "read",
  getWorktreeStatus: "read",
  // 创建进度:阶段和命令输出的末尾(时间线里本来就会出现同样的失败提示)
  getWorktreeSetup: "read",
  // 只返回分支和改动的文件名,不含内容;和 getWorktreeDiff 同级
  getGitStatus: "read",
  getGitFileDiff: "read",
  // 提交历史和 blame:作者、时间、提交说明和改动,和 diff 同级
  getGitLog: "read",
  getGitCommit: "read",
  getGitBlame: "read",
  // 会改仓库(暂存、丢弃、提交)或用线程的 agent 开一次性会话(spawn agent)
  gitSetStaged: "write",
  gitDiscard: "write",
  gitApplyHunk: "write",
  gitResolveConflict: "write",
  gitOperation: "write",
  gitSwitchBranch: "write",
  switchProjectBranch: "write",
  gitDeleteBranch: "write",
  gitCommit: "write",
  generateCommitMessage: "write",
  // 联网、用服务端这台电脑上的 git / gh 凭据,会推送到远端或在 GitHub 上建 PR
  gitSync: "write",
  listBranches: "read",
  // 只读:改动统计和 agent 回复的开头(对话本来就能看到)
  getAttemptSummary: "read",
  getAttemptsDiff: "read",
  // 合并分支、删 worktree
  updateWorktreeFromBase: "write",
  mergeWorktree: "write",
  // 重新跑复制文件和创建后命令(命令是 admin 配的)
  rerunWorktreeSetup: "write",
  getPullRequest: "write",
  createPullRequest: "write",
  generatePullRequestText: "write",
  listWorktrees: "read",
  // 要遍历每个 worktree 目录算大小,较慢但不改任何东西
  getWorktreeUsage: "read",
  // 暴露服务端的目录结构、会删东西:只有 admin
  getStorageReport: "admin",
  cleanupStorage: "admin",
  getOldToolDetails: "admin",
  clearToolDetails: "admin",
  // 备份里是全部对话内容,恢复会换掉整个库
  exportBackup: "admin",
  stageRestore: "admin",
  cancelRestore: "admin",
  getUsageSummary: "read",
  getUsagePatterns: "read",
  getPromptWords: "read",
  getCreditRates: "read",
  setCreditRate: "write",
  getThreadStats: "read",
  inspectThreadContext: "read",
  // 会删目录和分支,影响所有项目:和设置页里的清理开关一样只有 admin
  cleanupWorktrees: "admin",
  removeWorktree: "write",
  dispatchCommand: "write",
  uploadAttachment: "write",
  getAttachment: "read",
  cloneAttachment: "write",
  // 目录由服务端决定,不能借它指定任意路径,所以 write 就够(addProject 需要 admin)
  openScratchProject: "write",
  openTerminal: "terminal",
  continueInTerminal: "terminal",
  terminalInput: "terminal",
  terminalResize: "terminal",
  closeTerminal: "terminal",
  listTerminals: "terminal",
  // 只列出命令和时长;结束进程和发消息同级(agent 自己就能结束它们)
  listAgentProcesses: "read",
  stopAgentProcess: "write",
  // 在服务端电脑上开应用:路径由服务端按线程定,应用只能是探测到的那些;另外要求是本机连接
  listEditors: "write",
  openInEditor: "write",
  subscribeTerminal: "terminal",
  // 只列出端口、进程名和地址;打开(内置浏览器)在客户端
  subscribePorts: "read",
  // 当浏览器宿主:替 agent 打开网页、点击、截图,和发消息同级
  subscribeBrowserHost: "write",
  respondBrowserCommand: "write",
  // 开一个转发端口,能访问服务端本机回环地址上的服务(只限回环,见 browser/forward.ts)
  openPreview: "write",
  // 让服务端向任意公网地址发请求(见 browser/linkPreview.ts)
  getLinkPreview: "write",
  addProject: "admin",
  // 会暴露服务端的目录结构,和 addProject 同级
  listDirectory: "admin",
  updateProject: "admin",
  removeProject: "admin",
  createPairing: "admin",
  listAuthSessions: "admin",
  revokeAuthSession: "admin",
  probeAgent: "admin",
  // 会 spawn Provider 进程;终端方式的登录还会在服务端开 pty
  getAgentAuth: "admin",
  startAgentAuth: "admin",
  respondAgentAuth: "admin",
  cancelAgentAuth: "admin",
  logoutAgent: "admin",
  // 会联网
  searchAcpRegistry: "admin",
  // 下载并运行 npm
  prepareAcpRegistryAgent: "admin",
  getAcpRegistryInstallProgress: "admin",
  addAgent: "admin",
  // 写登录凭据、建实例并起 CLI
  importAgentAccounts: "admin",
  saveAgent: "admin",
  // 环境变量里常有密钥
  getAgentEnv: "admin",
  setAgentEnv: "admin",
  setAgentProfile: "admin",
  setAgentColor: "admin",
  setAgentIcon: "admin",
  removeAgent: "admin",
};

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
};

/** 网页的内容安全策略:只加载同源脚本;连接只去同源的 /ws(含 wss)。xterm 需要内联样式。
 * img-src 放开 https 和本地 http(对话里的图片可能来自本地服务),不放任意明文 http 外站。 */
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: https: http://127.0.0.1:* http://localhost:*; " +
  // 网页版内置浏览器把服务端转发的预览(别的端口)放进 iframe:写不出静态的端口规则,只能按协议放行
  "frame-src http: https:; " +
  "connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

function serveStatic(root: string, request: IncomingMessage, response: ServerResponse): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
  } catch {
    return false;
  }
  let relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  let target = resolve(root, relative);
  // 路径穿越:解析后必须仍在 root 里
  if (target !== resolve(root) && !target.startsWith(resolve(root) + sep)) return false;
  if (!existsSync(target) || !statSync(target).isFile()) {
    // 前端路由(如 /threads/xxx)在服务端没有对应文件:没有扩展名的路径回退到 index.html,刷新才不会 404。
    // 带扩展名的(缺失的静态资源)、/assets、/ws 仍然 404,免得脚本请求拿到 html。
    if (extname(pathname) !== "" || /^\/(assets|ws)(\/|$)/.test(pathname)) return false;
    relative = "index.html";
    target = resolve(root, relative);
    if (!existsSync(target)) return false;
  }
  const type = MIME[extname(target)] ?? "application/octet-stream";
  response.writeHead(200, {
    "Content-Type": type,
    "Content-Length": statSync(target).size,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    // 带哈希的资源可以长期缓存;html 每次都要重新取
    "Cache-Control": relative.startsWith("assets/")
      ? "public, max-age=31536000, immutable"
      : "no-cache",
    ...(type.startsWith("text/html") ? { "Content-Security-Policy": CSP } : {}),
  });
  if (request.method === "HEAD") response.end();
  else createReadStream(target).pipe(response);
  return true;
}

type ErrorBody = Extract<ServerFrame, { error: unknown }>["error"];

function toRpcError(error: unknown): ErrorBody {
  if (error instanceof RpcError)
    return {
      code: error.code,
      message: error.message,
      ...(error.ref === undefined
        ? {}
        : {
            key: error.ref.key,
            ...(error.ref.params === undefined ? {} : { params: error.ref.params }),
          }),
    };
  if (error instanceof CommandRejected) return { code: "rejected", message: error.message };
  console.error("rpc handler failed", error);
  return { code: "internal", message: "Internal error." };
}

export async function startWsServer(options: WsServerOptions) {
  const { core, allowedOrigins } = options;
  const auth = createAuth(core.db, options.token);
  const throttle = options.throttle ?? createThrottle();
  /** 已登录的连接,撤销会话时据此立刻断开。 */
  const connections = new Map<WebSocket, Identity>();
  const maxBuffered = options.maxBufferedBytes ?? MAX_BUFFERED_BYTES;
  const subscriptions = createSubscriptions(core.db, core.bus);
  const projectIcons = createProjectIcons();
  const htmlPreviews = createHtmlPreviews();
  const mediaPreviews = createMediaPreviews();
  const mode: ServerMode = options.mode ?? "prod";

  const http: Server = createServer((request, response) => {
    if ((request.url ?? "").split("?")[0] === "/plugin-hooks") {
      serveHookBridge(request, response, {
        resolve: (token) => core.plugins.resolveHookToken(token),
        hooks: core.hookEvents,
        cwdOf: (threadId) => getThread(core.db, threadId)?.cwd ?? null,
      }).catch((error: unknown) => {
        console.error("plugin hook request failed", error);
        if (!response.headersSent) response.writeHead(500);
        response.end();
      });
      return;
    }
    if ((request.url ?? "").split("?")[0] === "/mcp") {
      serveMcp(request, response, {
        mcp: core.mcp,
        allowedOrigins,
        authenticate: (bearer, address) => {
          const agent = core.mcp.agentPrincipal(bearer);
          if (agent !== null) return agent;
          if (!throttle.allowed(address)) return "throttled";
          const result = auth.authenticate({ token: bearer });
          if (result === null) {
            throttle.fail(address);
            return null;
          }
          throttle.reset(address);
          return { scopes: result.identity.scopes };
        },
      }).catch((error: unknown) => {
        console.error("mcp request failed", error);
        if (!response.headersSent) response.writeHead(500);
        response.end();
      });
      return;
    }
    if (options.devWebUrl !== undefined && request.method === "GET" && request.url === "/") {
      response.writeHead(302, { Location: options.devWebUrl });
      response.end();
      return;
    }
    if (htmlPreviews.serve(request, response)) return;
    if (mediaPreviews.serve(request, response)) return;
    if (options.webDist !== undefined && serveStatic(options.webDist, request, response)) return;
    response.statusCode = 404;
    response.setHeader("Content-Type", "text/plain; charset=utf-8");
    response.end("Not Found\n");
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });

  http.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/ws") {
      socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
      socket.destroy();
      return;
    }
    if (!isAllowedOrigin(request.headers.origin, allowedOrigins)) {
      console.warn(`rejected WebSocket from origin: ${request.headers.origin ?? "(none)"}`);
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => wss.emit("connection", ws, request));
  });

  wss.on("connection", (socket, upgrade) => {
    const address = upgrade.socket.remoteAddress ?? "unknown";
    const localClient = isLocalClient(upgrade.socket.remoteAddress, upgrade.headers.origin);
    let identity: Identity | null = null;
    /** 配对码换会话时,hello 的结果里带上新会话的 token(只此一次)。 */
    let issuedSessionToken: string | undefined;
    const subs = new Map<number, () => void>();
    /** 这个连接注册的浏览器宿主(回复命令时只认它们)。 */
    const browserHostIds = new Set<string>();
    const helloTimer = setTimeout(
      () => socket.close(1008, "hello required"),
      options.helloTimeoutMs ?? HELLO_TIMEOUT_MS,
    );

    const send = (frame: ServerFrame) => {
      if (socket.readyState !== WebSocket.OPEN) return;
      if (socket.bufferedAmount > maxBuffered) {
        socket.close(1013, "backpressure");
        return;
      }
      socket.send(encodeFrame(frame));
    };
    const reply = <M extends keyof RpcResults>(id: number, result: RpcResults[M]) =>
      send({ id, result });
    const fail = (id: number | null, error: unknown) => send({ id, error: toRpcError(error) });

    /** 线程的 Git 工作目录;不是 Git 项目或目录还没建好(worktree 惰性创建)都拒绝,不回退到项目目录。 */
    const gitCwd = (threadId: string) => {
      const thread = getThread(core.db, threadId);
      if (thread === null) throw new RpcError("not_found", "Unknown thread.");
      const project = getProject(core.db, thread.projectId);
      if (project?.isGit !== true || !existsSync(thread.cwd))
        throw new RpcError("rejected", "This thread has no Git working directory.");
      return { cwd: thread.cwd, thread };
    };
    const gitProject = (projectId: string) => {
      const project = getProject(core.db, projectId);
      if (project === null) throw new RpcError("not_found", "Unknown project.");
      if (!project.isGit || !existsSync(project.rootPath))
        throw new RpcError("rejected", "This project is not a Git repository.");
      return project;
    };
    // agent 正在改文件时换分支会把它脚下的文件换掉:同一工作树里任何一个对话在跑都不行
    const requireIdleWorkingTree = async (cwd: string) => {
      const running = listActiveRuns(core.db).flatMap(
        (run) => getThread(core.db, run.threadId)?.cwd ?? [],
      );
      if (await sharesWorkingTree(cwd, running)) throw new RpcError("rejected", ref("git.busy"));
    };

    async function handle(frame: ClientFrame, current: Identity): Promise<void> {
      const needed = REQUIRED_SCOPE[frame.method];
      if (needed !== null && !current.scopes.has(needed))
        throw new RpcError("forbidden", `This connection lacks the "${needed}" scope.`);
      switch (frame.method) {
        case "hello":
          return reply<"hello">(frame.id, {
            mode,
            channel: options.channel ?? mode,
            scopes: [...current.scopes],
            ...(current.sessionId === null ? {} : { sessionId: current.sessionId }),
            ...(issuedSessionToken === undefined ? {} : { sessionToken: issuedSessionToken }),
            ...(options.publicUrl === undefined ? {} : { publicUrl: options.publicUrl }),
            localClient,
          });
        case "createPairing": {
          if (frame.params.scopes.length === 0)
            throw new RpcError("invalid", "Pick at least one scope.");
          return reply<"createPairing">(frame.id, auth.createPairing(frame.params));
        }
        case "listAuthSessions":
          return reply<"listAuthSessions">(frame.id, auth.listSessions(current.sessionId));
        case "revokeAuthSession": {
          if (!auth.revokeSession(frame.params.sessionId))
            throw new RpcError("not_found", "Unknown session.");
          for (const [client, who] of connections)
            if (who.sessionId === frame.params.sessionId) client.close(1008, "revoked");
          return reply<"revokeAuthSession">(frame.id, {});
        }
        case "listProjects":
          return reply<"listProjects">(frame.id, listProjects(core.db));
        case "addProject": {
          let project;
          try {
            project = addProject(core.db, frame.params.path);
          } catch (error) {
            throw new RpcError("invalid", error instanceof Error ? error.message : "Invalid path.");
          }
          subscriptions.notifyProjects();
          return reply<"addProject">(frame.id, project);
        }
        case "removeProject":
          await removeProject(core, frame.params);
          subscriptions.notifyProjects();
          return reply<"removeProject">(frame.id, {});
        case "listDirectory":
          return reply<"listDirectory">(frame.id, await listDirectory(frame.params.path));
        case "getProjectIcon": {
          const project = getProject(core.db, frame.params.projectId);
          if (project === null) throw new RpcError("not_found", "Unknown project.");
          return reply<"getProjectIcon">(frame.id, { dataUrl: await projectIcons.get(project) });
        }
        case "updateProject": {
          const iconPath = frame.params.iconPath?.trim();
          if (iconPath !== undefined && iconPath !== "") {
            const target = getProject(core.db, frame.params.projectId);
            if (target !== null && !(await isUsableIconPath(target.rootPath, iconPath)))
              throw new RpcError("invalid", ref("project.iconInvalid", { path: iconPath }));
          }
          let updated;
          try {
            updated = updateProject(core.db, frame.params);
          } catch (error) {
            throw new RpcError(
              "invalid",
              error instanceof Error ? error.message : "Invalid project settings.",
            );
          }
          subscriptions.notifyProjects();
          return reply<"updateProject">(frame.id, updated);
        }
        case "getServerSettings":
          return reply<"getServerSettings">(frame.id, getServerSettings(core.db));
        case "updateServerSettings": {
          const settings = updateServerSettings(core.db, frame.params);
          if (frame.params.keepAwake !== undefined) core.keepAwake.refresh();
          return reply<"updateServerSettings">(frame.id, settings);
        }
        case "listPlugins":
          return reply<"listPlugins">(frame.id, core.plugins.list());
        case "previewPlugin":
          return reply<"previewPlugin">(frame.id, await core.plugins.preview(frame.params.source));
        case "previewPluginUpdate":
          return reply<"previewPluginUpdate">(
            frame.id,
            await core.plugins.previewUpdate(frame.params.name),
          );
        case "installPlugin":
          return reply<"installPlugin">(frame.id, core.plugins.install(frame.params.previewId));
        case "discardPluginPreview":
          core.plugins.discardPreview(frame.params.previewId);
          return reply<"discardPluginPreview">(frame.id, {});
        case "removePlugin":
          core.plugins.remove(frame.params.name, frame.params.deleteData);
          return reply<"removePlugin">(frame.id, {});
        case "setPluginEnabled":
          return reply<"setPluginEnabled">(
            frame.id,
            core.plugins.setEnabled(frame.params.name, frame.params.enabled),
          );
        case "setPluginProject":
          if (getProject(core.db, frame.params.projectId) === null)
            throw new RpcError("not_found", ref("project.missing"));
          return reply<"setPluginProject">(
            frame.id,
            core.plugins.setProject(
              frame.params.name,
              frame.params.projectId,
              frame.params.enabled,
            ),
          );
        case "setPluginFailClosed":
          return reply<"setPluginFailClosed">(
            frame.id,
            core.plugins.setFailClosed(frame.params.name, frame.params.failClosed),
          );
        case "setPluginAutoApprove":
          return reply<"setPluginAutoApprove">(
            frame.id,
            core.plugins.setAutoApprove(frame.params.name, frame.params.autoApprove),
          );
        case "listPluginHookRuns":
          return reply<"listPluginHookRuns">(frame.id, {
            runs: core.plugins.hookRuns(frame.params.name),
          });
        case "getPluginServerConfig":
          return reply<"getPluginServerConfig">(
            frame.id,
            core.plugins.getServerConfig(frame.params.name, frame.params.server),
          );
        case "setPluginServerConfig":
          return reply<"setPluginServerConfig">(
            frame.id,
            core.plugins.setServerConfig(
              frame.params.name,
              frame.params.server,
              frame.params.env,
              frame.params.headers,
            ),
          );
        case "saveManualMcpServer":
          return reply<"saveManualMcpServer">(frame.id, core.plugins.saveManual(frame.params));
        case "listPrompts":
          return reply<"listPrompts">(frame.id, listPrompts(core.db));
        case "createPrompt":
          try {
            return reply<"createPrompt">(frame.id, createPrompt(core.db, frame.params));
          } catch (error) {
            throw new RpcError(
              "invalid",
              error instanceof Error ? error.message : "Invalid prompt.",
            );
          }
        case "updatePrompt":
          try {
            return reply<"updatePrompt">(frame.id, updatePrompt(core.db, frame.params));
          } catch (error) {
            if (error instanceof PromptNotFoundError)
              throw new RpcError("not_found", error.message);
            if (error instanceof PromptValidationError)
              throw new RpcError("invalid", error.message);
            throw new RpcError(
              "invalid",
              error instanceof Error ? error.message : "Invalid prompt.",
            );
          }
        case "deletePrompt":
          deletePrompt(core.db, frame.params.id);
          return reply<"deletePrompt">(frame.id, {});
        case "recordPromptUse":
          return reply<"recordPromptUse">(frame.id, recordPromptUse(core.db, frame.params.id));
        case "renamePromptGroup":
          try {
            return reply<"renamePromptGroup">(
              frame.id,
              renamePromptGroup(core.db, frame.params.from, frame.params.to),
            );
          } catch (error) {
            throw new RpcError(
              "invalid",
              error instanceof Error ? error.message : "Invalid prompt group.",
            );
          }
        case "clearPromptGroup":
          try {
            return reply<"clearPromptGroup">(
              frame.id,
              clearPromptGroup(core.db, frame.params.name),
            );
          } catch (error) {
            throw new RpcError(
              "invalid",
              error instanceof Error ? error.message : "Invalid prompt group.",
            );
          }
        case "openScratchProject": {
          const scratch = ensureScratchProject(core.db, core.scratchRoot);
          subscriptions.notifyProjects();
          return reply<"openScratchProject">(frame.id, scratch);
        }
        case "dispatchCommand": {
          const command = frame.params;
          // 接着用已有 worktree:路径、实际分支要读磁盘核实,decide 是纯函数不做这件事
          const reusedWorktree =
            command.type === "thread.create" && command.reuseWorktree !== undefined
              ? await resolveReusableWorktree(
                  core.db,
                  core.worktreeRoot,
                  command.projectId,
                  command.reuseWorktree,
                  command.baseBranch,
                ).catch((error: unknown) => {
                  throw new RpcError(
                    "rejected",
                    error instanceof Error ? error.message : "Cannot use this worktree.",
                  );
                })
              : undefined;
          // 别的对话正在同一工作树里改文件时不能还原
          if (
            command.type === "thread.rewind" &&
            command.restoreFiles === true &&
            (await core.checkpoints.isWorkingTreeBusy(command.threadId))
          )
            throw new RpcError("rejected", ref("git.busyRestore"));
          return reply<"dispatchCommand">(
            frame.id,
            core.sink.dispatch(command, reusedWorktree === undefined ? {} : { reusedWorktree }),
          );
        }
        case "uploadAttachment":
          try {
            return reply<"uploadAttachment">(frame.id, core.attachments.upload(frame.params));
          } catch (error) {
            throw new RpcError(
              "invalid",
              error instanceof Error ? error.message : "Cannot save the attachment.",
            );
          }
        case "getAttachment": {
          // 文件类附件可能有几十 MB,不经 WebSocket 传本体
          const attachment = core.attachments.get(frame.params.attachmentId);
          const stored =
            attachment !== null && isInlineImage(attachment)
              ? core.attachments.read(attachment.id)
              : null;
          return reply<"getAttachment">(frame.id, {
            dataUrl:
              stored === null
                ? null
                : `data:${stored.attachment.mimeType};base64,${stored.bytes.toString("base64")}`,
          });
        }
        case "cloneAttachment":
          return reply<"cloneAttachment">(
            frame.id,
            core.attachments.clone(frame.params.attachmentId),
          );
        case "subscribeShell": {
          if (subs.has(frame.id)) throw new RpcError("invalid", "Duplicate subscription id.");
          subs.set(
            frame.id,
            subscriptions.subscribeShell((item) => send({ sub: frame.id, item }), frame.params),
          );
          return reply<"subscribeShell">(frame.id, {});
        }
        case "subscribeThread": {
          if (subs.has(frame.id)) throw new RpcError("invalid", "Duplicate subscription id.");
          subs.set(
            frame.id,
            subscriptions.subscribeThread((item) => send({ sub: frame.id, item }), frame.params),
          );
          return reply<"subscribeThread">(frame.id, {});
        }
        case "unsubscribe":
          subs.get(frame.params.sub)?.();
          subs.delete(frame.params.sub);
          return reply<"unsubscribe">(frame.id, {});
        case "listWorktrees":
          return reply<"listWorktrees">(
            frame.id,
            await listManagedWorktrees(core.db, core.worktreeRoot),
          );
        case "getWorktreeSetup": {
          const thread = getThread(core.db, frame.params.threadId);
          if (thread === null) throw new RpcError("not_found", "Unknown thread.");
          return reply<"getWorktreeSetup">(
            frame.id,
            thread.worktree === undefined ? null : getWorktreeSetup(thread.worktree.path),
          );
        }
        case "getUsageSummary":
          return reply<"getUsageSummary">(frame.id, core.usage.summary(frame.params));
        case "getUsagePatterns":
          return reply<"getUsagePatterns">(frame.id, core.usage.patterns(frame.params));
        case "getPromptWords":
          return reply<"getPromptWords">(frame.id, core.usage.promptWords(frame.params));
        case "getCreditRates":
          return reply<"getCreditRates">(frame.id, core.usage.creditRates());
        case "setCreditRate":
          try {
            return reply<"setCreditRate">(
              frame.id,
              core.usage.setCreditRate(frame.params.provider, frame.params.usd),
            );
          } catch (error) {
            throw new RpcError(
              "rejected",
              error instanceof Error ? error.message : "Cannot change the price.",
            );
          }
        case "getThreadStats": {
          const { threadId } = frame.params;
          if (getThread(core.db, threadId) === null)
            throw new RpcError("not_found", "Unknown thread.");
          return reply<"getThreadStats">(frame.id, {
            ...core.usage.thread(threadId),
            breakdown: core.contextInspector.snapshot(threadId),
          });
        }
        case "inspectThreadContext": {
          const { threadId } = frame.params;
          if (getThread(core.db, threadId) === null)
            throw new RpcError("not_found", "Unknown thread.");
          return reply<"inspectThreadContext">(
            frame.id,
            await core.contextInspector.inspect(threadId),
          );
        }
        case "getWorktreeUsage":
          return reply<"getWorktreeUsage">(
            frame.id,
            await worktreeUsage(core.db, core.worktreeRoot),
          );
        case "getStorageReport":
        case "cleanupStorage":
        case "getOldToolDetails":
        case "clearToolDetails":
        case "exportBackup":
        case "stageRestore":
        case "cancelRestore": {
          const storage = core.storage;
          if (storage === null)
            throw new RpcError("rejected", "Storage analysis is not available on this server.");
          switch (frame.method) {
            case "getStorageReport":
              return reply<"getStorageReport">(frame.id, await storage.report());
            case "cleanupStorage":
              return reply<"cleanupStorage">(frame.id, await storage.cleanup(frame.params.action));
            case "getOldToolDetails":
              return reply<"getOldToolDetails">(
                frame.id,
                storage.oldToolDetails(frame.params.days),
              );
            case "clearToolDetails":
              return reply<"clearToolDetails">(
                frame.id,
                await storage.clearToolDetails(frame.params.days),
              );
            case "exportBackup":
              return reply<"exportBackup">(
                frame.id,
                await storage.exportBackup(frame.params.directory),
              );
            case "stageRestore":
              return reply<"stageRestore">(frame.id, await storage.stageRestore(frame.params.path));
            default:
              storage.cancelRestore();
              return reply<"cancelRestore">(frame.id, {});
          }
        }
        case "cleanupWorktrees":
          return reply<"cleanupWorktrees">(
            frame.id,
            await cleanupKeptWorktrees(core.db, core.worktreeRoot, { inactiveDays: 0 }),
          );
        case "removeWorktree": {
          try {
            await removeManagedWorktree(core.db, core.worktreeRoot, frame.params.path);
          } catch (error) {
            throw new RpcError(
              "rejected",
              error instanceof Error ? error.message : "Cannot remove the worktree.",
            );
          }
          return reply<"removeWorktree">(frame.id, {});
        }
        case "getWorktreeStatus": {
          const thread = getThread(core.db, frame.params.threadId);
          if (thread === null) throw new RpcError("not_found", "Unknown thread.");
          const worktree = thread.worktree;
          const project = getProject(core.db, thread.projectId);
          if (worktree === undefined || project === null)
            return reply<"getWorktreeStatus">(frame.id, null);
          const info = await worktreeInfo(project.rootPath, worktree);
          const sharedBy = otherWorktreeUsers(core.db, worktree.path, thread.id).length;
          return reply<"getWorktreeStatus">(frame.id, { ...worktree, ...info, sharedBy });
        }
        case "getGitStatus": {
          const thread = getThread(core.db, frame.params.threadId);
          if (thread === null) throw new RpcError("not_found", "Unknown thread.");
          const project = getProject(core.db, thread.projectId);
          // worktree 还没建好时 cwd 不存在:不回退到项目目录,免得把项目的状态当成线程的
          if (project?.isGit !== true || !existsSync(thread.cwd))
            return reply<"getGitStatus">(frame.id, null);
          // 起点是创建 worktree 时记在隐藏 ref 上的提交;旧数据没有这个 ref,rev-list 会失败,baseAhead 就是 null
          const base =
            thread.worktree === undefined ? undefined : worktreeBaseRefOf(thread.worktree);
          return reply<"getGitStatus">(
            frame.id,
            await getSharedGitStatus(thread.cwd, { base, baseBranch: thread.worktree?.baseBranch }),
          );
        }
        case "getGitFileDiff": {
          const { path, origPath, kind } = frame.params;
          return reply<"getGitFileDiff">(
            frame.id,
            await fileDiff(gitCwd(frame.params.threadId).cwd, { path, origPath, kind }),
          );
        }
        case "gitSetStaged": {
          const { threadId, paths, staged } = frame.params;
          await setStaged(gitCwd(threadId).cwd, paths ?? null, staged);
          return reply<"gitSetStaged">(frame.id, {});
        }
        case "gitDiscard": {
          const { cwd, thread } = gitCwd(frame.params.threadId);
          await discardChanges(
            cwd,
            frame.params.paths,
            `refs/ade/checkpoints/${thread.id}/discard-${Date.now()}`,
            frame.params.scope,
          );
          return reply<"gitDiscard">(frame.id, {});
        }
        case "gitApplyHunk": {
          const { cwd, thread } = gitCwd(frame.params.threadId);
          const { path, kind, action, hunkIndex, hunk } = frame.params;
          await applyHunk(cwd, {
            path,
            kind,
            action,
            hunkIndex,
            hunk,
            recoverRef: `refs/ade/checkpoints/${thread.id}/discard-${Date.now()}`,
          });
          return reply<"gitApplyHunk">(frame.id, {});
        }
        case "getGitLog": {
          const { threadId, limit, skip, path } = frame.params;
          return reply<"getGitLog">(
            frame.id,
            await gitLog(gitCwd(threadId).cwd, { limit, skip, path }),
          );
        }
        case "getGitCommit":
          return reply<"getGitCommit">(
            frame.id,
            await gitShow(gitCwd(frame.params.threadId).cwd, frame.params.sha),
          );
        case "getGitBlame":
          return reply<"getGitBlame">(
            frame.id,
            await gitBlame(gitCwd(frame.params.threadId).cwd, frame.params.path),
          );
        case "gitSwitchBranch": {
          const { cwd, thread } = gitCwd(frame.params.threadId);
          if (thread.worktree !== undefined)
            throw new RpcError("rejected", "This thread's branch belongs to its worktree.");
          await requireIdleWorkingTree(cwd);
          const { branch, create, from } = frame.params;
          return reply<"gitSwitchBranch">(
            frame.id,
            await switchBranch(cwd, { branch, create, from }),
          );
        }
        case "gitDeleteBranch": {
          const { cwd, thread } = gitCwd(frame.params.threadId);
          if (thread.worktree !== undefined)
            throw new RpcError("rejected", "Branches are managed from a local thread.");
          // 所有线程的 worktree 分支(包括别的线程的、worktree 还没建好的)都不能在这里删
          const rows = core.db
            .prepare("SELECT payload_json FROM projection_threads WHERE project_id = ?")
            .all(thread.projectId) as { payload_json: string }[];
          const protectedBranches = new Set(
            rows.flatMap((row) => {
              const branch = (JSON.parse(row.payload_json) as { worktree?: { branch?: string } })
                .worktree?.branch;
              return branch === undefined ? [] : [branch];
            }),
          );
          const { branch, force } = frame.params;
          return reply<"gitDeleteBranch">(
            frame.id,
            await deleteBranch(cwd, { branch, force, protectedBranches }),
          );
        }
        case "gitResolveConflict": {
          const { threadId, path, side } = frame.params;
          await resolveConflict(gitCwd(threadId).cwd, { path, side });
          return reply<"gitResolveConflict">(frame.id, {});
        }
        case "gitOperation":
          return reply<"gitOperation">(
            frame.id,
            await runOperation(gitCwd(frame.params.threadId).cwd, frame.params.action),
          );
        case "gitCommit": {
          const { message, stageAll } = frame.params;
          return reply<"gitCommit">(
            frame.id,
            await commitChanges(gitCwd(frame.params.threadId).cwd, { message, stageAll }),
          );
        }
        case "generateCommitMessage": {
          const { cwd, thread } = gitCwd(frame.params.threadId);
          const titles = core.titles;
          if (titles?.ask === undefined)
            throw new RpcError("rejected", "Commit message generation is not available.");
          const context = await collectCommitContext(cwd);
          if (context === null) throw new RpcError("rejected", "There are no changes to describe.");
          let answer: string | null;
          try {
            answer = await titles.ask({
              agentId: thread.agentId ?? core.agents.defaultId(),
              prompt: buildCommitPrompt(context),
            });
          } catch (error) {
            throw new RpcError(
              "rejected",
              error instanceof Error ? error.message : "Cannot generate a commit message.",
            );
          }
          const message = answer === null ? "" : sanitizeCommitMessage(answer);
          if (message === "")
            throw new RpcError("rejected", "This provider cannot write commit messages.");
          return reply<"generateCommitMessage">(frame.id, { message });
        }
        case "getAttemptSummary": {
          const thread = getThread(core.db, frame.params.threadId);
          if (thread === null) throw new RpcError("not_found", "Unknown thread.");
          const stats = await core.checkpoints
            .getWorktreeStats({ threadId: thread.id })
            .catch(() => null);
          const lastAssistant = listThreadItems(core.db, thread.id).findLast(
            (item) => item.type === "assistant_message" && item.status === "completed",
          );
          return reply<"getAttemptSummary">(frame.id, {
            stats,
            lastReply: lastAssistant === undefined ? null : lastAssistant.text.trim().slice(0, 600),
          });
        }
        case "getAttemptsDiff": {
          const { threadId, otherThreadId } = frame.params;
          for (const id of [threadId, otherThreadId])
            if (getThread(core.db, id) === null) throw new RpcError("not_found", "Unknown thread.");
          try {
            return reply<"getAttemptsDiff">(
              frame.id,
              await core.checkpoints.diffWorktrees({ threadId, otherThreadId }),
            );
          } catch (error) {
            throw new RpcError(
              "rejected",
              error instanceof Error ? error.message : "Cannot compute the diff.",
            );
          }
        }
        case "listBranches": {
          const project = gitProject(frame.params.projectId);
          return reply<"listBranches">(frame.id, await listBranches(project.rootPath));
        }
        case "switchProjectBranch": {
          const project = gitProject(frame.params.projectId);
          await requireIdleWorkingTree(project.rootPath);
          return reply<"switchProjectBranch">(
            frame.id,
            await switchBranch(project.rootPath, { branch: frame.params.branch, create: false }),
          );
        }
        case "updateWorktreeFromBase": {
          const { cwd, thread } = gitCwd(frame.params.threadId);
          const baseBranch = thread.worktree?.baseBranch;
          if (baseBranch === undefined)
            throw new RpcError("rejected", "This thread has no base branch.");
          try {
            return reply<"updateWorktreeFromBase">(frame.id, await updateFromBase(cwd, baseBranch));
          } finally {
            invalidateGitStatus(cwd);
          }
        }
        case "rerunWorktreeSetup": {
          const { cwd, thread } = gitCwd(frame.params.threadId);
          const project = getProject(core.db, thread.projectId);
          if (thread.worktree === undefined || project === null)
            throw new RpcError("rejected", "This thread has no worktree.");
          try {
            return reply<"rerunWorktreeSetup">(
              frame.id,
              await prepareWorktreeEnvironment(project, thread),
            );
          } finally {
            invalidateGitStatus(cwd);
          }
        }
        case "mergeWorktree": {
          const { cwd, thread } = gitCwd(frame.params.threadId);
          const worktree = thread.worktree;
          const project = getProject(core.db, thread.projectId);
          if (worktree?.baseBranch === undefined || project === null)
            throw new RpcError("rejected", "This thread has no base branch to merge into.");
          const { strategy, message, cleanup } = frame.params;
          const running = loadProjection(core.db, thread.id)?.runs.some((run) =>
            isActiveRunStatus(run.status),
          );
          if (cleanup && running === true)
            throw new RpcError("rejected", "Stop the running turn before removing the worktree.");
          if (cleanup && otherWorktreeUsers(core.db, worktree.path, thread.id).length > 0)
            throw new RpcError(
              "rejected",
              "Other threads are using this worktree; merge without removing it.",
            );
          const { sha } = await mergeIntoBase({
            repo: project.rootPath,
            worktree: worktree.path,
            branch: worktree.branch,
            baseBranch: worktree.baseBranch,
            strategy,
            message,
            tempRoot: core.worktreeRoot,
          });
          if (cleanup) {
            // 线程留着:agent 会话和终端还开在要删的目录里,先关掉;下次用线程时按基准分支重新建 worktree
            await core.sessions.closeThread(thread.id);
            core.terminals.closeThread(thread.id);
            await removeWorktree(project.rootPath, thread.id, worktree, core.worktreeRoot, {
              teardown: project.worktreeTeardown,
            });
            invalidateGitStatus(cwd);
          }
          return reply<"mergeWorktree">(frame.id, { sha, cleaned: cleanup });
        }
        case "gitSync": {
          await syncRemote(gitCwd(frame.params.threadId).cwd, frame.params.action);
          return reply<"gitSync">(frame.id, {});
        }
        case "getPullRequest":
          return reply<"getPullRequest">(
            frame.id,
            await getPullRequestState(gitCwd(frame.params.threadId).cwd),
          );
        case "createPullRequest": {
          const { threadId, title, body, base, draft } = frame.params;
          const cwd = gitCwd(threadId).cwd;
          try {
            return reply<"createPullRequest">(
              frame.id,
              await createPullRequest(cwd, { title, body, base, draft }),
            );
          } finally {
            invalidateGitStatus(cwd);
          }
        }
        case "generatePullRequestText": {
          const { cwd, thread } = gitCwd(frame.params.threadId);
          const titles = core.titles;
          if (titles?.ask === undefined)
            throw new RpcError("rejected", "Text generation is not available.");
          const context = await collectPullRequestContext(cwd, frame.params.base);
          if (context === null)
            throw new RpcError("rejected", "This branch has no commits beyond the base branch.");
          let answer: string | null;
          try {
            answer = await titles.ask({
              agentId: thread.agentId ?? core.agents.defaultId(),
              prompt: buildPullRequestPrompt(context),
            });
          } catch (error) {
            throw new RpcError(
              "rejected",
              error instanceof Error ? error.message : "Cannot generate the text.",
            );
          }
          const text = answer === null ? { title: "", body: "" } : parsePullRequestText(answer);
          if (text.title === "")
            throw new RpcError("rejected", "This provider cannot write pull request text.");
          return reply<"generatePullRequestText">(frame.id, text);
        }
        case "openTerminal": {
          const thread = getThread(core.db, frame.params.threadId);
          if (thread === null) throw new RpcError("not_found", "Unknown thread.");
          try {
            // cwd 是惰性创建的(worktree、scratch 子目录):终端的 cwd 必须已经存在
            await ensureThreadCwd(core.db, thread);
            return reply<"openTerminal">(
              frame.id,
              core.terminals.open({
                threadId: thread.id,
                ...(frame.params.terminalId === undefined
                  ? {}
                  : { terminalId: frame.params.terminalId }),
                cwd: thread.cwd,
                cols: frame.params.cols,
                rows: frame.params.rows,
              }),
            );
          } catch (error) {
            throw new RpcError(
              "rejected",
              ref("terminal.openFailed", {
                detail: error instanceof Error ? error.message : String(error),
              }),
            );
          }
        }
        case "continueInTerminal": {
          const { threadId, terminalId, cols, rows } = frame.params;
          const thread = getThread(core.db, threadId);
          if (thread === null) throw new RpcError("not_found", "Unknown thread.");
          await ensureThreadCwd(core.db, thread);
          const agentId = thread.agentId ?? core.agents.defaultId();
          const agent = core.agents.get(agentId)?.agent;
          const spec = core.agents.launchSpec(agentId);
          if (agent === undefined || spec === null || !supportsTerminalResume(agent))
            throw new RpcError("rejected", "This provider cannot continue in a terminal.");
          if (
            listThreadRuns(core.db, threadId).some(
              (run) => run.status === "queued" || isActiveRunStatus(run.status),
            )
          )
            throw new RpcError("rejected", ref("terminalResume.busy"));
          // 有待做的原生分支(回退 / 分支之后还没发过消息):记着的会话不是这个对话现在的样子
          const sessionId =
            getPendingBranch(core.db, threadId, agentId) === null
              ? getProviderSession(core.db, threadId, agentId)
              : null;
          const command =
            sessionId === null
              ? null
              : terminalResumeCommand(agent, [spec.command, ...spec.args], sessionId);
          if (command === null) throw new RpcError("rejected", ref("terminalResume.noSession"));
          if (core.terminals.get(threadId, terminalId)?.exited === null)
            throw new RpcError("invalid", "That terminal is already in use.");
          // 先关会话:agent 进程活着时占着会话,终端里接不回
          await core.sessions.closeThread(threadId);
          let terminal;
          try {
            terminal = core.terminals.open({
              threadId,
              terminalId,
              cwd: thread.cwd,
              cols,
              rows,
              env: spec.env,
            });
          } catch (error) {
            throw new RpcError(
              "rejected",
              ref("terminal.openFailed", {
                detail: error instanceof Error ? error.message : String(error),
              }),
            );
          }
          // 先回复:客户端接上终端、报了大小之后才打字
          void core.terminals.typeWhenReady(threadId, command, terminalId);
          return reply<"continueInTerminal">(frame.id, terminal);
        }
        case "terminalInput":
          if (frame.params.data.length > MAX_TERMINAL_INPUT)
            throw new RpcError("invalid", "Input is too large.");
          core.terminals.write(frame.params.threadId, frame.params.data, frame.params.terminalId);
          return reply<"terminalInput">(frame.id, {});
        case "terminalResize":
          core.terminals.resize(
            frame.params.threadId,
            frame.params.cols,
            frame.params.rows,
            frame.params.terminalId,
          );
          return reply<"terminalResize">(frame.id, {});
        case "closeTerminal":
          core.terminals.close(frame.params.threadId, frame.params.terminalId);
          return reply<"closeTerminal">(frame.id, {});
        case "listEditors":
          return reply<"listEditors">(
            frame.id,
            localClient
              ? { local: true, editors: await core.editors.list() }
              : { local: false, editors: [] },
          );
        case "openInEditor": {
          if (!localClient) throw new RpcError("forbidden", ref("editor.notLocal"));
          const thread = getThread(core.db, frame.params.threadId);
          if (thread === null) throw new RpcError("not_found", "Unknown thread.");
          try {
            await ensureThreadCwd(core.db, thread);
            await core.editors.open(frame.params.editorId, thread.cwd);
          } catch (error) {
            if (error instanceof UnavailableEditorError)
              throw new RpcError(
                "not_found",
                ref("editor.unavailable", { editor: error.editorId }),
              );
            throw new RpcError(
              "rejected",
              ref("editor.openFailed", {
                detail: error instanceof Error ? error.message : String(error),
              }),
            );
          }
          return reply<"openInEditor">(frame.id, {});
        }
        case "listAgentProcesses":
          return reply<"listAgentProcesses">(
            frame.id,
            await core.agentProcesses.list(frame.params.threadId),
          );
        case "stopAgentProcess":
          if (!(await core.agentProcesses.stop(frame.params.threadId, frame.params.pid)))
            throw new RpcError("not_found", "No such agent process.");
          return reply<"stopAgentProcess">(frame.id, {});
        case "listTerminals":
          return reply<"listTerminals">(frame.id, core.terminals.list(frame.params.threadId));
        case "subscribeTerminal": {
          if (subs.has(frame.id)) throw new RpcError("invalid", "Duplicate subscription id.");
          const off = core.terminals.subscribe(
            frame.params.threadId,
            frame.params.afterOffset,
            (item) => send({ sub: frame.id, item }),
            frame.params.terminalId,
          );
          if (off === null) throw new RpcError("not_found", "No terminal for this thread.");
          subs.set(frame.id, off);
          return reply<"subscribeTerminal">(frame.id, {});
        }
        case "subscribePorts": {
          if (subs.has(frame.id)) throw new RpcError("invalid", "Duplicate subscription id.");
          subs.set(
            frame.id,
            core.ports.subscribe(frame.params.threadId, (ports) =>
              send({ sub: frame.id, item: { kind: "ports", ports } }),
            ),
          );
          return reply<"subscribePorts">(frame.id, {});
        }
        case "subscribeBrowserHost": {
          if (subs.has(frame.id)) throw new RpcError("invalid", "Duplicate subscription id.");
          const host = core.browserHosts.register(frame.params.capabilities, (item) =>
            send({ sub: frame.id, item }),
          );
          browserHostIds.add(host.id);
          subs.set(frame.id, () => {
            browserHostIds.delete(host.id);
            host.unregister();
          });
          return reply<"subscribeBrowserHost">(frame.id, {});
        }
        case "respondBrowserCommand": {
          const { requestId, result, error } = frame.params;
          // 只认发给这个连接(它注册的宿主)的命令
          for (const hostId of browserHostIds)
            if (
              core.browserHosts.respond(hostId, requestId, {
                ...(result === undefined ? {} : { result }),
                ...(error === undefined ? {} : { error }),
              })
            )
              break;
          return reply<"respondBrowserCommand">(frame.id, {});
        }
        case "openPreview": {
          const { threadId, url } = frame.params;
          try {
            return reply<"openPreview">(
              frame.id,
              await core.previews.open({
                threadId,
                url,
                parentOrigin: upgrade.headers.origin ?? null,
              }),
            );
          } catch (error) {
            if (error instanceof PreviewError) throw new RpcError("invalid", error.message);
            throw error;
          }
        }
        case "getLinkPreview":
          return reply<"getLinkPreview">(frame.id, await fetchLinkPreview(frame.params.url));
        case "listAgents":
          return reply<"listAgents">(frame.id, core.agents.list());
        case "checkAgents": {
          const { agentId } = frame.params;
          const known = core.agents.list().agents;
          if (agentId !== undefined && !known.some((agent) => agent.id === agentId))
            throw new RpcError("not_found", "Unknown agent.");
          // 用户主动刷新:开着且装了的并行检查,ACP agent 会多开一个临时会话确认登录状态
          await Promise.all(
            known
              .filter((agent) => agentId === undefined || agent.id === agentId)
              .map((agent) => core.agents.refresh(agent.id, { deep: true })),
          );
          return reply<"checkAgents">(frame.id, core.agents.list());
        }
        case "getAgentQuotaTargets":
          return reply<"getAgentQuotaTargets">(frame.id, {
            agentIds: core.quotas.targets(),
            heavy: core.quotas.heavyTargets(),
          });
        case "getAgentQuotas":
          return reply<"getAgentQuotas">(frame.id, await core.quotas.list(frame.params));
        case "claimAgentCheckin": {
          try {
            return reply<"claimAgentCheckin">(
              frame.id,
              await core.quotas.claimCheckin(frame.params.agentId),
            );
          } catch (error) {
            throw new RpcError(
              "rejected",
              error instanceof Error ? error.message : "Check-in failed.",
            );
          }
        }
        case "getAgentVersions":
          return reply<"getAgentVersions">(frame.id, await core.agentVersions.list(frame.params));
        case "installAgent": {
          try {
            await core.agents.install(frame.params.agentId);
          } catch (error) {
            throw new RpcError(
              "rejected",
              error instanceof Error ? error.message : "Cannot install the provider.",
            );
          }
          return reply<"installAgent">(frame.id, core.agents.list());
        }
        case "cancelAgentInstall": {
          try {
            core.agents.cancelInstall(frame.params.agentId);
          } catch (error) {
            throw new RpcError(
              "not_found",
              error instanceof Error ? error.message : "Unknown agent.",
            );
          }
          return reply<"cancelAgentInstall">(frame.id, core.agents.list());
        }
        case "removeAgentInstall": {
          try {
            core.agents.removeInstall(frame.params.agentId);
          } catch (error) {
            throw new RpcError(
              "rejected",
              error instanceof Error ? error.message : "Cannot remove the install.",
            );
          }
          return reply<"removeAgentInstall">(frame.id, core.agents.list());
        }
        case "upgradeAgent": {
          try {
            const result = await core.agents.upgrade(frame.params.agentId);
            return reply<"upgradeAgent">(frame.id, {
              agents: core.agents.list(),
              upgraded: result.upgraded,
              version: result.version,
            });
          } catch (error) {
            throw new RpcError(
              "rejected",
              error instanceof Error ? error.message : "Cannot upgrade the provider.",
            );
          }
        }
        case "upgradeAgentPackage": {
          try {
            const result = await core.agentVersions.upgradePackage(
              frame.params.agentId,
              frame.params.packageId,
            );
            return reply<"upgradeAgentPackage">(frame.id, {
              agents: core.agents.list(),
              versions: await core.agentVersions.list(),
              upgraded: result.upgraded,
              version: result.version,
            });
          } catch (error) {
            throw new RpcError(
              "rejected",
              error instanceof Error ? error.message : "Cannot upgrade the package.",
            );
          }
        }
        case "getAgentModels":
          return reply<"getAgentModels">(frame.id, core.agents.modelState(frame.params.agentId));
        case "fetchAgentModels": {
          try {
            return reply<"fetchAgentModels">(
              frame.id,
              await core.fetchAgentModels(frame.params.agentId),
            );
          } catch (error) {
            throw new RpcError(
              "rejected",
              error instanceof Error ? error.message : "Cannot read the models.",
            );
          }
        }
        case "updateAgentModels":
        case "setModelFavorite": {
          const { params } = frame;
          if (core.agents.get(params.agentId) === null)
            throw new RpcError("not_found", "Unknown agent.");
          try {
            if (frame.method === "setModelFavorite")
              setModelFavorite(
                core.db,
                params.agentId,
                frame.params.modelId,
                frame.params.favorite,
              );
            else
              updateAgentModels(core.db, params.agentId, {
                ...(frame.params.hidden === undefined ? {} : { hidden: frame.params.hidden }),
                ...(frame.params.custom === undefined ? {} : { custom: frame.params.custom }),
                ...(frame.params.order === undefined ? {} : { order: frame.params.order }),
                ...(frame.params.plan === undefined ? {} : { plan: frame.params.plan }),
              });
          } catch (error) {
            throw new RpcError(
              "invalid",
              error instanceof Error ? error.message : "Invalid model.",
            );
          }
          return reply<"updateAgentModels">(frame.id, core.agents.modelState(params.agentId));
        }
        case "reorderAgents": {
          try {
            return reply<"reorderAgents">(frame.id, core.agents.reorder(frame.params.agentIds));
          } catch (error) {
            throw new RpcError(
              "invalid",
              error instanceof Error ? error.message : "Invalid agent order.",
            );
          }
        }
        case "setAgentEnabled": {
          try {
            const info = core.agents.setEnabled(frame.params.agentId, frame.params.enabled);
            // 刚打开的 Provider 马上检查一次,别等下一轮定时检查
            if (info.enabled) void core.agents.refresh(info.id).catch(() => {});
            return reply<"setAgentEnabled">(frame.id, info);
          } catch (error) {
            throw new RpcError(
              "not_found",
              error instanceof Error ? error.message : "Unknown agent.",
            );
          }
        }
        case "getAgentAuth":
        case "startAgentAuth":
        case "respondAgentAuth":
        case "cancelAgentAuth":
        case "logoutAgent": {
          const { agentAuth } = core;
          try {
            switch (frame.method) {
              case "getAgentAuth":
                return reply<"getAgentAuth">(frame.id, await agentAuth.state(frame.params.agentId));
              case "startAgentAuth":
                return reply<"startAgentAuth">(
                  frame.id,
                  await agentAuth.start(frame.params.agentId, frame.params.methodId),
                );
              case "respondAgentAuth":
                return reply<"respondAgentAuth">(
                  frame.id,
                  agentAuth.respond(
                    frame.params.agentId,
                    frame.params.flowId,
                    frame.params.interactionId,
                    frame.params.response,
                  ),
                );
              case "cancelAgentAuth":
                return reply<"cancelAgentAuth">(frame.id, agentAuth.cancel(frame.params.agentId));
              case "logoutAgent":
                return reply<"logoutAgent">(frame.id, await agentAuth.logout(frame.params.agentId));
            }
          } catch (error) {
            throw new RpcError(
              "rejected",
              error instanceof Error ? error.message : "Cannot sign in.",
            );
          }
        }
        case "searchAcpRegistry": {
          try {
            return reply<"searchAcpRegistry">(
              frame.id,
              await core.agents.searchRegistry(frame.params.query, frame.params.limit),
            );
          } catch (error) {
            throw new RpcError(
              "rejected",
              error instanceof Error ? error.message : "Cannot reach the ACP Registry.",
            );
          }
        }
        case "prepareAcpRegistryAgent": {
          try {
            return reply<"prepareAcpRegistryAgent">(
              frame.id,
              await core.agents.prepareRegistryAgent(frame.params.registryId, frame.params.source),
            );
          } catch (error) {
            throw new RpcError(
              "rejected",
              error instanceof Error ? error.message : "Cannot prepare the agent.",
            );
          }
        }
        case "getAcpRegistryInstallProgress":
          return reply<"getAcpRegistryInstallProgress">(
            frame.id,
            core.agents.registryInstallProgress(frame.params.registryId),
          );
        case "addAgent": {
          try {
            const info = core.agents.add(frame.params);
            void core.agents.refresh(info.id).catch(() => {});
            return reply<"addAgent">(frame.id, info);
          } catch (error) {
            throw new RpcError(
              "invalid",
              error instanceof Error ? error.message : "Invalid agent.",
            );
          }
        }
        case "importAgentAccounts": {
          if (frame.params.base !== "kiro")
            throw new RpcError("invalid", "This provider does not support account import.");
          const result = await core.kiroAccounts.import(frame.params);
          for (const account of result.accounts)
            if (account.agentId !== undefined && account.status === "imported")
              void core.agents.refresh(account.agentId, { deep: true }).catch(() => {});
          return reply<"importAgentAccounts">(frame.id, result);
        }
        case "getAgentEnv": {
          try {
            return reply<"getAgentEnv">(frame.id, core.agents.getEnv(frame.params.agentId));
          } catch (error) {
            throw new RpcError(
              "not_found",
              error instanceof Error ? error.message : "Unknown agent.",
            );
          }
        }
        case "setAgentEnv": {
          try {
            const info = core.agents.setEnv(frame.params.agentId, frame.params.env);
            void core.agents.refresh(info.id).catch(() => {});
            return reply<"setAgentEnv">(frame.id, info);
          } catch (error) {
            throw new RpcError(
              "invalid",
              error instanceof Error ? error.message : "Invalid environment.",
            );
          }
        }
        case "setAgentProfile": {
          try {
            const info = core.agents.setProfile(frame.params.agentId, frame.params.profile);
            void core.agents.refresh(info.id, { deep: true }).catch(() => {});
            return reply<"setAgentProfile">(frame.id, info);
          } catch (error) {
            throw new RpcError(
              "invalid",
              error instanceof Error ? error.message : "Invalid profile.",
            );
          }
        }
        case "setAgentIcon": {
          try {
            return reply<"setAgentIcon">(
              frame.id,
              core.agents.setIcon(frame.params.agentId, frame.params.icon),
            );
          } catch (error) {
            throw new RpcError("invalid", error instanceof Error ? error.message : "Invalid icon.");
          }
        }
        case "setAgentColor": {
          try {
            return reply<"setAgentColor">(
              frame.id,
              core.agents.setColor(frame.params.agentId, frame.params.color),
            );
          } catch (error) {
            throw new RpcError(
              "invalid",
              error instanceof Error ? error.message : "Invalid color.",
            );
          }
        }
        case "saveAgent": {
          try {
            const info = core.agents.save(frame.params);
            void core.agents.refresh(info.id).catch(() => {});
            return reply<"saveAgent">(frame.id, info);
          } catch (error) {
            throw new RpcError(
              "invalid",
              error instanceof Error ? error.message : "Invalid agent.",
            );
          }
        }
        case "removeAgent": {
          try {
            core.agents.remove(frame.params.agentId);
          } catch (error) {
            throw new RpcError(
              "rejected",
              error instanceof Error ? error.message : "Cannot remove the agent.",
            );
          }
          return reply<"removeAgent">(frame.id, {});
        }
        case "probeAgent":
          return reply<"probeAgent">(frame.id, await core.probeAgent(frame.params.agentId));
        case "getDiffFileList": {
          try {
            return reply<"getDiffFileList">(
              frame.id,
              await core.checkpoints.listDiffFiles({
                threadId: frame.params.threadId,
                runId: frame.params.runId,
              }),
            );
          } catch (error) {
            throw new RpcError(
              "invalid",
              error instanceof Error ? error.message : "Cannot list the files.",
            );
          }
        }
        case "getWorktreeDiff": {
          try {
            return reply<"getWorktreeDiff">(
              frame.id,
              await core.checkpoints.getWorktreeDiff({
                threadId: frame.params.threadId,
                path: frame.params.path,
              }),
            );
          } catch (error) {
            throw new RpcError(
              "invalid",
              error instanceof Error ? error.message : "Cannot compute the diff.",
            );
          }
        }
        case "previewRewind": {
          const run = getRun(core.db, frame.params.fromRunId);
          if (run === null || run.threadId !== frame.params.threadId)
            throw new RpcError("not_found", "Unknown run.");
          // 算不出来(检查点坏了、目录没了)就当作不能还原,不让确认框报错
          const preview = await core.checkpoints
            .previewRestore(run.threadId, run.ordinal)
            .catch(() => null);
          return reply<"previewRewind">(frame.id, { preview });
        }
        case "readWorkspaceFile": {
          const thread = getThread(core.db, frame.params.threadId);
          if (thread === null) throw new RpcError("not_found", "Unknown thread.");
          const base = workspaceSearchCwd(core.db, thread.projectId, thread.id);
          if (base === null) throw new RpcError("not_found", "File not found.");
          return reply<"readWorkspaceFile">(
            frame.id,
            await readWorkspaceFile(
              base,
              frame.params.path,
              (path) => mentionsPath(listThreadItems(core.db, thread.id), path),
              (real, mimeType) => mediaPreviews.register(real, mimeType),
            ),
          );
        }
        case "openHtmlPreview": {
          const thread = getThread(core.db, frame.params.threadId);
          if (thread === null) throw new RpcError("not_found", "Unknown thread.");
          const base = workspaceSearchCwd(core.db, thread.projectId, thread.id);
          if (base === null) throw new RpcError("not_found", "File not found.");
          return reply<"openHtmlPreview">(
            frame.id,
            await htmlPreviews.open(base, frame.params.path, frame.params.network),
          );
        }
        case "searchWorkspaceFiles": {
          const { projectId, threadId, query } = frame.params;
          const cwd = workspaceSearchCwd(core.db, projectId, threadId);
          return reply<"searchWorkspaceFiles">(
            frame.id,
            cwd === null ? { entries: [], truncated: false } : await core.files.search(cwd, query),
          );
        }
        case "listWorkspaceDirectory": {
          const { projectId, threadId, path, refresh } = frame.params;
          const cwd = workspaceSearchCwd(core.db, projectId, threadId);
          return reply<"listWorkspaceDirectory">(
            frame.id,
            cwd === null
              ? { entries: [], truncated: false }
              : await core.files.list(cwd, path, refresh),
          );
        }
        case "listSlashCommands":
          return reply<"listSlashCommands">(frame.id, await core.listSlashCommands(frame.params));
        case "getThreadItems":
          return reply<"getThreadItems">(
            frame.id,
            loadRunItems(core.db, frame.params.threadId, frame.params.runIds),
          );
        case "searchThread":
          return reply<"searchThread">(
            frame.id,
            searchThread(core.db, frame.params.threadId, frame.params.query),
          );
        case "getToolDetail":
          return reply<"getToolDetail">(
            frame.id,
            getToolDetail(core.db, frame.params.threadId, frame.params.itemId),
          );
        case "getTurnDiff": {
          try {
            return reply<"getTurnDiff">(frame.id, await core.checkpoints.getTurnDiff(frame.params));
          } catch (error) {
            throw new RpcError("not_found", error instanceof Error ? error.message : "No diff.");
          }
        }
      }
    }

    socket.on("message", (data, isBinary) => {
      // 协议只用文本帧
      const decoded =
        !isBinary && Buffer.isBuffer(data)
          ? decodeFrame(data.toString("utf8"))
          : Option.none<ClientFrame>();
      if (Option.isNone(decoded)) {
        if (identity === null) return socket.close(1008, "hello required");
        return send({ id: null, error: { code: "invalid", message: "Invalid frame." } });
      }
      const frame = decoded.value;
      if (identity === null) {
        if (frame.method !== "hello") return socket.close(1008, "hello required");
        if (!throttle.allowed(address)) {
          send({ id: frame.id, error: { code: "unauthorized", message: "Too many attempts." } });
          return socket.close(1008, "too many attempts");
        }
        const credential =
          "pairing" in frame.params
            ? { pairing: frame.params.pairing }
            : { token: frame.params.token };
        const result = auth.authenticate(credential);
        if (result === null) {
          throttle.fail(address);
          send({ id: frame.id, error: { code: "unauthorized", message: "Unauthorized." } });
          return socket.close(1008, "unauthorized");
        }
        throttle.reset(address);
        identity = result.identity;
        issuedSessionToken = result.sessionToken;
        connections.set(socket, identity);
        clearTimeout(helloTimer);
      }
      const current = identity;
      handle(frame, current).catch((error: unknown) => fail(frame.id, error));
      // 会话 token 只在登录成功的那一次回给客户端
      if (frame.method === "hello") issuedSessionToken = undefined;
    });

    // 没有 error 监听时,ws 遇到非法帧会抛出未捕获异常让进程退出。
    socket.on("error", (error) => console.error("WebSocket error", error));
    socket.on("close", () => {
      connections.delete(socket);
      clearTimeout(helloTimer);
      for (const off of subs.values()) off();
      subs.clear();
    });
  });

  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(options.port, options.host ?? "127.0.0.1", resolve);
  });
  // agent 在本机运行,用回环地址连回来
  core.mcp.setBaseUrl(`http://127.0.0.1:${(http.address() as AddressInfo).port}`);
  core.plugins.setBaseUrl(`http://127.0.0.1:${(http.address() as AddressInfo).port}`);
  core.previews.setHost(options.host ?? "127.0.0.1");

  return {
    port: (http.address() as AddressInfo).port,
    /** 当前连着的客户端数(后台检查据此判断有没有人在用)。 */
    clientCount: () => wss.clients.size,
    /** 停止接受新连接并断开现有连接。 */
    async close(): Promise<void> {
      core.mcp.setBaseUrl(null);
      core.plugins.setBaseUrl(null);
      for (const client of wss.clients) client.terminate();
      wss.close();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };
}

export type WsServer = Awaited<ReturnType<typeof startWsServer>>;
