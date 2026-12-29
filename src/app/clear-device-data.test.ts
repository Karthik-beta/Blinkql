import { setImmediate } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearDeviceData } from "./clear-device-data";

const mocks = vi.hoisted(() => ({
  clearStoredDatasets: vi.fn(async () => {}),
  clearHistoryDatabase: vi.fn<(onBlocked: () => void) => Promise<void>>(async () => {}),
  clearDeviceLocalStorage: vi.fn(),
  resetTabs: vi.fn(),
  clearDeviceSessionStorage: vi.fn(),
  reloadClearedWorkbench: vi.fn(),
}));

vi.mock("@/features/catalog/stored-datasets", () => ({
  clearStoredDatasets: mocks.clearStoredDatasets,
}));
vi.mock("@/features/editor/tabs", () => ({ resetTabs: mocks.resetTabs }));
vi.mock("@/features/history/storage", () => ({ clearHistoryDatabase: mocks.clearHistoryDatabase }));
vi.mock("@/lib/device-storage", () => ({
  clearDeviceLocalStorage: mocks.clearDeviceLocalStorage,
  clearDeviceSessionStorage: mocks.clearDeviceSessionStorage,
  reloadClearedWorkbench: mocks.reloadClearedWorkbench,
  withDeviceStorageReset: async (clear: () => Promise<void>) => clear(),
}));

describe("clearDeviceData", () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it("waits for blocked history deletion before clearing the other stores and reloading", async () => {
    let finishHistory!: () => void;
    mocks.clearHistoryDatabase.mockImplementationOnce((onBlocked) => {
      onBlocked();
      return new Promise<void>((resolve) => {
        finishHistory = resolve;
      });
    });
    const onBlocked = vi.fn();

    const reset = clearDeviceData(onBlocked);
    await setImmediate();

    expect(mocks.clearHistoryDatabase).toHaveBeenCalledExactlyOnceWith(onBlocked);
    expect(onBlocked).toHaveBeenCalledOnce();
    expect(mocks.clearStoredDatasets).not.toHaveBeenCalled();
    expect(mocks.clearDeviceLocalStorage).not.toHaveBeenCalled();
    expect(mocks.resetTabs).not.toHaveBeenCalled();
    expect(mocks.clearDeviceSessionStorage).not.toHaveBeenCalled();
    expect(mocks.reloadClearedWorkbench).not.toHaveBeenCalled();

    finishHistory();
    await reset;
    expect(mocks.clearStoredDatasets).toHaveBeenCalledOnce();
    expect(mocks.clearDeviceLocalStorage).toHaveBeenCalledOnce();
    expect(mocks.resetTabs).toHaveBeenCalledOnce();
    expect(mocks.clearDeviceSessionStorage).toHaveBeenCalledOnce();
    expect(mocks.reloadClearedWorkbench).toHaveBeenCalledOnce();
  });

  it("attempts the other stores after a history failure and reports all failures", async () => {
    const historyError = new DOMException("History deletion failed", "UnknownError");
    const filesError = new DOMException("File storage is unavailable", "UnknownError");
    const localError = new DOMException("Local storage is unavailable", "SecurityError");
    mocks.clearHistoryDatabase.mockRejectedValueOnce(historyError);
    mocks.clearStoredDatasets.mockRejectedValueOnce(filesError);
    mocks.clearDeviceLocalStorage.mockImplementationOnce(() => {
      throw localError;
    });

    const reset = clearDeviceData(vi.fn());
    await expect(reset).rejects.toBeInstanceOf(AggregateError);
    await expect(reset).rejects.toMatchObject({
      message: expect.stringMatching(
        /The browser couldn't remove Blinkql's stored file copies\..*History deletion failed.*Local storage is unavailable/,
      ),
      errors: [expect.objectContaining({ cause: filesError }), historyError, localError],
    });
    expect(mocks.clearHistoryDatabase).toHaveBeenCalledOnce();
    expect(mocks.clearDeviceSessionStorage).toHaveBeenCalledOnce();
    expect(mocks.reloadClearedWorkbench).not.toHaveBeenCalled();
  });
});
