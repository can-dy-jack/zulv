import {
  createRootRoute,
  createRoute,
  createRouter,
  Navigate,
  useNavigate,
} from "@tanstack/react-router";
import { useCallback } from "react";
import { App } from "./App.tsx";
import { HomeEmpty } from "./new-thread/HomeEmpty.tsx";
import { NewThreadView } from "./new-thread/NewThreadView.tsx";
import { TokensPage } from "./usage/TokensPage.tsx";
import { ThreadView } from "./thread/ThreadView.tsx";

function ThreadRoute() {
  const { threadId } = threadRoute.useParams();
  const navigate = useNavigate();
  const onGone = useCallback(() => void navigate({ to: "/", replace: true }), [navigate]);
  return <ThreadView key={threadId} threadId={threadId} onGone={onGone} />;
}

function NewThreadRoute() {
  const { project, worktree } = newThreadRoute.useSearch();
  const navigate = useNavigate();
  const onGone = useCallback(() => void navigate({ to: "/", replace: true }), [navigate]);
  const onCreated = useCallback(
    (threadId: string) =>
      void navigate({ to: "/threads/$threadId", params: { threadId }, replace: true }),
    [navigate],
  );
  const onProjectChange = useCallback(
    (projectId: string, worktree: boolean) =>
      void navigate({ to: "/new", search: { project: projectId, worktree }, replace: true }),
    [navigate],
  );
  return (
    <NewThreadView
      key={`${project}:${worktree}`}
      projectId={project}
      worktree={worktree}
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
  component: HomeEmpty,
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
  }),
  component: NewThreadRoute,
});

const tokensRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/tokens",
  component: TokensPage,
});

export const router = createRouter({
  routeTree: rootRoute.addChildren([indexRoute, threadRoute, newThreadRoute, tokensRoute]),
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
