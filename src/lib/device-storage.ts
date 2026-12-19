// A workbench holds a shared lock until it stops writing. Clearing data takes the exclusive
// lock, so it can drain writes in open tabs and keep new tabs from reading a half-cleared store.
const LOCK = "blinkql-device-storage";
const GENERATION = "blinkql-device-storage-generation";
const RESET_WAIT_MS = 30_000;

let phase: "active" | "clearing" | "peer-clearing" | "suspended" | "resuming" = "active";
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

function holdStorageLock(locks: LockManager, acquired: () => void): Promise<void> {
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return locks.request(LOCK, { mode: "shared" }, () => {
    if (phase === "active" || phase === "resuming") acquired();
    return held;
  });
}

function followPageCache(locks: LockManager, closeDatabase: () => Promise<void>): void {
  let generation: string | null = null;
  let suspended = Promise.resolve();

  window.addEventListener("pagehide", ({ persisted }) => {
    if (!persisted || phase !== "active") return;
    phase = "suspended";
    try {
      // Keep one marker while a document may be cached. A reset deletes it with the other keys.
      const stored = localStorage.getItem(GENERATION);
      generation = stored ?? crypto.randomUUID();
      if (!stored) localStorage.setItem(GENERATION, generation);
    } catch (error) {
      generation = null;
      console.error("Blinkql couldn't record its storage before navigating away.", error);
    }

    // A frozen document cannot answer versionchange or release a lock in response to a message.
    const unlock = release;
    suspended = Promise.allSettled(writes)
      .then(closeDatabase)
      .finally(() => unlock?.());
    void suspended.catch((error: unknown) => {
      console.error("Blinkql couldn't close its database before navigating away.", error);
    });
  });

  window.addEventListener("pageshow", ({ persisted }) => {
    if (!persisted || phase !== "suspended") return;
    phase = "resuming";
    void suspended
      .then(async () => {
        if (phase !== "resuming") return;
        await holdStorageLock(locks, () => {
          if (generation !== null && generation === localStorage.getItem(GENERATION)) {
            phase = "active";
          } else {
            removeBlinkqlKeys(sessionStorage);
            reloadClearedWorkbench();
          }
        });
      })
      .catch((error: unknown) => {
        console.error("Blinkql couldn't verify its storage after navigating back.", error);
        reloadClearedWorkbench();
      });
  });
}

/** Starts the workbench once it is safe to read and write its stores. */
export function openDeviceStorage(start: () => void, closeDatabase: () => Promise<void>): void {
  const locks = navigator.locks;
  if (!locks || typeof BroadcastChannel === "undefined") {
    start();
    return;
  }
  // Listen before requesting the lock. A tab whose shared request is already queued must
  // hear the reset even if its lock has not been granted yet.
  const bus = new BroadcastChannel(LOCK);
  channel = bus;
  bus.onmessage = ({ data }) => {
    if (data !== "clear" || (phase !== "active" && phase !== "resuming")) return;
    void followReset(locks).catch((error: unknown) => {
      console.error("Blinkql couldn't join the device reset.", error);
    });
  };
  let started = false;
  void holdStorageLock(locks, () => {
    started = true;
    followPageCache(locks, closeDatabase);
    start();
  }).catch((error: unknown) => {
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
