import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./theme/index.ts";
import "./theme/base.css";
import "./styles.css";

const container = document.getElementById("zulv");
if (container === null) {
  throw new Error("missing #zulv root element");
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
