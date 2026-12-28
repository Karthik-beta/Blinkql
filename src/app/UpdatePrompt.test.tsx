import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UpdatePrompt } from "./UpdatePrompt";

// The real hook registers a service worker; here the tests decide what it reports and which
// workers the registration holds.
const sw = vi.hoisted(() => ({
  waiting: false,
  setNeedRefresh: (_: boolean) => {},
  registration: { active: {} as object | null, waiting: {} as object | null },
  updateServiceWorker: vi.fn(async () => {}),
}));
vi.mock("virtual:pwa-register/react", () => ({
  useRegisterSW: () => {
    const needRefresh = useState(sw.waiting);
    sw.setNeedRefresh = needRefresh[1];
    return {
      needRefresh,
      offlineReady: useState(false),
      updateServiceWorker: sw.updateServiceWorker,
    };
  },
}));

const notice = () => screen.queryByRole("status");

// Lets the registration lookup finish.
const settle = () => act(async () => {});

describe("UpdatePrompt", () => {
  beforeEach(() => {
    sw.waiting = false;
    sw.registration = { active: {}, waiting: {} };
    sw.updateServiceWorker.mockClear();
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { controller: null, getRegistration: async () => ({ ...sw.registration }) },
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(navigator, "serviceWorker");
  });

  it("shows nothing when no new version is waiting", async () => {
    render(<UpdatePrompt />);
    await settle();

    expect(notice()).not.toBeInTheDocument();
  });

  it.each([
    ["is still waiting to activate", { active: null, waiting: {} }],
    ["has activated since", { active: {}, waiting: null }],
  ])("shows nothing when the first worker %s", async (_, registration) => {
    sw.waiting = true;
    sw.registration = registration;
    render(<UpdatePrompt />);
    await settle();

    expect(notice()).not.toBeInTheDocument();
  });

  it("offers an update found while the page is open, also after a slow first install", async () => {
    sw.registration = { active: null, waiting: {} };
    render(<UpdatePrompt />);
    act(() => sw.setNeedRefresh(true));
    await settle();
    expect(notice()).not.toBeInTheDocument();

    sw.registration = { active: {}, waiting: {} };
    act(() => sw.setNeedRefresh(true));
    await settle();

    expect(notice()).toHaveTextContent("A new version of Blinkql is ready.");
  });

  // The page has no controller, as after a hard reload: the older active worker is what counts.
  it("offers a reload when an update was already waiting, by keyboard", async () => {
    sw.waiting = true;
    const user = userEvent.setup();
    render(<UpdatePrompt />);
    await settle();

    expect(notice()).toHaveTextContent("A new version of Blinkql is ready.");
    await user.tab();
    expect(screen.getByRole("button", { name: "Reload" })).toHaveFocus();
    await user.keyboard("{Enter}");

    expect(sw.updateServiceWorker).toHaveBeenCalledOnce();
  });

  it("goes away when put off", async () => {
    sw.waiting = true;
    const user = userEvent.setup();
    render(<UpdatePrompt />);
    await settle();

    await user.click(screen.getByRole("button", { name: "Not now" }));

    expect(notice()).not.toBeInTheDocument();
    expect(sw.updateServiceWorker).not.toHaveBeenCalled();
  });
});
