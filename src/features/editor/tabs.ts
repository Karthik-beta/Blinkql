// The query tabs: each has its own SQL and parameter values. The editor shows the active one.
// Each browser tab keeps its own set in local storage across reloads.
import type { ChartPreset } from "@/features/charts/chart-preset";
import type { WorkbookTable } from "@/features/workbook/workbook";
import { TAB_SNAPSHOT_PREFIX, writeDeviceStorage } from "@/lib/device-storage";

export type QueryTab = {
  id: string;
  name: string;
  sql: string;
  /** The values typed for the query's parameters (params.ts), by name. */
  params: Record<string, string>;
  /** The chart last drawn for this tab, with the SQL it was drawn from. */
  chart?: ChartPreset;
  /** Whether the tab's next run opens in `chart`, as after opening a workbook. */
  opensInChart?: boolean;
  /**
   * The SQL as someone else wrote it, until it has been agreed to run (features/share/shared-sql.ts).
   * Kept with the tab so a reload doesn't forget where the query came from.
   */
  shared?: string;
  /** Plain text to read before the query in the notebook, or on its own when the SQL is blank. */
  text?: string;
};

export type Tabs = {
  tabs: QueryTab[];
  activeId: string;
  /** The tables the workbooks opened were written for, to match a new file to them. */
  workbookTables?: WorkbookTable[];
  /** The notebook's title and introduction. */
  title?: string;
  intro?: string;
};

const KEY = "blinkql-tabs";
const PREFIX = TAB_SNAPSHOT_PREFIX;
const SESSION_KEY = `${KEY}-session`;
const SAVED_SETS = 10;
const CLOSED_TAB_LIMIT = 10;

/** Why the tabs aren't being saved: storage is full, or can't be used at all. */
type SaveFailure = "full" | "unavailable";

type Session = {
  id: string;
  channel?: BroadcastChannel;
  release?: () => void;
  ready: boolean;
};

let state: Tabs = fresh();
const listeners = new Set<() => void>();
/** `tables` are the workbook tables that only this tab still mentioned. */
const closedTabs: { tab: QueryTab; index: number; tables: WorkbookTable[] }[] = [];
let session: Session | undefined;
let legacyValue: string | null = null;
let saveWarning: SaveFailure | "dismissed" | null = null;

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

function isWorkbookTable(value: unknown): value is WorkbookTable {
  const table = value as WorkbookTable;
  return (
    typeof table?.name === "string" &&
    typeof table.columns === "object" &&
    table.columns !== null &&
    Object.values(table.columns).every((type) => typeof type === "string")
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
  const { workbookTables, title, intro } = stored ?? {};
  return {
    state: {
      tabs,
      activeId:
        typeof activeId === "string" && tabs.some(({ id }) => id === activeId)
          ? activeId
          : tabs[0].id,
      ...(Array.isArray(workbookTables) &&
        workbookTables.every(isWorkbookTable) && { workbookTables }),
      ...(typeof title === "string" && { title }),
      ...(typeof intro === "string" && { intro }),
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

function reportSave(failure: SaveFailure | null): void {
  if (failure === saveWarning || (failure && saveWarning === "dismissed")) return;
  saveWarning = failure;
  for (const listener of listeners) listener();
}

function reportFailedSave(error: unknown): void {
  if (!storageUnavailable(error)) throw error;
  reportSave((error as DOMException).name === "QuotaExceededError" ? "full" : "unavailable");
}

function watchSession(id: string): Session {
  const channel =
    typeof window.BroadcastChannel === "function"
      ? new window.BroadcastChannel(`${PREFIX}${id}`)
      : undefined;
  if (channel) {
    channel.onmessage = ({ data }) => {
      if (data === "check") channel.postMessage("in use");
    };
  }
  return { id, channel, ready: false };
}

function leaveSession(): void {
  session?.channel?.close();
  session?.release?.();
  session = undefined;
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

// A suspended window may miss a broadcast. Reserve each snapshot id independently,
// so a duplicate can move on to a fresh id as soon as it finds its inherited id in use.
function reserveSession(candidate: Session, inherited: boolean): Promise<boolean> {
  const locks = navigator.locks;
  if (!locks) return Promise.resolve(!inherited);
  return new Promise((resolve, reject) => {
    void locks
      .request(`${PREFIX}${candidate.id}`, { ifAvailable: inherited }, (lock) => {
        resolve(lock !== null);
        if (lock && session === candidate) {
          return new Promise<void>((release) => {
            candidate.release = release;
          });
        }
      })
      .catch(reject);
  });
}

async function claimSession(inherited: string | null): Promise<string | undefined> {
  leaveSession();
  let candidate = watchSession(inherited || crypto.randomUUID());
  session = candidate;
  try {
    const [reserved, peerAnswered] = await Promise.all([
      reserveSession(candidate, Boolean(inherited)),
      inherited && candidate.channel ? sessionInUse(candidate.channel) : false,
    ]);
    if (session !== candidate) return;
    if (!reserved || peerAnswered) {
      leaveSession();
      candidate = watchSession(crypto.randomUUID());
      session = candidate;
      await reserveSession(candidate, false);
      if (session !== candidate) return;
    }
    if (candidate.id !== inherited) sessionStorage.setItem(SESSION_KEY, candidate.id);
    candidate.ready = true;
    return candidate.id;
  } catch (error) {
    if (session === candidate) leaveSession();
    throw error;
  }
}

// Saving on every keystroke would copy all the SQL each time, so it waits for a pause in typing.
const SAVE_DELAY_MS = 300;
let saveTimer: ReturnType<typeof setTimeout> | undefined;

function saveSnapshot(): void {
  if (!session?.ready) return;
  try {
    localStorage.setItem(
      `${PREFIX}${session.id}`,
      JSON.stringify({ ...state, savedAt: Date.now() }),
    );
    reportSave(null);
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
    reportFailedSave(error);
  }
}

function save(): void {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  void writeDeviceStorage(async () => {
    // A cached page may still need to reclaim a session after storage was unreadable.
    if (!session && !(await claimSession(null))) return;
    saveSnapshot();
  }).catch(reportFailedSave);
}

/** Flushes a pending edit, such as when the page is closed or hidden. */
export function saveNow(): void {
  if (saveTimer !== undefined) save();
}

function set(change: Partial<Tabs>): void {
  state = { ...state, ...change };
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, SAVE_DELAY_MS);
  for (const listener of listeners) listener();
}

export function updateTab(id: string, change: Partial<QueryTab>): void {
  set({ tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, ...change } : tab)) });
}

/** Claims this window's id and restores its tabs before the workbench starts. */
export function loadTabs(): Promise<void> {
  return writeDeviceStorage(async () => {
    let restored: Tabs | undefined;
    let copy = false;
    try {
      const inherited = sessionStorage.getItem(SESSION_KEY);
      const id =
        session?.ready && inherited === session.id ? session.id : await claimSession(inherited);
      if (!id) return;
      const own = read(inherited ? localStorage.getItem(`${PREFIX}${inherited}`) : null);
      const newSession = id !== inherited;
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
    closedTabs.length = 0;
    state = restored ?? fresh();
    // Write the migrated snapshot under the same guard as the claim and read.
    if (copy) saveSnapshot();
    for (const listener of listeners) listener();
  });
}

/** Back to one empty tab and remove all saved sets, including the old shared set. */
export function resetTabs(): void {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  leaveSession();
  legacyValue = null;
  closedTabs.length = 0;
  state = fresh();
  saveWarning = null;
  for (const listener of listeners) listener();
  for (const key of [KEY, ...storedKeys()]) localStorage.removeItem(key);
}

/** The tabs. Returns the same object until they change. */
export function getTabs(): Tabs {
  return state;
}

/** Why saving the tabs is failing, or null if it isn't or the warning was dismissed. */
export function getSaveWarning(): SaveFailure | null {
  return saveWarning === "dismissed" ? null : saveWarning;
}

/** Hides the warning until a save has succeeded and a later one fails. */
export function dismissSaveWarning(): void {
  saveWarning = "dismissed";
  for (const listener of listeners) listener();
}

/** Calls `listener` whenever the tabs or the save warning change; returns a function that unsubscribes. */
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

/** Adds `added` after the other tabs, or in place of a lone empty one, and selects the first. */
export function addTabs(added: readonly Omit<QueryTab, "id">[]): void {
  const tabs = added.map((tab) => ({ ...tab, id: crypto.randomUUID() }));
  const [only, ...others] = state.tabs;
  const isEmpty = others.length === 0 && !only?.sql.trim() && !only?.text?.trim();
  if (tabs[0]) set({ tabs: [...(isEmpty ? [] : state.tabs), ...tabs], activeId: tabs[0].id });
}

export function setWorkbookTables(workbookTables: WorkbookTable[]): void {
  set({ workbookTables });
}

export function setNotebook(change: Pick<Tabs, "title" | "intro">): void {
  set(change);
}

/** Those of `tables` whose names appear in the SQL of `tabs`. */
export function mentionedTables<T extends { name: string }>(
  tables: readonly T[],
  tabs: readonly { sql: string }[],
): T[] {
  // A quoted name doubles the quotes in it.
  const sql = tabs.map((tab) => tab.sql.toLowerCase().replaceAll('""', '"')).join("\n");
  const words = new Set(sql.match(/\w+/g));
  return tables.filter(({ name }) =>
    /\W/.test(name) ? sql.includes(name.toLowerCase()) : words.has(name.toLowerCase()),
  );
}

/** Closes a tab, unless it's the only one. Closing the active tab selects the one after it. */
export function closeTab(id: string): void {
  const index = state.tabs.findIndex((tab) => tab.id === id);
  const tab = state.tabs[index];
  if (!tab || state.tabs.length === 1) return;
  const tabs = state.tabs.filter((tab) => tab.id !== id);
  const activeId =
    id === state.activeId ? (tabs[Math.min(index, tabs.length - 1)]?.id ?? "") : state.activeId;
  const { workbookTables = [] } = state;
  const kept = mentionedTables(workbookTables, tabs);
  const dropped = workbookTables.filter((table) => !kept.includes(table));
  closedTabs.push({ tab, index, tables: dropped });
  if (closedTabs.length > CLOSED_TAB_LIMIT) closedTabs.shift();
  set({ tabs, activeId, workbookTables: kept });
}

export function canReopenTab(): boolean {
  return closedTabs.length > 0;
}

/** Restores and selects the most recently closed tab in this page session. */
export function reopenClosedTab(): void {
  const closed = closedTabs.pop();
  if (!closed) return;
  const { tab, index, tables } = closed;
  const tabs = [...state.tabs];
  tabs.splice(index, 0, tab);
  set({
    tabs,
    activeId: tab.id,
    workbookTables: [...tables, ...(state.workbookTables ?? [])],
  });
}

export function selectTab(id: string): void {
  if (id !== state.activeId && state.tabs.some((tab) => tab.id === id)) set({ activeId: id });
}

/** Selects the tab `offset` places from the active one, wrapping around at either end. */
export function moveTab(offset: number): void {
  const { tabs } = state;
  const index = tabs.findIndex(({ id }) => id === state.activeId);
  selectTab(tabs[(index + offset + tabs.length) % tabs.length]?.id ?? "");
}

/** Moves a tab `offset` places among the others, as far as the first or last place. */
export function shiftTab(id: string, offset: number): void {
  const index = state.tabs.findIndex((tab) => tab.id === id);
  const tab = state.tabs[index];
  const target = Math.min(Math.max(index + offset, 0), state.tabs.length - 1);
  if (!tab || target === index) return;
  const tabs = state.tabs.filter((other) => other !== tab);
  tabs.splice(target, 0, tab);
  set({ tabs });
}

/** Renames a tab; a blank name is ignored. */
export function renameTab(id: string, name: string): void {
  if (name.trim()) updateTab(id, { name: name.trim() });
}

export function setTabSql(id: string, sql: string): void {
  if (state.tabs.find((tab) => tab.id === id)?.sql !== sql) updateTab(id, { sql });
}

export function setTabParam(id: string, name: string, value: string): void {
  const tab = state.tabs.find((tab) => tab.id === id);
  if (tab) updateTab(id, { params: { ...tab.params, [name]: value } });
}

window.addEventListener("pagehide", () => {
  saveNow();
  leaveSession();
});
// A page restored from the back/forward cache still has its in-memory tabs. Reclaim a
// fresh id because another page could have used the released id while this one was cached.
window.addEventListener("pageshow", ({ persisted }) => {
  if (persisted) save();
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") saveNow();
});
