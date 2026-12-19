// The query tabs: each has its own SQL and parameter values. The editor shows the active one.
// Each browser tab keeps its own set in local storage across reloads.

export type QueryTab = {
  id: string;
  name: string;
  sql: string;
  /** The values typed for the query's parameters (params.ts), by name. */
  params: Record<string, string>;
};

export type Tabs = { tabs: QueryTab[]; activeId: string };

const KEY = "blinkql-tabs";
const PREFIX = `${KEY}:`;
const SESSION_KEY = `${KEY}-session`;
const SAVED_SETS = 10;

let state: Tabs = fresh();
const listeners = new Set<() => void>();
let sessionId: string | undefined;
let channel: BroadcastChannel | undefined;
let savedValue: string | null = null;
let legacyValue: string | null = null;

function newTab(name: string, sql = ""): QueryTab {
  return { id: crypto.randomUUID(), name, sql, params: {} };
}

function fresh(): Tabs {
  const tab = newTab("Query 1");
  return { tabs: [tab], activeId: tab.id };
}

function isTab(value: unknown): value is QueryTab {
  const tab = value as QueryTab;
  return (
    typeof tab?.id === "string" &&
    typeof tab.name === "string" &&
    typeof tab.sql === "string" &&
    typeof tab.params === "object" &&
    tab.params !== null &&
    Object.values(tab.params).every((param) => typeof param === "string")
  );
}

function read(value: string | null): { state: Tabs; savedAt: number } | undefined {
  if (value === null) return;
  let stored: (Partial<Tabs> & { savedAt?: number }) | null;
  try {
    stored = JSON.parse(value);
  } catch (error) {
    if (error instanceof SyntaxError) return;
    throw error;
  }
  const tabs = stored?.tabs;
  if (!Array.isArray(tabs) || !tabs.every(isTab) || !tabs[0]) return;
  const activeId = stored?.activeId;
  const savedAt = stored?.savedAt;
  return {
    state: {
      tabs,
      activeId:
        typeof activeId === "string" && tabs.some(({ id }) => id === activeId)
          ? activeId
          : tabs[0].id,
    },
    savedAt: typeof savedAt === "number" && Number.isFinite(savedAt) ? savedAt : 0,
  };
}

function storedKeys(): string[] {
  return Object.keys(localStorage).filter((key) => key.startsWith(PREFIX));
}

function newestFirst(keys: string[]) {
  return keys
    .map((key) => {
      const value = localStorage.getItem(key);
      return { key, value, snapshot: read(value) };
    })
    .sort((a, b) => (b.snapshot?.savedAt ?? -1) - (a.snapshot?.savedAt ?? -1));
}

function storageUnavailable(error: unknown): boolean {
  return (
    error instanceof DOMException &&
    (error.name === "SecurityError" || error.name === "QuotaExceededError")
  );
}

function watchSession(id: string): void {
  channel?.close();
  sessionId = id;
  channel = undefined;
  if (typeof window.BroadcastChannel !== "function") return;
  const peer = new window.BroadcastChannel(`${PREFIX}${id}`);
  peer.onmessage = ({ data }) => {
    if (data === "check") peer.postMessage("in use");
  };
  channel = peer;
}

// A duplicated window can inherit the id. Start listening before checking so two windows
// starting together can also hear one another. Each channel checks ownership of its id.
function sessionInUse(peer: BroadcastChannel): Promise<boolean> {
  return new Promise((resolve) => {
    function finish(inUse: boolean): void {
      clearTimeout(timer);
      peer.removeEventListener("message", receive);
      resolve(inUse);
    }
    function receive({ data }: MessageEvent): void {
      if (data === "in use") finish(true);
    }
    const timer = setTimeout(() => finish(false), 100);
    peer.addEventListener("message", receive);
    peer.postMessage("check");
  });
}

// Saving on every keystroke would copy all the SQL each time, so it waits for a pause in typing.
const SAVE_DELAY_MS = 300;
let saveTimer: ReturnType<typeof setTimeout> | undefined;

function save(onlyIfReplaced = false): void {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  if (!sessionId) return;
  try {
    let key = `${PREFIX}${sessionId}`;
    const current = localStorage.getItem(key);
    const replaced = current !== null && current !== savedValue;
    if (onlyIfReplaced && !replaced) return;
    // A suspended window may miss the startup check. Keep our in-memory work in a new
    // set if the previously seen value has been replaced while we still own this page.
    if (replaced) {
      const id = crypto.randomUUID();
      sessionStorage.setItem(SESSION_KEY, id);
      watchSession(id);
      key = `${PREFIX}${id}`;
    }
    const value = JSON.stringify({ ...state, savedAt: Date.now() });
    localStorage.setItem(key, value);
    savedValue = value;
    if (legacyValue !== null && localStorage.getItem(KEY) === legacyValue) {
      localStorage.removeItem(KEY);
    }
    legacyValue = null;

    const keys = storedKeys();
    if (keys.length > SAVED_SETS) {
      for (const { key, value } of newestFirst(keys).slice(SAVED_SETS)) {
        if (localStorage.getItem(key) === value) localStorage.removeItem(key);
      }
    }
  } catch (error) {
    // Unavailable storage still permits editing in this visit.
    if (!storageUnavailable(error)) throw error;
  }
}

/** Flushes a pending edit and gives a stale suspended page a chance to keep its own set. */
function saveNow(): void {
  if (saveTimer !== undefined || savedValue !== null) save(saveTimer === undefined);
}

function set(next: Tabs): void {
  state = next;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, SAVE_DELAY_MS);
  for (const listener of listeners) listener();
}

function update(id: string, change: Partial<QueryTab>): void {
  set({ ...state, tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, ...change } : tab)) });
}

/** Claims this window's id and restores its tabs before the workbench starts. */
export async function loadTabs(): Promise<void> {
  let restored: Tabs | undefined;
  let copy = false;
  try {
    const inherited = sessionStorage.getItem(SESSION_KEY);
    let id = inherited || crypto.randomUUID();
    if (id !== sessionId) {
      watchSession(id);
      if (inherited && (!channel || (await sessionInUse(channel)))) {
        id = crypto.randomUUID();
        watchSession(id);
      }
      if (id !== inherited) sessionStorage.setItem(SESSION_KEY, id);
    }
    const inheritedValue = inherited ? localStorage.getItem(`${PREFIX}${inherited}`) : null;
    const own = read(inheritedValue);
    const newSession = id !== inherited;
    savedValue = newSession ? null : inheritedValue;

    restored = own?.state;
    if (!restored && newSession) restored = newestFirst(storedKeys())[0]?.snapshot?.state;
    const value = restored ? null : localStorage.getItem(KEY);
    const legacy = read(value);
    legacyValue = legacy ? value : null;
    restored ??= legacy?.state;
    copy = restored !== undefined && (newSession || !own);
  } catch (error) {
    if (!storageUnavailable(error)) throw error;
  }
  state = restored ?? fresh();
  if (copy) save();
  for (const listener of listeners) listener();
}

/** Back to one empty tab and remove all saved sets, including the old shared set. */
export function resetTabs(): void {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  savedValue = null;
  legacyValue = null;
  state = fresh();
  for (const listener of listeners) listener();
  for (const key of [KEY, ...storedKeys()]) localStorage.removeItem(key);
}

/** The tabs. Returns the same object until they change. */
export function getTabs(): Tabs {
  return state;
}

/** Calls `listener` whenever the tabs change; returns a function that unsubscribes. */
export function subscribeToTabs(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function activeTab(): QueryTab {
  return state.tabs.find(({ id }) => id === state.activeId) ?? (state.tabs[0] as QueryTab);
}

/** Adds a tab after the others, named one past the highest "Query n", and switches to it. */
export function addTab(sql = ""): void {
  const numbers = state.tabs.map(({ name }) => Number(/^Query (\d+)$/.exec(name)?.[1] ?? 0));
  const tab = newTab(`Query ${Math.max(0, ...numbers) + 1}`, sql);
  set({ tabs: [...state.tabs, tab], activeId: tab.id });
}

/** Closes a tab, unless it's the only one. Closing the active tab selects the one after it. */
export function closeTab(id: string): void {
  const index = state.tabs.findIndex((tab) => tab.id === id);
  if (index === -1 || state.tabs.length === 1) return;
  const tabs = state.tabs.filter((tab) => tab.id !== id);
  const activeId =
    id === state.activeId ? (tabs[Math.min(index, tabs.length - 1)]?.id ?? "") : state.activeId;
  set({ tabs, activeId });
}

export function selectTab(id: string): void {
  if (id !== state.activeId && state.tabs.some((tab) => tab.id === id))
    set({ ...state, activeId: id });
}

/** Selects the tab `offset` places from the active one, wrapping around at either end. */
export function moveTab(offset: number): void {
  const { tabs } = state;
  const index = tabs.findIndex(({ id }) => id === state.activeId);
  selectTab(tabs[(index + offset + tabs.length) % tabs.length]?.id ?? "");
}

/** Renames a tab; a blank name is ignored. */
export function renameTab(id: string, name: string): void {
  if (name.trim()) update(id, { name: name.trim() });
}

export function setTabSql(id: string, sql: string): void {
  if (state.tabs.find((tab) => tab.id === id)?.sql !== sql) update(id, { sql });
}

export function setTabParam(id: string, name: string, value: string): void {
  const tab = state.tabs.find((tab) => tab.id === id);
  if (tab) update(id, { params: { ...tab.params, [name]: value } });
}

window.addEventListener("pagehide", (event) => {
  saveNow();
  if (!event.persisted) channel?.close();
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") saveNow();
});
