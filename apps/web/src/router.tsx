import { CrashPage } from "./errors/CrashScreen.tsx";
import { recordGlobalError } from "./errors/crash.ts";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Navigate,
  useNavigate,
} from "@tanstack/react-router";
import { useCallback } from "react";
import { App } from "./App.tsx";
import {
  pickDefaultTarget,
  readNewThreadProject,
  rememberNewThreadProject,
} from "./new-thread/defaultTarget.ts";
import { HomeEmpty } from "./new-thread/HomeEmpty.tsx";
import { NewThreadView } from "./new-thread/NewThreadView.tsx";
import { PromptLibraryPage } from "./prompts/PromptLibraryPage.tsx";
import { useScopes, useStore } from "./state/hooks.ts";
import { shell } from "./state/runtime.ts";
import { CreditsPage, TokensPage } from "./usage/TokensPage.tsx";
import { ThreadView } from "./thread/ThreadView.tsx";

/**
 * 打开应用(或没有选中线程)时的首页:直接是新线程页,项目用上次选的。
 * 没有写权限的连接发不出消息,仍显示原来的空态。
 */
function HomeRoute() {
  const state = useStore(shell.store);
  const canWrite = useScopes().has("write");
  if (!canWrite) return <HomeEmpty />;
  // 项目列表同步完才知道有哪些项目;之前先留空,免得先跳到"无项目"再换
  if (!state.synced) {
    return (
      <main className="thread">
        <div className="toolbar-spacer" />
      </main>
    );
  }
  const target = pickDefaultTarget(
    state.shell.projects,
    state.shell.threads,
    readNewThreadProject(),
  );
  return (
    <Navigate to="/new" search={{ project: target.projectId, worktree: target.worktree }} replace />
  );
}
function ThreadRoute() {
  const { threadId } = threadRoute.useParams();
  const navigate = useNavigate();
  const onGone = useCallback(() => void navigate({ to: "/", replace: true }), [navigate]);
  const onOpenThread = useCallback(
    (id: string) => void navigate({ to: "/threads/$threadId", params: { threadId: id } }),
    [navigate],
  );
  return (
    <ThreadView key={threadId} threadId={threadId} onGone={onGone} onOpenThread={onOpenThread} />
  );
}

function NewThreadRoute() {
  const { project, worktree, reuse } = newThreadRoute.useSearch();
  const navigate = useNavigate();
  const onGone = useCallback(() => void navigate({ to: "/", replace: true }), [navigate]);
  const onCreated = useCallback(
    (threadId: string) => {
      rememberNewThreadProject(project);
      void navigate({ to: "/threads/$threadId", params: { threadId }, replace: true });
    },
    [navigate, project],
  );
  const onProjectChange = useCallback(
    (projectId: string, worktree: boolean) => {
      rememberNewThreadProject(projectId);
      void navigate({ to: "/new", search: { project: projectId, worktree }, replace: true });
    },
    [navigate],
  );
  return (
    <NewThreadView
      key={`${project}:${worktree}:${reuse ?? ""}`}
      projectId={project}
      worktree={worktree}
      reuse={reuse}
      onGone={onGone}
      onCreated={onCreated}
      onProjectChange={onProjectChange}
    />
  );
}

const rootRoute = createRootRoute({
  component: App,
  notFoundComponent: () => <Navigate to="/" replace />,
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: HomeRoute,
});

const threadRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/threads/$threadId",
  component: ThreadRoute,
});

// 还没保存的新线程:只有页面里的草稿,第一条消息发出时才创建(见 NewThreadView)
const newThreadRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/new",
  validateSearch: (search: Record<string, unknown>) => ({
    project: typeof search["project"] === "string" ? search["project"] : "",
    worktree: search["worktree"] === true,
    ...(typeof search["reuse"] === "string" && search["reuse"] !== ""
      ? { reuse: search["reuse"] }
      : {}),
  }),
  component: NewThreadRoute,
});

const tokensRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/tokens",
  component: TokensPage,
});

// 按 credits 计费的那一类(Kiro):用量统计的二级页面,同一套界面换了口径
const creditsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/tokens/credits",
  component: CreditsPage,
});

const promptLibraryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/prompts",
  validateSearch: (search: Record<string, unknown>) =>
    typeof search["id"] === "string" && search["id"] !== "" ? { id: search["id"] } : {},
  component: PromptLibraryPage,
});

export const router = createRouter({
  routeTree: rootRoute.addChildren([
    indexRoute,
    threadRoute,
    newThreadRoute,
    tokensRoute,
    creditsRoute,
    promptLibraryRoute,
  ]),
  // 路由里渲染出错:用统一的崩溃页(重试 / 回首页 / 复制详情),不用 TanStack 自带的英文错误页
  defaultErrorComponent: ({ error, reset, info }) => (
    <CrashPage
      error={error}
      componentStack={info?.componentStack ?? null}
      onRetry={reset}
      onHome={() => void router.navigate({ to: "/", replace: true })}
    />
  ),
  defaultOnCatch: (error) => recordGlobalError(error),
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
  interface HistoryState {
    /** 从用量统计页点进 credits 页时带上:那边的"返回"就退回这条历史,而不是再推一条用量统计页。 */
    fromUsage?: boolean;
  }
}
