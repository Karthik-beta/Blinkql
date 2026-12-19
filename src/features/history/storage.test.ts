import { setImmediate } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearHistoryDatabase, closeHistoryDatabase, indexedDbStore } from "./storage";

function unregistered(event: Event): void {
  throw new Error(`No IndexedDB handler registered for ${event.type}`);
}

function stubRequest<T>(result: T, error: DOMException | null = null) {
  return {
    result,
    error,
    onsuccess: unregistered,
    onerror: unregistered,
  };
}

function stubDeleteDatabase(error: DOMException | null = null) {
  const request = { ...stubRequest(undefined, error), onblocked: unregistered };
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

function stubConnection() {
  const database = {
    close: vi.fn(),
    createObjectStore: vi.fn(),
    objectStoreNames: { contains: () => false },
    onversionchange: unregistered,
    transaction: vi.fn(),
  };
  return { ...stubRequest(database), onupgradeneeded: unregistered };
}

async function connectStore() {
  const request = stubConnection();
  const open = vi.fn().mockReturnValueOnce(request);
  vi.stubGlobal("indexedDB", { open });

  const opening = indexedDbStore();
  request.onsuccess(new Event("success"));
  return { database: request.result, open, store: await opening };
}

describe("indexedDbStore", () => {
  afterEach(async () => {
    vi.unstubAllGlobals();
    await closeHistoryDatabase();
  });

  it("retries a failed open and initializes the stores when the database is created", async () => {
    const error = new DOMException("Could not open history", "UnknownError");
    const failed = stubRequest(undefined, error);
    const retry = stubConnection();
    const open = vi.fn().mockReturnValueOnce(failed).mockReturnValueOnce(retry);
    vi.stubGlobal("indexedDB", { open });

    const opening = indexedDbStore();
    const rejected = expect(opening).rejects.toBe(error);
    failed.onerror(new Event("error"));
    await rejected;

    const retrying = indexedDbStore();
    retry.onupgradeneeded(new Event("upgradeneeded"));
    retry.onsuccess(new Event("success"));
    await retrying;
    expect(open.mock.calls).toEqual([
      ["blinkql", 1],
      ["blinkql", 1],
    ]);
    expect(retry.result.createObjectStore.mock.calls).toEqual([
      ["history", { keyPath: "id" }],
      ["saved", { keyPath: "id" }],
      ["settings", { keyPath: "id" }],
    ]);
  });

  it("keeps a write pending until its transaction commits", async () => {
    const { database, store } = await connectStore();
    const put = vi.fn();
    const transaction = { objectStore: () => ({ put }), oncomplete: unregistered };
    database.transaction.mockReturnValueOnce(transaction);

    const entry = { id: "query-1" };
    const writing = store.put("history", entry);
    const pending = Symbol("pending");
    await expect(Promise.race([writing, setImmediate(pending)])).resolves.toBe(pending);
    expect(database.transaction).toHaveBeenCalledExactlyOnceWith("history", "readwrite");
    expect(put).toHaveBeenCalledExactlyOnceWith(entry);

    transaction.oncomplete(new Event("complete"));
    await expect(writing).resolves.toBeUndefined();
  });

  it("rejects a batch deletion with the transaction error if it aborts", async () => {
    const { database, store } = await connectStore();
    const remove = vi.fn();
    const error = new DOMException("Could not delete history", "UnknownError");
    const transaction = { objectStore: () => ({ delete: remove }), onabort: unregistered, error };
    database.transaction.mockReturnValueOnce(transaction);

    const deleting = store.delete("history", ["query-1", "query-2"]);
    await setImmediate();
    expect(database.transaction).toHaveBeenCalledExactlyOnceWith("history", "readwrite");
    expect(remove.mock.calls).toEqual([["query-1"], ["query-2"]]);

    const rejected = expect(deleting).rejects.toBe(error);
    transaction.onabort(new Event("abort"));
    await rejected;
  });

  it.each([
    { reason: "page-cache suspension", close: closeHistoryDatabase },
    {
      reason: "a version change",
      close: (database: ReturnType<typeof stubConnection>["result"]) =>
        database.onversionchange(new Event("versionchange")),
    },
  ])("reopens an existing store after $reason", async ({ close }) => {
    const { database, open, store } = await connectStore();
    await close(database);
    expect(database.close).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledExactlyOnceWith("blinkql", 1);

    const reopened = stubConnection();
    const entries = [{ id: "query-1" }];
    const reading = stubRequest(entries);
    reopened.result.transaction.mockReturnValueOnce({
      objectStore: () => ({ getAll: () => reading }),
    });
    open.mockReturnValueOnce(reopened);

    const loading = store.getAll("history");
    reopened.onsuccess(new Event("success"));
    await setImmediate();
    reading.onsuccess(new Event("success"));
    await expect(loading).resolves.toEqual(entries);
    expect(open).toHaveBeenCalledTimes(2);
    expect(reopened.result.transaction).toHaveBeenCalledExactlyOnceWith("history");
  });
});
