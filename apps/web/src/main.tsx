import "@fontsource-variable/inter";
import { TRAY_ROUTE } from "@zulv/shared/tray";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./i18n/index.ts";
import { CrashPage } from "./errors/CrashScreen.tsx";
import { installGlobalErrorTrap } from "./errors/crash.ts";
import { ErrorBoundary } from "./errors/ErrorBoundary.tsx";
import { preloadMarkdown } from "./markdown/RichText.tsx";
import { router } from "./router.tsx";
import "./theme/index.ts";
import "./theme/base.css";
import "./theme/inkWash.css";
import "./styles.css";
import { MotionProvider } from "./ui/Motion.tsx";
import { TooltipProvider } from "./ui/Tooltip.tsx";
import { TrayQuotaApp } from "./usage/TrayQuotaApp.tsx";

const container = document.getElementById("zulv");
if (container === null) {
  throw new Error("missing #zulv root element");
}

installGlobalErrorTrap();

const isTrayPopover = window.location.pathname === TRAY_ROUTE;

// 最外层兜底:路由、Provider 之外的渲染错误也有个能点的界面,而不是白屏
createRoot(container).render(
  <StrictMode>
    <ErrorBoundary
      fallback={({ error, componentStack, reset }) => (
        <CrashPage error={error} componentStack={componentStack} onRetry={reset} />
      )}
    >
      <MotionProvider>
        <TooltipProvider>
          {isTrayPopover ? <TrayQuotaApp /> : <RouterProvider router={router} />}
        </TooltipProvider>
      </MotionProvider>
    </ErrorBoundary>
  </StrictMode>,
);

// 首屏渲染之后马上预取 Markdown 渲染器,打开第一个对话时就不用等它加载(菜单栏浮层不需要)
if (!isTrayPopover) preloadMarkdown();
