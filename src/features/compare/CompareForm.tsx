// The "Compare tables" form: says how two tables or query results differ, in their columns, their
// rows and their values, then lists the differences with a query in a new tab. Loaded when first
// opened.
import { type FormEvent, useId, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { query } from "@/engine/engine";
import { isSingleRead } from "@/engine/read-only";
import { getCatalog, rowsSql, subscribeToCatalog } from "@/features/catalog/catalog";
import { withoutFinalSemicolon } from "@/features/charts/chart-sql";
import { addTab, getTabs, subscribeToTabs } from "@/features/editor/tabs";
import { showQuery } from "@/features/notebook/view";
import { parseEngineError } from "@/features/results/engine-error";
import { runQuery } from "@/features/results/query-run";
import { type Preview, usePreview } from "@/features/results/use-preview";
import { completeUnlessDeclined } from "@/features/share/shared-sql";
import { fieldClass } from "@/features/templates/TemplatesDialog";
import { compareSql, countsSql, differencesSql, matchColumns, type Side } from "./compare-sql";

/** What's chosen on one side: a table's or tab's `id`, and what it holds once that's known. */
type Choice = { id: string; side?: Side; error?: string };

const count = new Intl.NumberFormat();

function rows(n: number): string {
  return `${count.format(n)} ${n === 1 ? "row" : "rows"}`;
}

/** The columns a query gives, which only the engine can tell. */
async function describeQuery(label: string, sql: string): Promise<Side> {
  const described = await query(`DESCRIBE SELECT * FROM (\n${withoutFinalSemicolon(sql)}\n)`);
  const columns = described
    .toArray()
    .map((row) => ({ name: String(row.column_name), type: String(row.column_type) }));
  return { label, sql, columns };
}

/** Why the differences can't be listed, or null when they can. `counts` and `differences` are of the chosen sides. */
function blocked(
  first: Side,
  second: Side,
  counts: Preview | null,
  differences: Preview | null,
): string | null {
  if (counts?.state !== "done") return "";
  for (const [side, repeated] of [
    [first, counts.row.first_repeated],
    [second, counts.row.second_repeated],
  ] as const) {
    if (Number(repeated) > 0) {
      return `The ticked columns don't identify a row: ${side.label} has more than one row with the same values in them. Tick more columns, or none to compare whole rows.`;
    }
  }
  if (differences?.state !== "done") return null;
  const { only_first, only_second, changed } = differences.row;
  const none = [only_first, only_second, changed].every((n) => Number(n) === 0);
  return none ? "There are no differences to list." : null;
}

function describeRows(
  first: Side,
  second: Side,
  counts: Preview | null,
  differences: Preview | null,
  wholeRows: boolean,
): string {
  const failed = [counts, differences].find((preview) => preview?.state === "failed");
  if (failed?.state === "failed") return `Couldn't compare them: ${failed.message}`;
  if (counts?.state !== "done") return counts ? "Counting rows…" : "";
  const totals = `${first.label} has ${rows(Number(counts.row.first_total))} and ${second.label} has ${rows(Number(counts.row.second_total))}.`;
  if (wholeRows) return `${totals} Whole rows are compared when you list the differences.`;
  if (!differences) return totals;
  if (differences.state !== "done") return `${totals} Looking for differences…`;
  const [onlyFirst, onlySecond, changed] = [
    differences.row.only_first,
    differences.row.only_second,
    differences.row.changed,
  ].map(Number) as [number, number, number];
  if (onlyFirst + onlySecond + changed === 0) {
    return `${totals} Every row is the same in the columns they share.`;
  }
  const only = `${rows(onlyFirst)} only in the first, ${rows(onlySecond)} only in the second`;
  return `${totals} ${only}${changed > 0 ? `, ${rows(changed)} changed` : ""}.`;
}

export function CompareForm({ onRun }: { onRun: () => void }) {
  const id = useId();
  const catalog = useSyncExternalStore(subscribeToCatalog, getCatalog);
  const { tabs } = useSyncExternalStore(subscribeToTabs, getTabs);
  const tables = [...catalog.tables, ...catalog.created];
  const queries = tabs.filter(({ sql }) => isSingleRead(sql));

  const tableChoice = (name: string | undefined): Choice => {
    const table = tables.find((other) => other.name === name);
    if (!table) return { id: "" };
    const side = { label: table.name, sql: rowsSql(table.name), columns: table.columns };
    return { id: `table:${table.name}`, side };
  };
  const [first, setFirst] = useState(() => tableChoice(tables[0]?.name));
  const [second, setSecond] = useState(() => tableChoice(tables[1]?.name));
  // Until columns are ticked, the first one both sides have.
  const [ticked, setTicked] = useState<readonly string[] | null>(null);

  const choose = (chosen: string, set: typeof setFirst) => {
    setTicked(null);
    const tab = queries.find((other) => `tab:${other.id}` === chosen);
    if (!tab) {
      set(tableChoice(chosen.replace(/^table:/, "")));
      return;
    }
    set({ id: chosen });
    const settle = (result: Partial<Choice>) =>
      set((current) => (current.id === chosen ? { id: chosen, ...result } : current));
    // Even reading the query's columns can open the files it names, so a shared one asks first.
    void completeUnlessDeclined([tab], new AbortController().signal).then((queries) => {
      const sql = queries?.[0]?.sql;
      if (sql === undefined) return;
      describeQuery(tab.name, sql).then(
        (side) => settle({ side }),
        (error: unknown) =>
          settle({
            error: parseEngineError(error instanceof Error ? error : new Error(String(error)), sql)
              .message,
          }),
      );
    });
  };

  const sides = first.side && second.side ? ([first.side, second.side] as const) : null;
  const columns = sides && matchColumns(...sides);
  const keys = ticked ?? columns?.shared.slice(0, 1).map((column) => column.first.name) ?? [];
  const comparable = columns !== null && columns.shared.length > 0;
  const counts = usePreview(sides && comparable ? countsSql(...sides, keys) : null);
  const unique =
    counts?.state === "done" &&
    Number(counts.row.first_repeated) + Number(counts.row.second_repeated) === 0;
  // Comparing whole rows can take many seconds, and other queries would wait for it.
  const wholeRows = keys.length === 0;
  const differences = usePreview(
    sides && unique && !wholeRows ? differencesSql(...sides, keys) : null,
  );

  let reason: string | null;
  if (first.error ?? second.error) reason = `Couldn't read a query: ${first.error ?? second.error}`;
  else if (!sides) reason = "Choose two tables or queries.";
  else if (!comparable) reason = "They have no columns with the same name.";
  else reason = blocked(...sides, counts, differences);

  const run = (event: FormEvent) => {
    event.preventDefault();
    if (!sides || reason !== null) return;
    const sql = compareSql(...sides, keys);
    // In a tab of its own, so a query that's being compared isn't replaced.
    showQuery();
    addTab(sql);
    void runQuery(sql);
    onRun();
  };

  const select = (label: string, name: string, choice: Choice, set: typeof setFirst) => (
    <>
      <label htmlFor={`${id}-${name}`}>{label}</label>
      <select
        id={`${id}-${name}`}
        className={fieldClass}
        value={choice.id}
        onChange={(event) => choose(event.target.value, set)}
      >
        <option value="">Choose a table or query</option>
        {tables.length > 0 && (
          <optgroup label="Tables">
            {tables.map((table) => (
              <option key={table.name} value={`table:${table.name}`}>
                {table.name}
              </option>
            ))}
          </optgroup>
        )}
        {queries.length > 0 && (
          <optgroup label="Query tabs">
            {queries.map((tab) => (
              <option key={tab.id} value={`tab:${tab.id}`}>
                {tab.name}
              </option>
            ))}
          </optgroup>
        )}
      </select>
    </>
  );

  const retyped = columns?.shared.filter((column) => column.first.type !== column.second.type);
  const names = (list: Side["columns"]) => list.map(({ name }) => name).join(", ");

  return (
    <>
      <DialogTitle>Compare tables</DialogTitle>
      <DialogDescription>
        See what changed between two tables or query results, such as last month's file and this
        month's. The SQL that lists the differences opens in a new tab and runs.
      </DialogDescription>
      <form noValidate className="flex flex-col gap-3" onSubmit={run}>
        <div className="grid grid-cols-[8rem_1fr] items-center gap-2">
          {select("First", "first", first, setFirst)}
          {select("Second", "second", second, setSecond)}
        </div>

        {sides && columns && comparable && (
          <>
            <fieldset className="flex min-w-0 flex-col gap-1 rounded-md border p-3">
              <legend className="px-1 font-medium">Columns that identify a row</legend>
              <p className="text-muted-foreground">
                Tick those whose values belong to one row only, such as an order number. With none
                ticked, whole rows are compared.
              </p>
              <ul className="flex max-h-36 flex-col overflow-y-auto">
                {columns.shared.map(({ first: { name, type } }) => (
                  <li key={name}>
                    <label className="flex min-h-6 items-center gap-2">
                      <input
                        type="checkbox"
                        checked={keys.includes(name)}
                        onChange={(event) =>
                          setTicked(
                            event.currentTarget.checked
                              ? [...keys, name]
                              : keys.filter((other) => other !== name),
                          )
                        }
                      />
                      <span className="font-mono">{name}</span>
                      <span className="text-muted-foreground">{type}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>

            <section aria-labelledby={`${id}-columns`} className="flex flex-col gap-1">
              <h3 id={`${id}-columns`} className="font-medium">
                Columns
              </h3>
              <ul className="flex flex-col gap-1 break-words text-muted-foreground">
                {columns.onlyFirst.length > 0 && (
                  <li>
                    Only in {sides[0].label}: {names(columns.onlyFirst)}
                  </li>
                )}
                {columns.onlySecond.length > 0 && (
                  <li>
                    Only in {sides[1].label}: {names(columns.onlySecond)}
                  </li>
                )}
                {retyped?.map((column) => (
                  <li key={column.first.name}>
                    {column.first.name} is {column.first.type} in {sides[0].label} and{" "}
                    {column.second.type} in {sides[1].label}
                  </li>
                ))}
                {columns.onlyFirst.length + columns.onlySecond.length + (retyped?.length ?? 0) ===
                  0 && <li>Both have the same columns.</li>}
              </ul>
            </section>
          </>
        )}

        <p role="status" className="text-muted-foreground">
          {sides && describeRows(...sides, counts, differences, wholeRows)}
        </p>

        <div className="flex items-center justify-end gap-2">
          {reason && (
            <p id={`${id}-reason`} className="mr-auto min-w-0 break-words text-muted-foreground">
              {reason}
            </p>
          )}
          <DialogClose render={<Button variant="outline" size="sm" />}>Cancel</DialogClose>
          <Button
            type="submit"
            size="sm"
            disabled={reason !== null}
            aria-describedby={reason ? `${id}-reason` : undefined}
          >
            List differences
          </Button>
        </div>
      </form>
    </>
  );
}
