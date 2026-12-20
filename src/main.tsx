import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/app/App";
import { loadTabs, saveNow } from "@/features/editor/tabs";
import { closeHistoryDatabase } from "@/features/history/storage";
import { openDeviceStorage } from "@/lib/device-storage";
import "./index.css";

const root = document.getElementById("root");
if (!root) throw new Error("Root element #root not found");

const peerPause = document.querySelector<HTMLDialogElement>("#peer-storage-pause");
if (!peerPause) throw new Error("Peer storage dialog not found");
peerPause.addEventListener("cancel", (event) => event.preventDefault());
peerPause.addEventListener("keydown", (event) => event.stopPropagation());

openDeviceStorage(
  () => {
    void loadTabs().then(() => {
      createRoot(root).render(
        <StrictMode>
          <App />
        </StrictMode>,
      );
    });
  },
  closeHistoryDatabase,
  (paused) => {
    if (paused) {
      saveNow();
      peerPause.showModal();
    } else {
      peerPause.close();
    }
  },
);
