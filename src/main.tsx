import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/app/App";
import { loadTabs } from "@/features/editor/tabs";
import { closeHistoryDatabase } from "@/features/history/storage";
import { openDeviceStorage } from "@/lib/device-storage";
import "./index.css";

const root = document.getElementById("root");
if (!root) throw new Error("Root element #root not found");

openDeviceStorage(() => {
  void loadTabs().then(() => {
    createRoot(root).render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
  });
}, closeHistoryDatabase);
