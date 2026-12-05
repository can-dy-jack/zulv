import {
  createRootRoute,
  createRoute,
  createRouter,
  Navigate,
  useNavigate,
} from "@tanstack/react-router";
import { useCallback } from "react";
import { App } from "./App.tsx";
import { ThreadView } from "./ThreadView.tsx";

function EmptyThread() {
  return (
    <main className="thread">
      <div className="toolbar-spacer" />
      <div className="empty">选择或新建一个线程</div>
    </main>
  );
}

function ThreadRoute() {
  const { threadId } = threadRoute.useParams();
  const navigate = useNavigate();
  const onGone = useCallback(() => void navigate({ to: "/", replace: true }), [navigate]);
  return <ThreadView key={threadId} threadId={threadId} onGone={onGone} />;
}

const rootRoute = createRootRoute({
  component: App,
  notFoundComponent: () => <Navigate to="/" replace />,
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: EmptyThread,
});

const threadRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/threads/$threadId",
  component: ThreadRoute,
});

export const router = createRouter({
  routeTree: rootRoute.addChildren([indexRoute, threadRoute]),
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
