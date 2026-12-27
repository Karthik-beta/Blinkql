import { useEffect } from "react";

/**
 * Calls `cancel` when Escape is pressed anywhere on the page while `active`, unless something else
 * (e.g. autocomplete) used it.
 */
export function useEscape(active: boolean, cancel: () => void): void {
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // A disabled button that keeps the focus, such as Run after a click, prevents every key.
      const isIgnored =
        event.target instanceof Element && event.target.closest("button[data-disabled]");
      if (!event.defaultPrevented || isIgnored) cancel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, cancel]);
}
