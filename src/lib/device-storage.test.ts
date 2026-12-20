// @vitest-environment node
import { setImmediate } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";

const LOCK = "blinkql-device-storage";
const GENERATION = "blinkql-device-storage-generation";

function deferred() {
  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<void>((complete, fail) => {
    resolve = complete;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function deviceLocks() {
  // Like the manifest tests' promise queue, with concurrent shared holders and an
  // exclusive request as a barrier to later shared requests for this resource.
  let exclusive: Promise<unknown> = Promise.resolve();
  const shared = new Set<Promise<void>>();
  const request = vi.fn(
    (
      name: string,
      { mode = "exclusive", signal }: LockOptions,
      work: (lock: Lock) => void | Promise<void>,
    ) => {
      expect(name).toBe(LOCK);
      const ready = mode === "shared" ? exclusive : Promise.all([exclusive, ...shared]);
      const { promise, resolve, reject } = deferred();
      const abort = () => reject(signal?.reason);
      if (signal?.aborted) abort();
      else signal?.addEventListener("abort", abort, { once: true });

      void ready
        .then(() => {
          signal?.removeEventListener("abort", abort);
          if (!signal?.aborted) return work({ name, mode });
        })
        .then(resolve, reject);

      const released = promise.then(
        () => undefined,
        () => undefined,
      );
      if (mode === "shared") {
        shared.add(released);
        void released.then(() => shared.delete(released));
      } else {
        exclusive = Promise.all([exclusive, released]);
      }
      return promise;
    },
  );
  return { request, query: vi.fn<() => Promise<LockManagerSnapshot>>(async () => ({})) };
}

async function setup() {
  vi.resetModules();
  const locks = deviceLocks();
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  const postMessage = vi.fn();
  const Channel = vi.fn(
    class {
      onmessage: ((event: MessageEvent) => void) | null = null;
      postMessage = postMessage;
      close = vi.fn();

      constructor(name: string) {
        expect(name).toBe(LOCK);
      }
    },
  );
  const values = new Map<string, string>([[GENERATION, "original-generation"]]);
  const local = {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
  const session = {
    "blinkql-query-tabs": "draft query",
    unrelated: "keep",
    removeItem(key: string) {
      Reflect.deleteProperty(this, key);
    },
  };
  const reload = vi.fn();
  const replaceState = vi.fn();
  vi.stubGlobal("navigator", { locks });
  vi.stubGlobal("BroadcastChannel", Channel);
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("localStorage", local);
  vi.stubGlobal("sessionStorage", session);
  vi.stubGlobal("location", { pathname: "/app/", search: "?theme=dark", hash: "#share", reload });
  vi.stubGlobal("history", { state: null, replaceState });

  const device = await import("./device-storage");
  const start = vi.fn();
  const closeDatabase = vi.fn(async () => {});
  const setPeerPaused = vi.fn<(paused: boolean) => void>();
  return {
    device,
    locks,
    deadline,
    timeout,
    postMessage,
    local,
    session,
    reload,
    replaceState,
    start,
    closeDatabase,
    setPeerPaused,
    open: () => device.openDeviceStorage(start, closeDatabase, setPeerPaused),
    receiveClear: (data: unknown = "clear") => {
      const [channel] = Channel.mock.instances;
      if (!channel?.onmessage) throw new Error("Expected the workbench to listen for peer resets.");
      channel.onmessage(new MessageEvent("message", { data }));
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("device storage coordination", () => {
  it("starts without coordination when browser locks are unavailable", async () => {
    const { device, start, closeDatabase, setPeerPaused } = await setup();
    vi.stubGlobal("navigator", {});
    device.openDeviceStorage(start, closeDatabase, setPeerPaused);

    expect(start).toHaveBeenCalledOnce();
    await expect(device.withDeviceStorageReset(async () => {})).rejects.toThrow(
      "couldn't coordinate access",
    );
  });

  it("ignores unrelated and repeated messages and rejects resets while a peer is clearing", async () => {
    const { device, open, receiveClear, closeDatabase, setPeerPaused } = await setup();
    open();
    await setImmediate();
    receiveClear("other");
    expect(closeDatabase).not.toHaveBeenCalled();

    const finishClose = deferred();
    closeDatabase.mockReturnValueOnce(finishClose.promise);
    receiveClear();
    receiveClear();
    await expect(device.withDeviceStorageReset(async () => {})).rejects.toThrow(
      "waiting for access",
    );
    expect(setPeerPaused).toHaveBeenCalledExactlyOnceWith(true);
    expect(closeDatabase).toHaveBeenCalledOnce();
    finishClose.resolve();
    await setImmediate();
    expect(setPeerPaused).toHaveBeenLastCalledWith(false);
  });

  it("accepts a missing marker after the initial marker could not be read", async () => {
    const { device, local, open, receiveClear, setPeerPaused } = await setup();
    const denied = new DOMException("Marker read denied", "SecurityError");
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    local.getItem.mockImplementationOnce(() => {
      throw denied;
    });
    open();
    await setImmediate();
    expect(report).toHaveBeenCalledWith("Blinkql couldn't read its storage generation.", denied);

    local.getItem.mockReturnValueOnce(null);
    receiveClear();
    await setImmediate();
    expect(setPeerPaused).toHaveBeenLastCalledWith(false);
    expect(device.isDeviceStoragePaused()).toBe(false);
  });

  it("blocks writes when a previously known marker disappears", async () => {
    const { device, local, open, receiveClear, reload } = await setup();
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    open();
    await setImmediate();
    local.getItem.mockReturnValue(null);
    receiveClear();
    await setImmediate();

    expect(report).toHaveBeenCalledWith(
      "Blinkql couldn't coordinate browser storage.",
      expect.objectContaining({ message: "Blinkql couldn't verify its storage generation." }),
    );
    const write = vi.fn();
    await device.writeDeviceStorage(write);
    expect(write).not.toHaveBeenCalled();
    expect(device.isDeviceStoragePaused()).toBe(true);
    expect(reload).not.toHaveBeenCalled();
  });

  it("drains and resumes storage when returning from the page cache", async () => {
    const { device, open, start, closeDatabase, setPeerPaused } = await setup();
    open();
    await setImmediate();
    const pageEvent = (type: string, persisted: boolean) => {
      const event = new Event(type);
      Object.defineProperty(event, "persisted", { value: persisted });
      window.dispatchEvent(event);
    };
    pageEvent("pagehide", false);
    expect(closeDatabase).not.toHaveBeenCalled();
    pageEvent("pagehide", true);
    const write = vi.fn();
    const writing = device.writeDeviceStorage(write);
    await setImmediate();
    expect(closeDatabase).toHaveBeenCalledOnce();
    expect(write).not.toHaveBeenCalled();
    pageEvent("pageshow", true);
    await writing;
    expect(start).toHaveBeenCalledOnce();
    expect(setPeerPaused).toHaveBeenLastCalledWith(false);
    expect(write).toHaveBeenCalledOnce();
  });

  it("reloads without changing history when there is no share fragment", async () => {
    const { device, reload, replaceState } = await setup();
    vi.stubGlobal("location", { hash: "", reload });
    device.reloadClearedWorkbench();
    expect(replaceState).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledOnce();
  });

  it("waits for an earlier exclusive reset before starting or writing", async () => {
    const { device, locks, open, start } = await setup();
    const finishReset = deferred();
    const resetting = locks.request(LOCK, { mode: "exclusive" }, () => finishReset.promise);
    open();
    const write = vi.fn();
    const writing = device.writeDeviceStorage(write);

    await setImmediate();
    expect(locks.request).toHaveBeenLastCalledWith(LOCK, { mode: "shared" }, expect.any(Function));
    expect(device.isDeviceStoragePaused()).toBe(true);
    expect(start).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();

    finishReset.resolve();
    await Promise.all([resetting, writing]);
    expect(start).toHaveBeenCalledOnce();
    expect(start).toHaveBeenCalledBefore(write);
    expect(write).toHaveBeenCalledOnce();
  });

  it("drains writes and closes the database before marking and clearing the stores", async () => {
    const { device, locks, deadline, postMessage, local, open, closeDatabase } = await setup();
    open();
    await setImmediate();
    const finishWrite = deferred();
    const finishClose = deferred();
    closeDatabase.mockReturnValueOnce(finishClose.promise);
    const writing = device.writeDeviceStorage(() => finishWrite.promise);
    const clear = vi.fn(async () => {
      expect(local.getItem(GENERATION)).toEqual(expect.any(String));
      expect(local.getItem(GENERATION)).not.toBe("original-generation");
    });
    const resetting = device.withDeviceStorageReset(clear);
    const deferredWrite = vi.fn();
    const waiting = device.writeDeviceStorage(deferredWrite);

    await setImmediate();
    expect(locks.request).toHaveBeenLastCalledWith(
      LOCK,
      { signal: deadline.signal },
      expect.any(Function),
    );
    expect(locks.query.mock.invocationCallOrder[0]).toBeGreaterThan(
      Math.max(...locks.request.mock.invocationCallOrder),
    );
    expect(postMessage).toHaveBeenCalledExactlyOnceWith("clear");
    expect(closeDatabase).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    expect(local.getItem(GENERATION)).toBe("original-generation");

    finishWrite.resolve();
    await writing;
    await setImmediate();
    expect(closeDatabase).toHaveBeenCalledOnce();
    expect(clear).not.toHaveBeenCalled();

    finishClose.resolve();
    await Promise.all([resetting, waiting]);
    expect(clear).toHaveBeenCalledOnce();
    expect(deferredWrite).not.toHaveBeenCalled();
  });

  it("leaves storage intact until a non-participating editor closes", async () => {
    const { device, locks, local, open } = await setup();
    open();
    await setImmediate();
    const snapshot = { name: "blinkql-tabs:older-editor", clientId: "legacy" };
    locks.query.mockResolvedValueOnce({}).mockResolvedValueOnce({ held: [snapshot] });
    const clear = vi.fn(async () => {});

    await expect(device.withDeviceStorageReset(clear)).rejects.toThrow("Close any other Blinkql");
    expect(local.getItem(GENERATION)).toBe("original-generation");
    expect(clear).not.toHaveBeenCalled();
    await setImmediate();

    const cooperating = { name: LOCK, clientId: snapshot.clientId };
    locks.query.mockResolvedValueOnce({ held: [cooperating] });
    locks.query.mockResolvedValueOnce({ held: [snapshot] });
    await device.withDeviceStorageReset(clear);
    expect(clear).toHaveBeenCalledOnce();
  });

  it("keeps queued writes when a peer holding shared access causes the reset to time out", async () => {
    const { device, locks, deadline, timeout, local, open, reload } = await setup();
    const releasePeer = deferred();
    const peer = vi.fn(() => releasePeer.promise);
    const holding = locks.request(LOCK, { mode: "shared" }, peer);
    open();
    await setImmediate();
    expect(peer).toHaveBeenCalledOnce();
    expect(device.isDeviceStoragePaused()).toBe(false);

    const clear = vi.fn(async () => {});
    const resetting = device.withDeviceStorageReset(clear);
    const save = vi.fn(() => local.setItem("blinkql-query", "saved draft"));
    const saving = device.writeDeviceStorage(save);
    await setImmediate();
    expect(timeout).toHaveBeenCalledExactlyOnceWith(30_000);
    expect(save).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();

    const expired = new DOMException("Deadline elapsed", "TimeoutError");
    deadline.abort(expired);
    await expect(resetting).rejects.toMatchObject({
      message: "Close any other Blinkql tabs or windows and try again.",
      cause: expired,
    });
    await saving;
    releasePeer.resolve();
    await holding;
    await setImmediate();
    expect(local.getItem("blinkql-query")).toBe("saved draft");
    expect(local.getItem(GENERATION)).toBe("original-generation");
    expect(clear).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it("preserves a workbench's queued writes when a peer's reset rejects before marking", async () => {
    const { device, locks, local, open, reload, closeDatabase, receiveClear, setPeerPaused } =
      await setup();
    open();
    await setImmediate();
    setPeerPaused.mockImplementation((paused) => {
      if (paused) expect(device.isDeviceStoragePaused()).toBe(false);
    });
    const failure = new DOMException("Marker write denied", "QuotaExceededError");
    const resetting = locks.request(LOCK, {}, () => Promise.reject(failure));
    receiveClear();
    const save = vi.fn(() => local.setItem("blinkql-query", "saved draft"));
    const saving = device.writeDeviceStorage(save);

    expect(save).not.toHaveBeenCalled();
    await expect(resetting).rejects.toBe(failure);
    await saving;
    expect(setPeerPaused).toHaveBeenNthCalledWith(1, true);
    expect(setPeerPaused).toHaveBeenCalledBefore(closeDatabase);
    expect(setPeerPaused).toHaveBeenNthCalledWith(2, false);
    expect(local.getItem("blinkql-query")).toBe("saved draft");
    expect(local.getItem(GENERATION)).toBe("original-generation");
    expect(reload).not.toHaveBeenCalled();
  });

  it("verifies the generation again before allowing writes after an unreadable marker", async () => {
    const { device, local, open, receiveClear } = await setup();
    open();
    await setImmediate();
    const denied = new DOMException("Marker read denied", "SecurityError");
    const report = vi.spyOn(console, "error").mockImplementationOnce(() => {});
    local.getItem.mockImplementationOnce(() => {
      throw denied;
    });
    receiveClear();
    const unverified = vi.fn();
    await device.writeDeviceStorage(unverified);

    expect(report).toHaveBeenCalledExactlyOnceWith(
      "Blinkql couldn't coordinate browser storage.",
      denied,
    );
    expect(unverified).not.toHaveBeenCalled();
    expect(device.isDeviceStoragePaused()).toBe(true);

    local.getItem.mockClear();
    const save = vi.fn();
    await device.writeDeviceStorage(save);
    expect(local.getItem).toHaveBeenCalledExactlyOnceWith(GENERATION);
    expect(local.getItem).toHaveBeenCalledBefore(save);
    expect(save).toHaveBeenCalledOnce();
    expect(device.isDeviceStoragePaused()).toBe(false);
  });

  it("drops a stale workbench's writes and reloads after a peer changes the generation", async () => {
    const { device, locks, local, session, open, reload, replaceState, receiveClear } =
      await setup();
    open();
    await setImmediate();
    const resetting = locks.request(LOCK, {}, () => local.setItem(GENERATION, "peer-generation"));
    receiveClear();
    const write = vi.fn();
    await Promise.all([resetting, device.writeDeviceStorage(write)]);

    expect(write).not.toHaveBeenCalled();
    expect(device.isDeviceStoragePaused()).toBe(true);
    expect(session).not.toHaveProperty("blinkql-query-tabs");
    expect(session.unrelated).toBe("keep");
    expect(replaceState).toHaveBeenCalledExactlyOnceWith(null, "", "/app/?theme=dark");
    expect(replaceState).toHaveBeenCalledBefore(reload);
    expect(reload).toHaveBeenCalledOnce();
  });
});
