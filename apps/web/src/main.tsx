import "@fontsource-variable/inter";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./i18n/index.ts";
import { preloadMarkdown } from "./markdown/RichText.tsx";
import { router } from "./router.tsx";
import "./theme/index.ts";
import "./theme/base.css";
import "./styles.css";
import { MotionProvider } from "./ui/Motion.tsx";
import { TooltipProvider } from "./ui/Tooltip.tsx";

const container = document.getElementById("zulv");
if (container === null) {
  throw new Error("missing #zulv root element");
}

createRoot(container).render(
  <StrictMode>
    <MotionProvider>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </MotionProvider>
  </StrictMode>,
);

// 首屏渲染之后马上预取 Markdown 渲染器,打开第一个对话时就不用等它加载
preloadMarkdown();
