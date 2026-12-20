import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClearDeviceDataDialog } from "./ClearDeviceDataDialog";
import { clearDeviceData } from "./clear-device-data";

vi.mock("./clear-device-data", () => ({ clearDeviceData: vi.fn() }));
const clear = vi.mocked(clearDeviceData);

describe("ClearDeviceDataDialog", () => {
  afterEach(() => {
    clear.mockReset();
  });

  it("keeps the original confirmation open while IndexedDB deletion is blocked", async () => {
    let finishReset!: () => void;
    clear.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishReset = resolve;
      }),
    );
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(<ClearDeviceDataDialog open onOpenChange={onOpenChange} />);

    await user.click(screen.getByRole("button", { name: "Clear all data" }));
    expect(screen.getByRole("status")).toHaveTextContent("Clearing data…");

    await act(async () => clear.mock.lastCall?.[0]());
    expect(screen.getByRole("status")).toHaveTextContent(
      "Close any other Blinkql tabs or windows to finish clearing data.",
    );
    expect(screen.getByRole("button", { name: "Clear all data" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(
      screen.getByRole("alertdialog", { name: "Clear all data on this device" }),
    ).toBeVisible();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(clear).toHaveBeenCalledOnce();

    finishReset();
  });

  it("requires a fresh confirmation after a failed reset", async () => {
    const message = "Local storage is unavailable";
    clear.mockRejectedValueOnce(new Error(message)).mockResolvedValueOnce(undefined);
    const user = userEvent.setup();
    render(<ClearDeviceDataDialog open onOpenChange={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "Clear all data" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Some data may have been removed.");
    expect(alert).toHaveTextContent(message);

    const retry = screen.getByRole("button", { name: "Try again" });
    expect(retry).toHaveFocus();
    await user.click(retry);
    expect(clear).toHaveBeenCalledOnce();
    expect(screen.getByRole("alertdialog")).toHaveAccessibleDescription(
      /This also clears any work saved since the last attempt\./,
    );

    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(cancel).toHaveFocus();
    await user.click(cancel);
    expect(screen.getByRole("alert")).toHaveTextContent(message);
    expect(clear).toHaveBeenCalledOnce();

    await user.click(screen.getByRole("button", { name: "Try again" }));
    await user.click(screen.getByRole("button", { name: "Clear all data" }));
    expect(clear).toHaveBeenCalledTimes(2);
  });
});
