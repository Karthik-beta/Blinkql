import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveWorkbook } from "@/features/workbook/workbook-files";
import { TabSaveNotice } from "./TabSaveNotice";
import { activeTab, loadTabs, resetTabs, saveNow, setTabSql } from "./tabs";

vi.mock("@/features/workbook/workbook-files", () => ({ saveWorkbook: vi.fn() }));

function edit(sql: string): void {
  act(() => {
    setTabSql(activeTab().id, sql);
    saveNow();
  });
}

function failWrites(name: string) {
  return vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("No room", name);
  });
}

describe("tab save notice", () => {
  beforeEach(() => loadTabs());
  afterEach(() => {
    vi.restoreAllMocks();
    resetTabs();
  });

  it("warns politely while saving fails and offers a workbook", () => {
    const { container } = render(<TabSaveNotice />);
    const live = container.querySelector('[aria-live="polite"]');
    expect(live?.textContent).toBe("");

    const write = failWrites("SecurityError");
    edit("SELECT 1");
    expect(live?.textContent).toContain("can't be saved in this browser, so a reload");
    fireEvent.click(screen.getByRole("button", { name: "Save workbook" }));
    expect(saveWorkbook).toHaveBeenCalledOnce();

    write.mockRestore();
    edit("SELECT 2");
    expect(live?.textContent).toBe("");
  });

  it("says when storage is full, until dismissed", () => {
    render(<TabSaveNotice />);
    failWrites("QuotaExceededError");
    edit("SELECT 1");
    expect(screen.getByText(/storage is full/)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
  });
});
