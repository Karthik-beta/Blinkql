import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  activeTab,
  addTab,
  canReopenTab,
  closeTab,
  dismissSaveWarning,
  getSaveWarning,
  getTabs,
  loadTabs,
  moveTab,
  renameTab,
  reopenClosedTab,
  resetTabs,
  saveNow,
  selectTab,
  setNotebook,
  setTabParam,
  setTabSql,
  setWorkbookTables,
  shiftTab,
  subscribeToTabs,
} from "./tabs";

const KEY = "blinkql-tabs";
const SESSION_KEY = `${KEY}-session`;
const currentKey = () => `${KEY}:${sessionStorage.getItem(SESSION_KEY)}`;

type LockCallback = (lock: Lock | null) => void | Promise<void>;

function stubSessionLocks(held: Set<string>): void {
  vi.stubGlobal("navigator", {
    locks: {
      async request(name: string, { ifAvailable }: LockOptions, callback: LockCallback) {
        if (held.has(name)) {
          expect(ifAvailable).toBe(true);
          await callback(null);
          return;
        }
        held.add(name);
        try {
          await callback({ name, mode: "exclusive" });
        } finally {
          held.delete(name);
        }
      },
    },
  });
}

describe("query tabs", () => {
  beforeEach(async () => {
    sessionStorage.removeItem(SESSION_KEY);
    await loadTabs();
  });
  afterEach(() => {
    resetTabs();
    window.dispatchEvent(new Event("pagehide"));
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("starts with one empty tab", () => {
    expect(getTabs().tabs).toEqual([
      { id: expect.any(String), name: "Query 1", sql: "", params: {} },
    ]);
    expect(activeTab()).toBe(getTabs().tabs[0]);
  });

  it("adds a numbered tab and switches to it", () => {
    addTab();
    expect(getTabs().tabs.map(({ name }) => name)).toEqual(["Query 1", "Query 2"]);
    expect(activeTab().name).toBe("Query 2");
  });

  it("numbers a new tab after the highest number in use", () => {
    addTab();
    addTab();
    closeTab(getTabs().tabs[1]?.id ?? "");
    addTab();
    expect(getTabs().tabs.map(({ name }) => name)).toEqual(["Query 1", "Query 3", "Query 4"]);
  });

  it("keeps each tab's SQL and parameter values", () => {
    const first = activeTab().id;
    setTabSql(first, "SELECT $a");
    setTabParam(first, "a", "1");
    addTab();
    setTabSql(activeTab().id, "SELECT 2");
    selectTab(first);
    expect(activeTab()).toMatchObject({ sql: "SELECT $a", params: { a: "1" } });
  });

  it("keeps the notebook's title and the workbooks' tables across a reload, unless damaged", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const tables = [{ name: "sales", columns: { region: "VARCHAR" } }];
    setWorkbookTables(tables);
    setNotebook({ title: "November", intro: "What changed." });
    addTab();
    await vi.advanceTimersByTimeAsync(300);
    const stored = JSON.parse(localStorage.getItem(currentKey()) ?? "");
    expect(stored.workbookTables).toEqual(tables);
    await loadTabs();
    expect(getTabs()).toMatchObject({
      workbookTables: tables,
      title: "November",
      intro: "What changed.",
    });

    localStorage.setItem(currentKey(), JSON.stringify({ ...stored, workbookTables: [{}] }));
    await loadTabs();
    expect(getTabs().tabs).toEqual(stored.tabs);
    expect(getTabs().workbookTables).toBeUndefined();
  });

  it("drops the workbook tables no open tab mentions with a closed tab, until it's reopened", () => {
    const table = (name: string) => ({ name, columns: { id: "BIGINT" } });
    setTabSql(activeTab().id, "FROM Sales");
    addTab('FROM sales JOIN "order lines"');
    setWorkbookTables([table("sales"), table("order lines")]);

    closeTab(activeTab().id);
    expect(getTabs().workbookTables).toEqual([table("sales")]);

    setWorkbookTables([table("sales"), table("orders")]);
    reopenClosedTab();
    expect(getTabs().workbookTables).toEqual([
      table("order lines"),
      table("sales"),
      table("orders"),
    ]);
  });

  it("closes a tab and selects its neighbour, but never the last one", () => {
    const first = activeTab().id;
    addTab();
    const second = activeTab().id;
    addTab();
    selectTab(second);
    closeTab(second);
    expect(getTabs().tabs).toHaveLength(2);
    expect(activeTab().name).toBe("Query 3");
    closeTab(activeTab().id);
    expect(activeTab().id).toBe(first);
    closeTab(first);
    expect(getTabs().tabs).toHaveLength(1);
  });

  it("reopens and selects a closed tab in its old position with its contents", () => {
    addTab("SELECT $n");
    const second = activeTab().id;
    renameTab(second, "Named query");
    setTabParam(second, "n", "42");
    addTab("SELECT 3");
    const originalTabs = getTabs().tabs;

    const availability: boolean[] = [];
    const unsubscribe = subscribeToTabs(() => availability.push(canReopenTab()));
    closeTab(second);
    reopenClosedTab();
    unsubscribe();

    expect(availability).toEqual([true, false]);
    expect(getTabs().tabs).toEqual(originalTabs);
    expect(activeTab()).toEqual({
      id: second,
      name: "Named query",
      sql: "SELECT $n",
      params: { n: "42" },
    });
  });

  it("reopens only the ten most recently closed tabs, newest first", () => {
    for (let i = 0; i < 11; i++) addTab();
    const closed = getTabs().tabs.slice(1);
    for (const { id } of closed) closeTab(id);

    for (const { id } of closed.slice(1).reverse()) {
      reopenClosedTab();
      expect(activeTab().id).toBe(id);
    }

    const restored = getTabs();
    expect(canReopenTab()).toBe(false);
    reopenClosedTab();
    expect(getTabs()).toBe(restored);
  });

  it("leaves history empty when a close does nothing", () => {
    closeTab(activeTab().id);
    addTab();
    closeTab("missing");
    const current = getTabs();

    expect(canReopenTab()).toBe(false);
    reopenClosedTab();
    expect(getTabs()).toBe(current);
  });

  it("keeps recovery history out of the saved set and clears it when loading tabs", async () => {
    vi.useFakeTimers();
    addTab("SELECT 2");
    closeTab(activeTab().id);
    const remaining = getTabs();
    expect(canReopenTab()).toBe(true);
    vi.advanceTimersByTime(300);
    vi.useRealTimers();

    expect(JSON.parse(localStorage.getItem(currentKey()) ?? "")).toEqual({
      ...remaining,
      savedAt: expect.any(Number),
    });
    await loadTabs();
    expect(canReopenTab()).toBe(false);
    reopenClosedTab();
    expect(getTabs()).toEqual(remaining);
  });

  it("moves to the next and previous tab, wrapping around", () => {
    addTab();
    addTab();
    moveTab(1);
    expect(activeTab().name).toBe("Query 1");
    moveTab(-1);
    expect(activeTab().name).toBe("Query 3");
    moveTab(-1);
    expect(activeTab().name).toBe("Query 2");
  });

  it("renames a tab, ignoring a blank name", () => {
    const { id } = activeTab();
    renameTab(id, "  Downtime  ");
    expect(activeTab().name).toBe("Downtime");
    renameTab(id, "   ");
    expect(activeTab().name).toBe("Downtime");
  });

  it("tells subscribers about changes", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeToTabs(listener);
    addTab();
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    addTab();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("keeps the tabs in local storage and reads them back", async () => {
    vi.useFakeTimers();
    setTabSql(activeTab().id, "SELECT 1");
    addTab();
    const saved = getTabs();
    vi.advanceTimersByTime(300);
    vi.useRealTimers();
    await loadTabs();
    expect(getTabs()).toEqual(saved);
    expect(JSON.parse(localStorage.getItem(currentKey()) ?? "")).toEqual({
      ...saved,
      savedAt: expect.any(Number),
    });
  });

  it("saves after a short pause in typing, not on every change", () => {
    vi.useFakeTimers();
    setTabSql(activeTab().id, "S");
    vi.advanceTimersByTime(200);
    setTabSql(activeTab().id, "SE");
    vi.advanceTimersByTime(200);
    expect(localStorage.getItem(currentKey())).toBeNull();
    vi.advanceTimersByTime(100);
    expect(JSON.parse(localStorage.getItem(currentKey()) ?? "").tabs[0].sql).toBe("SE");
    vi.useRealTimers();
  });

  it.each([
    [
      "the page is hidden",
      () => {
        vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
        document.dispatchEvent(new Event("visibilitychange"));
      },
    ],
    ["the page is left", () => window.dispatchEvent(new Event("pagehide"))],
  ])("saves at once when %s", (_, leave) => {
    setTabSql(activeTab().id, "SELECT 2");
    leave();
    expect(JSON.parse(localStorage.getItem(currentKey()) ?? "").tabs[0].sql).toBe("SELECT 2");
    vi.restoreAllMocks();
  });

  it("starts afresh when what's stored can't be read", async () => {
    for (const stored of ["not json", "{}", '{"tabs":[],"activeId":"x"}', '{"tabs":[{"id":1}]}']) {
      localStorage.setItem(KEY, stored);
      await loadTabs();
      expect(getTabs().tabs).toEqual([
        { id: expect.any(String), name: "Query 1", sql: "", params: {} },
      ]);
    }
  });

  it("selects the first tab if the stored active tab is missing", async () => {
    addTab();
    const { tabs } = getTabs();
    localStorage.setItem(KEY, JSON.stringify({ tabs, activeId: "gone" }));
    await loadTabs();
    expect(activeTab().id).toBe(tabs[0]?.id);
  });

  it("migrates the old shared set with its active tab, names, SQL and parameters", async () => {
    const legacy = {
      tabs: [
        { id: "first", name: "Query 1", sql: "SELECT 1", params: {} },
        { id: "second", name: "Named query", sql: "SELECT $n", params: { n: "2" } },
      ],
      activeId: "second",
    };
    localStorage.setItem(KEY, JSON.stringify(legacy));
    await loadTabs();

    expect(getTabs()).toEqual(legacy);
    expect(JSON.parse(localStorage.getItem(currentKey()) ?? "")).toEqual({
      ...legacy,
      savedAt: expect.any(Number),
    });
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("keeps the old set if its new copy cannot be written and retries on the next edit", async () => {
    const legacy = JSON.stringify(getTabs());
    localStorage.setItem(KEY, legacy);
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Storage is full", "QuotaExceededError");
    });

    await loadTabs();
    expect(getTabs()).toEqual(JSON.parse(legacy));
    expect(localStorage.getItem(KEY)).toBe(legacy);
    expect(localStorage.getItem(currentKey())).toBeNull();
    expect(getSaveWarning()).toBe("full");
    write.mockRestore();

    setTabSql(activeTab().id, "SELECT 42");
    window.dispatchEvent(new Event("pagehide"));
    expect(getSaveWarning()).toBeNull();
    expect(localStorage.getItem(currentKey())).toContain("SELECT 42");
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("moves a tab among the others, as far as either end", () => {
    addTab();
    addTab();
    const names = () => getTabs().tabs.map(({ name }) => name);
    const id = activeTab().id;
    shiftTab(id, -1);
    expect(names()).toEqual(["Query 1", "Query 3", "Query 2"]);
    shiftTab(id, -5);
    expect(names()).toEqual(["Query 3", "Query 1", "Query 2"]);
    expect(activeTab().id).toBe(id);
    const before = getTabs();
    shiftTab(id, -1);
    expect(getTabs()).toBe(before);
  });

  function edit(sql: string): void {
    setTabSql(activeTab().id, sql);
    saveNow();
  }

  function failWrites(name: string) {
    return vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("No room", name);
    });
  }

  it.each([
    ["QuotaExceededError", "full"],
    ["SecurityError", "unavailable"],
  ])("reports a save that fails with %s until one succeeds", (name, warning) => {
    const listener = vi.fn();
    const unsubscribe = subscribeToTabs(listener);
    const write = failWrites(name);
    edit("SELECT 1");
    expect(getSaveWarning()).toBe(warning);
    // Once for the edit and once for the warning; a repeated failure adds nothing.
    expect(listener).toHaveBeenCalledTimes(2);
    edit("SELECT 2");
    expect(listener).toHaveBeenCalledTimes(3);

    write.mockRestore();
    edit("SELECT 3");
    expect(getSaveWarning()).toBeNull();
    expect(listener).toHaveBeenCalledTimes(5);
    unsubscribe();
  });

  it("keeps a dismissed warning hidden until saving has worked and fails again", () => {
    let write = failWrites("QuotaExceededError");
    edit("SELECT 1");
    const listener = vi.fn();
    const unsubscribe = subscribeToTabs(listener);
    dismissSaveWarning();
    unsubscribe();
    expect(listener).toHaveBeenCalledOnce();
    expect(getSaveWarning()).toBeNull();
    edit("SELECT 2");
    expect(getSaveWarning()).toBeNull();

    write.mockRestore();
    edit("SELECT 3");
    write = failWrites("QuotaExceededError");
    edit("SELECT 4");
    expect(getSaveWarning()).toBe("full");
    write.mockRestore();
  });

  it("clears the save warning on reset", () => {
    const write = failWrites("QuotaExceededError");
    edit("SELECT 1");
    resetTabs();
    expect(getSaveWarning()).toBeNull();
    write.mockRestore();
  });

  it("copies the latest saved set into a new window and keeps only the ten newest", async () => {
    for (let i = 0; i < 12; i++) {
      localStorage.setItem(
        `${KEY}:window-${i}`,
        JSON.stringify({
          tabs: [{ id: "first", name: "Query 1", sql: `SELECT ${i}`, params: {} }],
          activeId: "first",
          savedAt: i,
        }),
      );
    }
    sessionStorage.removeItem(SESSION_KEY);
    await loadTabs();

    expect(activeTab().sql).toBe("SELECT 11");
    expect(localStorage.getItem(currentKey())).toContain("SELECT 11");
    expect(Object.keys(localStorage).sort()).toEqual(
      [currentKey(), ...Array.from({ length: 9 }, (_, i) => `${KEY}:window-${i + 3}`)].sort(),
    );
  });

  it.each([
    { owner: "a silent lock holder", heldByPeer: true },
    { owner: "a peer that answers the probe", heldByPeer: false },
  ])("copies the inherited set to its own key when it finds $owner", async ({ heldByPeer }) => {
    const originalKey = currentKey();
    setTabSql(activeTab().id, "SELECT $n");
    setTabParam(activeTab().id, "n", "7");
    const original = getTabs();
    window.dispatchEvent(new Event("pagehide"));
    const originalValue = localStorage.getItem(originalKey);

    const held = new Set(heldByPeer ? [originalKey] : []);
    stubSessionLocks(held);

    const channels = new Map<string, TestChannel>();
    class TestChannel extends EventTarget {
      onmessage?: (event: MessageEvent) => void;
      readonly postMessage = vi.fn();
      readonly close = vi.fn();

      constructor(name: string) {
        super();
        channels.set(name, this);
      }

      receive(data: string): void {
        const event = new MessageEvent("message", { data });
        this.onmessage?.(event);
        this.dispatchEvent(event);
      }
    }
    vi.stubGlobal("BroadcastChannel", TestChannel);

    vi.useFakeTimers();
    const loading = loadTabs();
    const probe = channels.get(originalKey);
    expect(probe?.postMessage).toHaveBeenCalledWith("check");
    probe?.receive("check");
    expect(probe?.postMessage).toHaveBeenCalledWith("in use");
    if (!heldByPeer) probe?.receive("in use");
    await vi.runOnlyPendingTimersAsync();
    await loading;

    const ownKey = currentKey();
    expect(ownKey).not.toBe(originalKey);
    expect(getTabs()).toEqual(original);
    expect(held.has(ownKey)).toBe(true);
    expect(probe?.close).toHaveBeenCalled();
    setTabSql(activeTab().id, "SELECT 2");
    window.dispatchEvent(new Event("pagehide"));

    expect(localStorage.getItem(ownKey)).toContain("SELECT 2");
    expect(localStorage.getItem(originalKey)).toBe(originalValue);
    await vi.waitFor(() => expect([...held]).toEqual(heldByPeer ? [originalKey] : []));
  });

  it("preserves the saved set when lock access is denied and restores it on retry", async () => {
    const key = currentKey();
    setTabSql(activeTab().id, "SELECT 1");
    window.dispatchEvent(new Event("pagehide"));
    const saved = localStorage.getItem(key);
    vi.stubGlobal("BroadcastChannel", undefined);
    vi.stubGlobal("navigator", {
      locks: {
        request: vi.fn().mockRejectedValue(new DOMException("Storage is blocked", "SecurityError")),
      },
    });

    await loadTabs();
    setTabSql(activeTab().id, "SELECT 2");
    expect(activeTab().sql).toBe("SELECT 2");
    window.dispatchEvent(new Event("pagehide"));
    await vi.waitFor(() => expect(getSaveWarning()).toBe("unavailable"));
    expect(localStorage.getItem(key)).toBe(saved);
    expect(Object.keys(localStorage)).toEqual([key]);

    stubSessionLocks(new Set());
    await loadTabs();
    expect(currentKey()).toBe(key);
    expect(activeTab().sql).toBe("SELECT 1");
  });

  it("releases a reservation that arrives after the page has left", async () => {
    sessionStorage.removeItem(SESSION_KEY);
    const grant = vi.fn<() => Promise<void>>();
    const request = vi.fn((name: string, _options: LockOptions, callback: LockCallback) => {
      return new Promise<void>((finish) => {
        grant.mockImplementation(async () => {
          await callback({ name, mode: "exclusive" });
          finish();
        });
      });
    });
    vi.stubGlobal("navigator", { locks: { request } });

    const loading = loadTabs();
    expect(request).toHaveBeenCalledOnce();
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    await grant();
    await loading;

    expect(sessionStorage.getItem(SESSION_KEY)).toBeNull();
    expect(Object.keys(localStorage)).toEqual([]);
  });

  it("keeps in-memory work when a cached page comes back after releasing its id", async () => {
    setTabSql(activeTab().id, "SELECT 'cached'");
    const oldKey = currentKey();
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    const oldValue = localStorage.getItem(oldKey);
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));

    await vi.waitFor(() => {
      expect(currentKey()).not.toBe(oldKey);
      expect(localStorage.getItem(currentKey())).toContain("SELECT 'cached'");
    });
    expect(localStorage.getItem(oldKey)).toBe(oldValue);
    expect(activeTab().sql).toBe("SELECT 'cached'");
  });

  it("removes all tab snapshots and cancels a pending save on reset", () => {
    vi.useFakeTimers();
    localStorage.setItem(KEY, "legacy");
    localStorage.setItem(`${KEY}:other`, "other window");
    localStorage.setItem(currentKey(), "this window");
    setTabSql(activeTab().id, "SELECT 1");
    addTab("SELECT 2");
    closeTab(activeTab().id);
    expect(canReopenTab()).toBe(true);

    resetTabs();
    expect(canReopenTab()).toBe(false);
    reopenClosedTab();
    vi.runAllTimers();
    window.dispatchEvent(new Event("pagehide"));

    expect(activeTab().sql).toBe("");
    expect(Object.keys(localStorage)).toEqual([]);
  });
});
