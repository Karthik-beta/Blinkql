import { clearStoredDatasets } from "@/features/catalog/stored-datasets";
import { resetTabs } from "@/features/editor/tabs";
import { clearHistoryDatabase } from "@/features/history/storage";
import {
  reloadClearedWorkbench,
  removeBlinkqlKeys,
  withDeviceStorageReset,
} from "@/lib/device-storage";

export async function clearDeviceData(): Promise<void> {
  await withDeviceStorageReset(async () => {
    try {
      await clearStoredDatasets();
    } catch (error) {
      throw new Error("The browser couldn't remove Blinkql's stored file copies.", {
        cause: error,
      });
    }
    await clearHistoryDatabase();
    removeBlinkqlKeys(localStorage);
    removeBlinkqlKeys(sessionStorage);
    resetTabs();
  });
  reloadClearedWorkbench();
}
