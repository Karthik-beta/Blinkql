// Whether the workspace shows one query at a time or all of them as a notebook. Apart from the
// notebook itself, which loads when it's first shown.
import { flushSync } from "react-dom";

type View = "query" | "notebook";

let view: View = "query";
const listeners = new Set<() => void>();

export function getView(): View {
  return view;
}

export function subscribeToView(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function show(next: View): void {
  if (next === view) return;
  view = next;
  for (const listener of listeners) listener();
}

export function showNotebook(): void {
  show("notebook");
}

/** Shows the query view, on the page by the time this returns, so its editor can take the focus. */
export function showQuery(): void {
  if (view !== "query") flushSync(() => show("query"));
}
