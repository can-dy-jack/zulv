import {
  createRootRoute,
  createRoute,
  createRouter,
  Navigate,
  useNavigate,
} from "@tanstack/react-router";
import { useCallback } from "react";
import { App } from "./App.tsx";
import { HomeEmpty } from "./HomeEmpty.tsx";
import { ThreadView } from "./ThreadView.tsx";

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
  component: HomeEmpty,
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
