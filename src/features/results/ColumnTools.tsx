// A results column's menu (sort, filter, statistics, clean up) and the dialogs it opens. Everything
// it does runs as SQL over the whole result (grid-view.ts, column-stats.ts, clean-sql.ts).
import { Menu } from "@base-ui/react/menu";
import type { DataType } from "apache-arrow";
import { type FormEvent, type RefObject, useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  loadResultColumnStats,
  type ResultColumnStats,
  statsKind,
} from "@/features/catalog/column-stats";
import { formatValue } from "@/features/charts/chart-summary";
import { type Filter, getGridView, type SortDirection, withFilter } from "./grid-view";
import { canUseGridTools, getGridToolTarget, runGridView } from "./query-run";
import type { Result } from "./result-store";

type Column = { name: string; type: DataType };

const inputClass =
  "h-7 min-w-0 flex-1 rounded-md border bg-background px-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30";
const itemClass =
  "flex cursor-default items-center rounded-sm px-2 py-1 text-xs outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground";

const count = new Intl.NumberFormat();

/** Sorts the result's query by `column`, or stops sorting it with null. */
function sortBy(resultId: number, column: string, direction: SortDirection | null): void {
  runGridView(resultId, (view) => ({ ...view, sort: direction ? { column, direction } : null }));
}

function applyFilter(resultId: number, filter: Filter): void {
  runGridView(resultId, (view) => withFilter(view, filter));
}

function removeFilter(resultId: number, column: string): void {
  runGridView(resultId, (view) => ({
    ...view,
    filters: view.filters.filter((filter) => filter.column !== column),
  }));
}

type Props = {
  result: Result | null;
  /** The column whose menu is open, if any. */
  column: Column | null;
  menuId?: string;
  /** What the menu opens beside; its trigger, if it has one, by default. */
  anchor?: () => Element | null;
  /** Set when the keyboard opened the menu from a button, which highlights its first item. */
  openedByKey?: RefObject<boolean>;
  /** Where the focus goes back to when the menu or a dialog closes. */
  returnFocus: () => HTMLElement | null;
};

export function ColumnTools({ result, column, menuId, anchor, openedByKey, returnFocus }: Props) {
  const [dialog, setDialog] = useState<{
    kind: "filter" | "stats" | "clean";
    column: Column;
    result: Result;
  } | null>(null);
  const shownDialog = dialog?.result.id === result?.id ? dialog : null;
  const sorted = column && getGridView().sort?.column === column.name;
  // The clean-up form loads when it's first opened, or why it couldn't.
  const [cleanForm, setCleanForm] = useState<typeof import("@/app/on-demand") | string>();
  const open = (kind: "filter" | "stats" | "clean") => {
    if (result && column && canUseGridTools(result.id)) setDialog({ kind, column, result });
  };
  const openCleanUp = () => {
    open("clean");
    if (typeof cleanForm === "object") return;
    setCleanForm(undefined);
    import("@/app/on-demand").then(setCleanForm, (error: unknown) => setCleanForm(String(error)));
  };
  const close = () => setDialog(null);
  return (
    <>
      <Menu.Portal>
        <Menu.Positioner anchor={anchor} align="start" sideOffset={2} className="z-50">
          <Menu.Popup
            id={menuId}
            onFocus={(event) => {
              if (!openedByKey?.current || event.target !== event.currentTarget) return;
              openedByKey.current = false;
              event.currentTarget.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
            }}
            aria-label={column ? `${column.name} column` : undefined}
            finalFocus={returnFocus}
            className="min-w-40 rounded-md border bg-popover p-1 text-popover-foreground shadow-md outline-none"
          >
            {column && result && (
              <>
                <Menu.Item
                  className={itemClass}
                  onClick={() => sortBy(result.id, column.name, "asc")}
                >
                  Sort ascending
                </Menu.Item>
                <Menu.Item
                  className={itemClass}
                  onClick={() => sortBy(result.id, column.name, "desc")}
                >
                  Sort descending
                </Menu.Item>
                {sorted && (
                  <Menu.Item
                    className={itemClass}
                    onClick={() => sortBy(result.id, column.name, null)}
                  >
                    Clear sort
                  </Menu.Item>
                )}
                <Menu.Separator className="my-1 h-px bg-border" />
                <Menu.Item className={itemClass} onClick={() => open("filter")}>
                  Filter…
                </Menu.Item>
                <Menu.Item className={itemClass} onClick={() => open("stats")}>
                  Column statistics
                </Menu.Item>
                <Menu.Item className={itemClass} onClick={openCleanUp}>
                  Clean up…
                </Menu.Item>
              </>
            )}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
      <Dialog open={shownDialog !== null} onOpenChange={(next) => next || close()}>
        <DialogContent finalFocus={returnFocus}>
          {shownDialog?.kind === "filter" && (
            <FilterForm
              column={shownDialog.column}
              resultId={shownDialog.result.id}
              onDone={close}
            />
          )}
          {shownDialog?.kind === "stats" && (
            <ColumnStats column={shownDialog.column} result={shownDialog.result} onDone={close} />
          )}
          {shownDialog?.kind === "clean" &&
            (typeof cleanForm === "object" ? (
              <cleanForm.CleanForm
                column={shownDialog.column}
                result={shownDialog.result}
                onDone={close}
              />
            ) : (
              <>
                <DialogTitle>Clean up {shownDialog.column.name}</DialogTitle>
                <p role="status" className="text-muted-foreground">
                  {cleanForm === undefined ? "Loading…" : `Couldn't open the form. ${cleanForm}`}
                </p>
              </>
            ))}
        </DialogContent>
      </Dialog>
    </>
  );
}

type TextKind = "contains" | "equals" | "blank";

function FilterForm({
  column,
  resultId,
  onDone,
}: {
  column: Column;
  resultId: number;
  onDone: () => void;
}) {
  const id = useId();
  const kind = statsKind(column.type);
  const ranged = kind === "number" || kind === "temporal";
  const existing = getGridView().filters.find((filter) => filter.column === column.name);
  const [textKind, setTextKind] = useState<TextKind>(
    existing && existing.kind !== "range" ? existing.kind : ranged ? "blank" : "contains",
  );
  const [mode, setMode] = useState<"range" | "blank">(
    existing?.kind === "blank" ? "blank" : "range",
  );
  const [value, setValue] = useState(existing && "value" in existing ? existing.value : "");
  const [from, setFrom] = useState(existing?.kind === "range" ? existing.from : "");
  const [to, setTo] = useState(existing?.kind === "range" ? existing.to : "");

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ranged && mode === "range" && !from && !to) removeFilter(resultId, column.name);
    else if (ranged) {
      applyFilter(
        resultId,
        mode === "blank"
          ? { column: column.name, kind: "blank" }
          : { column: column.name, kind: "range", from, to, temporal: kind === "temporal" },
      );
    } else {
      applyFilter(
        resultId,
        textKind === "blank"
          ? { column: column.name, kind: "blank" }
          : { column: column.name, kind: textKind, value },
      );
    }
    onDone();
  };

  const inputType = kind === "number" ? "number" : "date";
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <DialogTitle>Filter {column.name}</DialogTitle>
      <DialogDescription>
        Shows only the rows that match, across the whole result.
      </DialogDescription>
      <div className="flex items-center gap-2">
        <label htmlFor={`${id}-kind`}>Show rows where it</label>
        <select
          id={`${id}-kind`}
          className={inputClass}
          value={ranged ? mode : textKind}
          onChange={(event) =>
            ranged
              ? setMode(event.target.value as "range" | "blank")
              : setTextKind(event.target.value as TextKind)
          }
        >
          {ranged ? (
            <option value="range">is between</option>
          ) : (
            <>
              <option value="contains">contains</option>
              <option value="equals">is exactly</option>
            </>
          )}
          <option value="blank">is blank</option>
        </select>
      </div>
      {!ranged && textKind !== "blank" && (
        <input
          aria-label="Value"
          // biome-ignore lint/a11y/noAutofocus: the user just asked to filter
          autoFocus
          required
          className={inputClass}
          value={value}
          onChange={(event) => setValue(event.currentTarget.value)}
        />
      )}
      {ranged && mode === "range" && (
        <div className="flex items-center gap-2">
          <input
            type={inputType}
            step="any"
            aria-label="From"
            className={inputClass}
            value={from}
            onChange={(event) => setFrom(event.currentTarget.value)}
          />
          <span aria-hidden>to</span>
          <input
            type={inputType}
            step="any"
            aria-label="To"
            className={inputClass}
            value={to}
            onChange={(event) => setTo(event.currentTarget.value)}
          />
        </div>
      )}
      <div className="flex justify-end gap-2">
        {existing && (
          <Button
            type="button"
            variant="ghost"
            className="mr-auto"
            onClick={() => {
              removeFilter(resultId, column.name);
              onDone();
            }}
          >
            Remove filter
          </Button>
        )}
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button type="submit">Apply</Button>
      </div>
    </form>
  );
}

function ColumnStats({
  column,
  result,
  onDone,
}: {
  column: Column;
  result: Result;
  onDone: () => void;
}) {
  const [state, setState] = useState<{ stats: ResultColumnStats } | { error: string } | "loading">(
    "loading",
  );
  useEffect(() => {
    if (getGridToolTarget() !== result.id) return;
    let current = true;
    loadResultColumnStats(result.sql, column.name, column.type).then(
      (stats) => current && setState({ stats }),
      (error: unknown) => current && setState({ error: String(error) }),
    );
    return () => {
      current = false;
    };
  }, [column, result]);

  return (
    <>
      <DialogTitle>Statistics for {column.name}</DialogTitle>
      <p aria-live="polite" className="text-muted-foreground">
        {state === "loading" && "Working out statistics…"}
        {typeof state === "object" &&
          "error" in state &&
          `Couldn't work out statistics: ${state.error.split("\n")[0]}`}
      </p>
      {typeof state === "object" && "stats" in state && (
        <StatsView column={column.name} resultId={result.id} stats={state.stats} onDone={onDone} />
      )}
      <div className="flex justify-end">
        <DialogClose render={<Button variant="outline" />}>Close</DialogClose>
      </div>
    </>
  );
}

function StatsView({
  column,
  resultId,
  stats,
  onDone,
}: {
  column: string;
  resultId: number;
  stats: ResultColumnStats;
  onDone: () => void;
}) {
  const kind = stats.kind === "temporal" ? "temporal" : "number";
  const facts: [string, string][] = [
    ["Rows", count.format(stats.count)],
    ["Blanks", count.format(stats.blanks)],
  ];
  if (stats.distinct !== null) facts.push(["Distinct values", count.format(stats.distinct)]);
  if (stats.min !== null) facts.push(["Smallest", stats.min]);
  if (stats.max !== null) facts.push(["Largest", stats.max]);
  const highest = Math.max(1, ...stats.histogram.map((bin) => bin.count));
  const filterOn = (value: string | null) => {
    applyFilter(
      resultId,
      value === null ? { column, kind: "blank" } : { column, kind: "equals", value },
    );
    onDone();
  };
  return (
    <>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 tabular-nums">
        {facts.map(([term, value]) => (
          <div key={term} className="contents">
            <dt className="text-muted-foreground">{term}</dt>
            <dd className="truncate font-mono">{value}</dd>
          </div>
        ))}
      </dl>
      {stats.histogram.length > 0 && (
        <figure className="flex flex-col gap-1">
          <div aria-hidden className="flex h-16 items-end gap-px border-b">
            {stats.histogram.map((bin) => (
              <div
                key={bin.from}
                className="flex-1 bg-chart-1"
                style={{ height: `${(100 * bin.count) / highest}%` }}
              />
            ))}
          </div>
          <table className="sr-only">
            <caption>Histogram of {column}</caption>
            <thead>
              <tr>
                <th scope="col">Range</th>
                <th scope="col">Rows</th>
              </tr>
            </thead>
            <tbody>
              {stats.histogram.map((bin) => (
                <tr key={bin.from}>
                  <td>
                    {formatValue(bin.from, kind)}–{formatValue(bin.to, kind)}
                  </td>
                  <td>{bin.count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </figure>
      )}
      {stats.top.length > 0 && (
        <section aria-label="Most common values" className="flex flex-col gap-1">
          <h3 className="font-medium">Most common values</h3>
          <p className="text-muted-foreground">Choose one to filter on it.</p>
          <ul className="flex flex-col">
            {stats.top.map(({ value, count: rows }) => (
              <li key={value ?? "\0null"}>
                <Button
                  variant="ghost"
                  size="sm"
                  className="w-full justify-between font-mono"
                  onClick={() => filterOn(value)}
                >
                  <span className="truncate">
                    <span className="sr-only">Filter on </span>
                    {value ?? <span className="text-muted-foreground">NULL</span>}
                  </span>
                  <span className="tabular-nums">
                    <span className="sr-only">, </span>
                    {count.format(rows)}
                    <span className="sr-only"> rows</span>
                  </span>
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
