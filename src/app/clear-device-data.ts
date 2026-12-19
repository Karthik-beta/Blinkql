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
    // Each store can be cleared independently. Report every failure before offering a retry.
    const cleared = await Promise.allSettled([
      clearStoredDatasets().catch((cause: unknown) => {
        throw new Error("The browser couldn't remove Blinkql's stored file copies.", { cause });
      }),
      clearHistoryDatabase(onBlocked),
      Promise.resolve().then(() => {
        clearDeviceLocalStorage();
        resetTabs();
      }),
      Promise.resolve().then(clearDeviceSessionStorage),
    ]);
    const errors: unknown[] = cleared.flatMap((result) =>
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
