import { setImmediate } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearHistoryDatabase } from "./storage";

function stubDeleteDatabase(error: DOMException | null = null) {
  const unregistered = (event: Event) => {
    throw new Error(`No IndexedDB handler registered for ${event.type}`);
  };
  const request = {
    result: undefined,
    error,
    onblocked: unregistered,
    onsuccess: unregistered,
    onerror: unregistered,
  };
  const deleteDatabase = vi.fn(() => request);
  vi.stubGlobal("indexedDB", { deleteDatabase });
  return { deleteDatabase, request };
}

describe("clearHistoryDatabase", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps a blocked deletion pending until the same request succeeds", async () => {
    const { deleteDatabase, request } = stubDeleteDatabase();
    const onBlocked = vi.fn();

    const deletion = clearHistoryDatabase(onBlocked);
    expect(deleteDatabase).toHaveBeenCalledExactlyOnceWith("blinkql");

    request.onblocked(new Event("blocked"));
    expect(onBlocked).toHaveBeenCalledOnce();
    const pending = Symbol("pending");
    await expect(Promise.race([deletion, setImmediate(pending)])).resolves.toBe(pending);

    request.onsuccess(new Event("success"));
    await expect(deletion).resolves.toBeUndefined();
    expect(deleteDatabase).toHaveBeenCalledOnce();
  });

  it("rejects with the browser error when the deletion request fails", async () => {
    const error = new DOMException("IndexedDB deletion failed", "UnknownError");
    const { request } = stubDeleteDatabase(error);
    const onBlocked = vi.fn();

    const deletion = clearHistoryDatabase(onBlocked);
    request.onerror(new Event("error"));

    await expect(deletion).rejects.toBe(error);
    expect(onBlocked).not.toHaveBeenCalled();
  });

  it("can finish clearing when IndexedDB is unavailable", async () => {
    vi.stubGlobal("indexedDB", undefined);
    const onBlocked = vi.fn();

    await expect(clearHistoryDatabase(onBlocked)).resolves.toBeUndefined();
    expect(onBlocked).not.toHaveBeenCalled();
  });
});
