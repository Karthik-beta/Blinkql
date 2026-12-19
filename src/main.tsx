import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/app/App";
import { loadTabs } from "@/features/editor/tabs";
import "./index.css";

const root = document.getElementById("root");
if (!root) throw new Error("Root element #root not found");

void loadTabs().then(() => {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
