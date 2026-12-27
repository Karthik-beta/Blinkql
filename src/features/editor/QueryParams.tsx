import { useMemo } from "react";
import { paramNames } from "./params";
import { type QueryTab, setTabParam } from "./tabs";

/** An input for each parameter in the tab's SQL, or nothing if it has none. */
export function QueryParams({ tab, onEnter }: { tab: QueryTab; onEnter: () => void }) {
  const params = useMemo(() => paramNames(tab.sql), [tab.sql]);
  if (params.length === 0) return null;
  return (
    <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t bg-chrome px-3 py-1.5 text-xs">
      <legend className="sr-only">Query parameters</legend>
      {params.map((name) => (
        <label key={name} className="flex items-center gap-1.5">
          <span className="font-mono">${name}</span>
          <input
            value={tab.params[name] ?? ""}
            onChange={(event) => setTabParam(tab.id, name, event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") onEnter();
            }}
            className="h-6 w-36 rounded-md border bg-background px-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
          />
        </label>
      ))}
    </fieldset>
  );
}
