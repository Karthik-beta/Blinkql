// A workbench holds a shared lock until it stops writing. Clearing data takes the exclusive
// lock, so it can drain writes in open tabs and keep new tabs from reading a half-cleared store.
const LOCK = "blinkql-device-storage";
const RESET_WAIT_MS = 30_000;

let phase: "active" | "clearing" | "peer-clearing" = "active";
let channel: BroadcastChannel | undefined;
let release: (() => void) | undefined;
const writes = new Set<Promise<void>>();

/** True from the start of a reset until this document is replaced. */
export function isDeviceStoragePaused(): boolean {
  return phase !== "active";
}

/** Lets in-flight writes finish before clearing and drops new writes from the old workbench. */
export async function writeDeviceStorage(write: () => Promise<void>): Promise<void> {
  if (isDeviceStoragePaused()) return;
  const pending = write();
  writes.add(pending);
  try {
    await pending;
  } finally {
    writes.delete(pending);
  }
}

/** Removes Blinkql's keys from local or session storage. */
export function removeBlinkqlKeys(storage: Storage): void {
  for (const key of Object.keys(storage)) {
    if (key.startsWith("blinkql-")) storage.removeItem(key);
  }
}

/** Reopens the workbench with a new engine and without a share fragment to import. */
export function reloadClearedWorkbench(): void {
  if (location.hash) history.replaceState(history.state, "", location.pathname + location.search);
  location.reload();
}

async function followReset(locks: LockManager): Promise<void> {
  phase = "peer-clearing";
  await Promise.allSettled(writes);
  // Session storage belongs to this tab, including its query tab set's identifier.
  removeBlinkqlKeys(sessionStorage);
  release?.();
  await locks.request(LOCK, { mode: "shared" }, reloadClearedWorkbench);
}

/** Starts the workbench once it is safe to read and write its stores. */
export function openDeviceStorage(start: () => void): void {
  const locks = navigator.locks;
  if (!locks || typeof BroadcastChannel === "undefined") {
    start();
    return;
  }
  // Listen before requesting the lock. A tab whose shared request is already queued must
  // hear the reset even if its lock has not been granted yet.
  const bus = new BroadcastChannel(LOCK);
  channel = bus;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  bus.onmessage = ({ data }) => {
    if (data !== "clear" || isDeviceStoragePaused()) return;
    void followReset(locks).catch((error: unknown) => {
      console.error("Blinkql couldn't join the device reset.", error);
    });
  };
  let started = false;
  void locks
    .request(LOCK, { mode: "shared" }, () => {
      if (!isDeviceStoragePaused()) {
        started = true;
        start();
      }
      return held;
    })
    .catch((error: unknown) => {
      console.error("Blinkql couldn't coordinate browser storage.", error);
      bus.close();
      channel = undefined;
      if (!started && !isDeviceStoragePaused()) start();
    });
}

/** Stops this page and its peers from writing, then clears data with exclusive access. */
export async function withDeviceStorageReset(clear: () => Promise<void>): Promise<void> {
  const bus = channel;
  if (!bus) throw new Error("This browser couldn't coordinate access to Blinkql's storage.");
  if (phase === "peer-clearing") throw new Error("Another Blinkql tab is already clearing data.");
  phase = "clearing";

  const locks = navigator.locks;
  const signal = AbortSignal.timeout(RESET_WAIT_MS);
  try {
    await Promise.all([
      locks.request(LOCK, { signal }, clear),
      // The snapshot is queued behind the exclusive request. This puts both new tabs and
      // peers waiting to reload behind the clear before any tab receives the message.
      locks.query().then(async () => {
        if (!signal.aborted) bus.postMessage("clear");
        await Promise.allSettled(writes);
        release?.();
      }),
    ]);
  } catch (error) {
    if (signal.aborted && error === signal.reason) {
      throw new Error("Close any other Blinkql tabs or windows and try again.", { cause: error });
    }
    throw error;
  }
}
