import "@fontsource-variable/inter";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./i18n/index.ts";
import { router } from "./router.tsx";
import "./theme/index.ts";
import "./theme/base.css";
import "./styles.css";
import { MotionProvider } from "./ui/Motion.tsx";

const container = document.getElementById("zulv");
if (container === null) {
  throw new Error("missing #zulv root element");
}

createRoot(container).render(
  <StrictMode>
    <MotionProvider>
      <RouterProvider router={router} />
    </MotionProvider>
  </StrictMode>,
);
