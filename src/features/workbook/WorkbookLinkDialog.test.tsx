import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { activeTab, resetTabs, setTabSql } from "@/features/editor/tabs";
import { WorkbookLinkDialog } from "./WorkbookLinkDialog";
import { getWorkbookNotice, setWorkbookNotice } from "./workbook-files";

vi.mock("@/engine/engine", () => ({}));

function open(sql: string) {
  setTabSql(activeTab().id, sql);
  const onOpenChange = vi.fn();
  render(<WorkbookLinkDialog open onOpenChange={onOpenChange} />);
  return { user: userEvent.setup(), onOpenChange };
}

describe("WorkbookLinkDialog", () => {
  afterEach(() => {
    resetTabs();
    setWorkbookNotice(null);
    vi.restoreAllMocks();
  });

  it("says what the link holds, and copies it", async () => {
    const { user } = open("SELECT 1");
    expect(screen.getByRole("dialog", { name: "Share workbook" })).toHaveAccessibleDescription(
      /parameter values, chart settings.*no rows or results.*PIVOT/,
    );
    await user.click(screen.getByRole("button", { name: "Copy link" }));
    expect(await navigator.clipboard.readText()).toBe(
      (screen.getByLabelText("Link") as HTMLInputElement).value,
    );
    expect(screen.getByText("Link copied")).toBeInTheDocument();
  });

  it("offers the file instead when the link would be too long", async () => {
    URL.createObjectURL = vi.fn(() => "blob:workbook");
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const { user, onOpenChange } = open(`SELECT '${"x".repeat(9000)}'`);
    expect(screen.getByRole("dialog")).toHaveAccessibleDescription(/too long for a link/);
    expect(screen.queryByLabelText("Link")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Download workbook" }));

    expect(onOpenChange).toHaveBeenCalledWith(false);
    await vi.waitFor(() => expect(getWorkbookNotice()).toMatch(/^Downloaded blinkql-workbook-/));
  });
});
