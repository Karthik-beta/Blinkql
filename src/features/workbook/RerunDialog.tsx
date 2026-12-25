// "Re-run a workbook on a new file": matches the tables a workbook's queries were written for to
// tables that are loaded now. It makes views and runs none of the queries, so a query that needs
// agreeing to first still asks when it's run.
import { type FormEvent, useId, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  type CreatedTable,
  createView,
  getCatalog,
  type ImportedTable,
  subscribeToCatalog,
} from "@/features/catalog/catalog";
import { focusEditor } from "@/features/editor/insert";
import { parseEngineError } from "@/features/results/engine-error";
import { TableFields } from "@/features/templates/TemplatesContent";
import type { Mapping } from "@/features/templates/template";
import {
  matchColumns,
  matchedSelect,
  matchProblems,
  matchTable,
  sameColumns,
  tableNamed,
  type WantedTable,
  wantedTable,
} from "./rerun";
import { setWorkbookNotice } from "./workbook-files";
import { openedTables } from "./workbook-tabs";

/** A table whose name is in use, which is never replaced, and how to free the name. */
function LoadedTable({
  wanted,
  table,
}: {
  wanted: WantedTable;
  table: ImportedTable | CreatedTable;
}) {
  const columns = sameColumns(wanted, table);
  const missing = wanted.columns.filter(({ key }) => !(key in columns));
  const changed = matchProblems(wanted, { table: table.name, columns }, table).filter(
    ({ column = "" }) => column in columns,
  );
  const imported = "source" in table;
  return (
    <section className="flex flex-col gap-1 rounded-md border p-3">
      <h3 className="font-medium">{wanted.label}</h3>
      {missing.length === 0 ? (
        <p>
          Already loaded. To read another file instead, {imported ? "forget" : "drop"} {table.name}{" "}
          under Tables first.
        </p>
      ) : (
        <p>
          A table with this name is loaded, but without{" "}
          {missing.map(({ label }) => label).join(", ")}. It won't be replaced. To match its
          columns,{" "}
          {imported
            ? `import its file again, so it gets another name, then forget ${table.name} under Tables.`
            : `drop ${table.name} under Tables first.`}
        </p>
      )}
      {changed.map(({ column, message }) => (
        <p key={column} className="text-destructive">
          {message}
        </p>
      ))}
    </section>
  );
}

function RerunForm({ onDone }: { onDone: () => void }) {
  const id = useId();
  const catalog = useSyncExternalStore(subscribeToCatalog, getCatalog);
  const [allWanted] = useState(() => openedTables().map(wantedTable));
  // What the user chose; the rest follows the catalog, as a file may still be importing.
  const [chosen, setChosen] = useState<Record<string, Mapping[string] | undefined>>({});
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rows = allWanted.map((wanted) => {
    const loaded = tableNamed(wanted.label, catalog);
    const mapped = wanted.key in chosen ? chosen[wanted.key] : matchTable(wanted, catalog.tables);
    const table = catalog.tables.find(({ name }) => name === mapped?.table);
    return { wanted, loaded, match: mapped && table && { mapped, table } };
  });
  const matches = rows.flatMap(({ wanted, loaded, match }) =>
    !loaded && match ? [{ wanted, ...match }] : [],
  );
  let reason: string | null = null;
  if (rows.length === 0) reason = "The open queries don't use any tables from a workbook.";
  else if (rows.every(({ loaded }) => loaded)) reason = "There's no table left to match.";
  else if (catalog.tables.length === 0) reason = "Import the new file first.";
  else if (matches.length === 0) reason = "Choose a table to read.";

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (working || matches.length === 0) return;
    setWorking(true);
    setError(null);
    try {
      for (const { wanted, mapped, table } of matches) {
        await createView(wanted.label, matchedSelect(wanted, mapped, table));
      }
      const pairs = matches.map(({ wanted, table }) => `${wanted.label} now reads ${table.name}`);
      setWorkbookNotice(
        `Until you reload the page, ${pairs.join(", and ")}. Run the queries when you're ready.`,
      );
      onDone();
    } catch (problem) {
      setError(
        problem instanceof Error
          ? parseEngineError(problem, "", { preservePlainText: true }).message
          : String(problem),
      );
      setWorking(false);
    }
  };

  return (
    <form noValidate className="flex flex-col gap-3" onSubmit={submit}>
      {rows.map(({ wanted, loaded, match }) =>
        loaded ? (
          <LoadedTable key={wanted.key} wanted={wanted} table={loaded} />
        ) : (
          <TableFields
            key={wanted.key}
            wanted={wanted}
            mapped={match?.mapped}
            tables={catalog.tables}
            problems={match ? matchProblems(wanted, match.mapped, match.table) : []}
            match={(table) => matchColumns(wanted, table)}
            onChange={(mapped) => setChosen((current) => ({ ...current, [wanted.key]: mapped }))}
          />
        ),
      )}
      {error !== null && (
        <p role="alert" className="text-destructive">
          Couldn't match the tables: {error}
        </p>
      )}
      <div className="flex items-center justify-end gap-2">
        {reason !== null && (
          <p id={`${id}-reason`} className="mr-auto text-muted-foreground">
            {reason}
          </p>
        )}
        <DialogClose render={<Button variant="outline" size="sm" />}>Cancel</DialogClose>
        <Button
          type="submit"
          size="sm"
          disabled={working || matches.length === 0}
          aria-describedby={reason === null ? undefined : `${id}-reason`}
        >
          Use these tables
        </Button>
      </div>
    </form>
  );
}

export function RerunDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const done = useRef(false);
  // The notice that says it's done replaces the one whose button may have opened the dialog.
  const returnFocus = () => {
    if (!done.current) return true;
    done.current = false;
    queueMicrotask(focusEditor);
    return false;
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent finalFocus={returnFocus} className="max-h-[85dvh] max-w-xl overflow-y-auto">
        <DialogTitle>Re-run a workbook on a new file</DialogTitle>
        <DialogDescription>
          Choose the table each of the workbook's tables should read now, and match its columns.
          This makes SQL views, which last until you reload the page. It doesn't change or run your
          queries.
        </DialogDescription>
        <RerunForm
          onDone={() => {
            done.current = true;
            onOpenChange(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
