// A workbench holds a shared lock until it stops writing. Clearing data takes the exclusive
// lock, so it can drain writes in open tabs and keep new tabs from reading a half-cleared store.
const LOCK = "blinkql-device-storage";
export const TAB_SNAPSHOT_PREFIX = "blinkql-tabs:";
const GENERATION = "blinkql-device-storage-generation";
const RESET_WAIT_MS = 30_000;

type Phase =
  | "active"
  | "clearing"
  | "peer-clearing"
  | "suspended"
  | "resuming"
  | "unverified"
  | "stale";

let phase: Phase = "active";
let coordinator:
  | { bus: BroadcastChannel; drain: () => Promise<void>; resume: () => Promise<void> }
  | undefined;
let release: (() => void) | undefined;
let writesResumed: Promise<boolean> | undefined;
let finishWrites: ((keep: boolean) => void) | undefined;
const writes = new Set<Promise<void>>();

/** True while this workbench is waiting for storage access or has been cleared. */
export function isDeviceStoragePaused(): boolean {
  return phase !== "active";
}

function pause(next: Phase): void {
  phase = next;
  writesResumed ??= new Promise<boolean>((resolve) => {
    finishWrites = resolve;
  });
}

function finishPause(next: "active" | "unverified" | "stale"): void {
  phase = next;
  finishWrites?.(next === "active");
  writesResumed = undefined;
  finishWrites = undefined;
}

/** Waits for storage access and drops writes from a workbench whose data was cleared. */
export async function writeDeviceStorage(write: () => void | Promise<void>): Promise<void> {
  if (phase === "unverified") void coordinator?.resume();
  while (isDeviceStoragePaused()) {
    if (!(await writesResumed)) return;
  }
  const pending = Promise.resolve(write());
  writes.add(pending);
  try {
    await pending;
  } finally {
    writes.delete(pending);
  }
}

function removeBlinkqlKeys(storage: Storage, preserve?: string): void {
  for (const key of Object.keys(storage)) {
    if (key.startsWith("blinkql-") && key !== preserve) storage.removeItem(key);
  }
}

export function clearDeviceLocalStorage(): void {
  removeBlinkqlKeys(localStorage, GENERATION);
}

export function clearDeviceSessionStorage(): void {
  removeBlinkqlKeys(sessionStorage);
}

/** Reopens the workbench with a new engine and without a share fragment to import. */
export function reloadClearedWorkbench(): void {
  if (location.hash) history.replaceState(history.state, "", location.pathname + location.search);
  location.reload();
}

async function drainStorage(closeDatabase: () => Promise<void>): Promise<void> {
  const unlock = release;
  try {
    await Promise.allSettled(writes);
    await closeDatabase();
  } finally {
    unlock?.();
  }
}

function holdStorageLock(locks: LockManager, acquired: () => void): Promise<void> {
  let released = false;
  const held = new Promise<void>((resolve) => {
    release = () => {
      released = true;
      resolve();
    };
  });
  return locks.request(LOCK, { mode: "shared" }, () => {
    // A pause can release the lease before the browser grants this request.
    if (!released && phase === "resuming") acquired();
    return held;
  });
}

function followPageCache(drain: () => Promise<void>, resume: () => Promise<void>): void {
  let suspended = Promise.resolve();

  window.addEventListener("pagehide", ({ persisted }) => {
    if (!persisted || phase !== "active") return;
    pause("suspended");
    // A frozen document cannot answer versionchange or release a lock in response to a message.
    suspended = drain().catch((error: unknown) => {
      console.error("Blinkql couldn't close its database before navigating away.", error);
    });
  });

  window.addEventListener("pageshow", ({ persisted }) => {
    if (!persisted || phase !== "suspended") return;
    void suspended.then(() => {
      if (phase === "suspended") return resume();
    });
  });
}

/** Starts the workbench once it is safe to read and write its stores. */
export function openDeviceStorage(
  start: () => void,
  closeDatabase: () => Promise<void>,
  setPeerPaused: (paused: boolean) => void,
): void {
  const locks = navigator.locks;
  if (!locks || typeof BroadcastChannel === "undefined") {
    start();
    return;
  }
  // Listen before requesting the lock. A tab whose shared request is already queued must
  // hear the reset even if its lock has not been granted yet.
  const bus = new BroadcastChannel(LOCK);
  let started = false;
  let generation: string | null | undefined;
  const drain = () => drainStorage(closeDatabase);
  const resume = () => {
    pause("resuming");
    return holdStorageLock(locks, () => {
      if (!started) {
        try {
          generation = localStorage.getItem(GENERATION);
        } catch (error) {
          console.error("Blinkql couldn't read its storage generation.", error);
        }
        started = true;
        followPageCache(drain, resume);
        finishPause("active");
        start();
      } else {
        const current = localStorage.getItem(GENERATION);
        if (current === generation || (generation === undefined && current === null)) {
          // A reset always leaves a marker, so an absent marker is safe on first use.
          generation = current;
          finishPause("active");
          setPeerPaused(false);
        } else if (generation === undefined || current === null) {
          throw new Error("Blinkql couldn't verify its storage generation.");
        } else {
          finishPause("stale");
          try {
            // This tab's session storage is separate from the tab that cleared the data.
            clearDeviceSessionStorage();
          } finally {
            reloadClearedWorkbench();
          }
        }
      }
    }).catch((error: unknown) => {
      console.error("Blinkql couldn't coordinate browser storage.", error);
      if (phase !== "resuming") return;
      if (started) {
        finishPause("unverified");
        return;
      }
      bus.close();
      coordinator = undefined;
      finishPause("active");
      start();
    });
  };
  coordinator = { bus, drain, resume };
  bus.onmessage = ({ data }) => {
    if (data !== "clear" || (phase !== "active" && phase !== "resuming")) return;
    if (phase === "active") setPeerPaused(true);
    pause("peer-clearing");
    void drain()
      .catch((error: unknown) => {
        console.error("Blinkql couldn't close its database for the device reset.", error);
      })
      .then(resume);
  };
  void resume();
}

/** Stops this page and its peers from writing, then clears data with exclusive access. */
export async function withDeviceStorageReset(clear: () => Promise<void>): Promise<void> {
  const storage = coordinator;
  if (!storage) throw new Error("This browser couldn't coordinate access to Blinkql's storage.");
  if (phase !== "active" && phase !== "unverified" && phase !== "stale") {
    throw new Error("Blinkql is waiting for access to its storage. Try again in a moment.");
  }
  const locks = navigator.locks;
  const signal = AbortSignal.timeout(RESET_WAIT_MS);
  const wasStale = phase === "stale";
  pause("clearing");
  let marked = false;
  const clearing = locks.request(LOCK, { signal }, async () => {
    const previous = await prepared;
    const { held = [], pending = [] } = await locks.query();
    const participants = [...previous, ...held, ...pending].filter(({ name }) => name === LOCK);
    // Older editors reserve their snapshot but never pause for a device reset.
    if (
      held.some(
        ({ name, clientId }) =>
          name?.startsWith(TAB_SNAPSHOT_PREFIX) &&
          !participants.some((request) => request.clientId === clientId),
      )
    ) {
      throw new Error("Close any older Blinkql tabs or windows and try again.");
    }
    // This changes only under the exclusive lock, before any store is cleared.
    localStorage.setItem(GENERATION, crypto.randomUUID());
    marked = true;
    await clear();
  });
  // The snapshot is queued behind the exclusive request. Peers rejoin behind it and
  // can then tell whether clearing began or the waiting request was aborted.
  const prepared = locks
    .query()
    .then(({ held = [] }) => {
      if (!signal.aborted) storage.bus.postMessage("clear");
      return held;
    })
    .finally(storage.drain);
  try {
    await Promise.all([clearing, prepared]);
  } catch (error) {
    if (signal.aborted && error === signal.reason) {
      throw new Error("Close any other Blinkql tabs or windows and try again.", { cause: error });
    }
    throw error;
  } finally {
    if (marked || wasStale) finishPause("stale");
    else void prepared.then(storage.resume, storage.resume);
  }
}
