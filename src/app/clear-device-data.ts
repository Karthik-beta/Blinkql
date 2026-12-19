import { clearStoredDatasets } from "@/features/catalog/stored-datasets";
import { resetTabs } from "@/features/editor/tabs";
import { clearHistoryDatabase } from "@/features/history/storage";
import {
  clearDeviceLocalStorage,
  clearDeviceSessionStorage,
  reloadClearedWorkbench,
  withDeviceStorageReset,
} from "@/lib/device-storage";

export async function clearDeviceData(onBlocked: () => void): Promise<void> {
  await withDeviceStorageReset(async () => {
    // Older workbenches can still save files and tabs while their database connections
    // block deletion. Wait for deletion to settle, then attempt every remaining store.
    const [history] = await Promise.allSettled([clearHistoryDatabase(onBlocked)]);
    const [files, local, session] = await Promise.allSettled([
      clearStoredDatasets().catch((cause: unknown) => {
        throw new Error("The browser couldn't remove Blinkql's stored file copies.", { cause });
      }),
      Promise.resolve().then(() => {
        clearDeviceLocalStorage();
        resetTabs();
      }),
      Promise.resolve().then(clearDeviceSessionStorage),
    ]);
    const errors: unknown[] = [files, history, local, session].flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (errors.length > 0) {
      const messages = errors.map((error) =>
        error instanceof Error ? error.message : String(error),
      );
      throw new AggregateError(errors, messages.join(" "));
    }
  });
  reloadClearedWorkbench();
}
