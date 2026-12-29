// The "Clean up" form of a results column: one tidy-up at a time, with a count of what it will do
// before it's added. Loaded when first opened.
import type { DataType } from "apache-arrow";
import { type FormEvent, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { statsKind } from "@/features/catalog/column-stats";
import { formatRows } from "@/features/results/format";
import { getGridView } from "@/features/results/grid-view";
import type { Result } from "@/features/results/result-store";
import { type Preview, usePreview } from "@/features/results/use-preview";
import { fieldClass } from "@/features/templates/TemplatesDialog";
import { addCleanUp } from "./add-step";
import {
  addStep,
  type CleanUp,
  type CleanUpKind,
  cleanUps,
  type DateOrder,
  type LetterCase,
  MAX_PARTS,
  previewSql,
  type TargetType,
  targetTypes,
} from "./clean-sql";

const count = new Intl.NumberFormat();

function describe(cleanUp: CleanUp, preview: Preview | null): string {
  if (preview === null) return "";
  if (preview.state === "checking") return "Checking the values…";
  if (preview.state === "failed") return `Couldn't check the values: ${preview.message}`;
  const { row } = preview;
  const total = Number(row.total);
  const affected = Number(row.affected);
  const of = `${count.format(affected)} of ${formatRows(total)}`;
  switch (cleanUp.kind) {
    case "trim":
    case "case":
      return `${of} will change.`;
    case "fill":
      return `${of} will be filled.`;
    case "split":
      return `Found “${cleanUp.at}” in ${of}. The most parts in one value is ${count.format(Number(row.most_parts))}.`;
    case "type": {
      const such = (examples: unknown) =>
        `such as ${[...((examples as Iterable<string> | null) ?? [])].map((value) => `“${value}”`).join(", ")}`;
      const failed =
        affected === 0
          ? "Every value can be converted."
          : `${of} can't be converted and will become NULL, ${such(row.examples)}.`;
      const lossy = Number(row.lossy ?? 0);
      if (lossy === 0) return failed;
      return `${failed} ${count.format(lossy)} of ${formatRows(total)} will lose digits or leading zeros, ${such(row.lossy_examples)}. Leave codes and long numbers as text.`;
    }
    case "duplicates":
      return `${formatRows(affected)} will be removed, leaving ${formatRows(total - affected)}.`;
  }
}

type Props = {
  column: { name: string; type: DataType };
  result: Result;
  onDone: () => void;
};

export function CleanForm({ column: { name, type }, result, onDone }: Props) {
  const id = useId();
  const column = { name, kind: statsKind(type) };
  const offered = cleanUps.filter(({ columns }) => !columns || columns.includes(column.kind));
  const [kind, setKind] = useState<CleanUpKind>(offered[0]?.kind ?? "duplicates");
  const [letterCase, setLetterCase] = useState<LetterCase>("upper");
  const [value, setValue] = useState(column.kind === "boolean" ? "false" : "");
  const [at, setAt] = useState(",");
  const [parts, setParts] = useState("2");
  const [to, setTo] = useState<TargetType>(column.kind === "text" ? "DOUBLE" : "VARCHAR");
  const [dateOrder, setDateOrder] = useState<DateOrder>("year");
  const [same, setSame] = useState<"column" | "row">("row");

  const choices: Record<CleanUpKind, CleanUp> = {
    trim: { kind: "trim" },
    case: { kind: "case", to: letterCase },
    fill: { kind: "fill", value },
    split: { kind: "split", at, parts: Number(parts) },
    type: { kind: "type", to, dateOrder },
    duplicates: { kind: "duplicates", same },
  };
  const cleanUp = choices[kind];
  const { sql } = getGridView();
  let checkSql: string | null = null;
  let reason: string | null = null;
  try {
    checkSql = previewSql(sql, cleanUp, column);
    addStep(sql, cleanUp, column, result.columns);
  } catch (error) {
    reason = error instanceof Error ? error.message : String(error);
  }
  const preview = usePreview(checkSql);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (reason !== null) return;
    addCleanUp(result, cleanUp, column);
    onDone();
  };

  const field = (key: string) => ({ id: `${id}-${key}`, className: fieldClass });
  const select = <T extends string>(
    key: string,
    label: string,
    chosen: T,
    choose: (value: T) => void,
    options: readonly (readonly [T, string])[],
  ) => (
    <>
      <label htmlFor={`${id}-${key}`}>{label}</label>
      <select {...field(key)} value={chosen} onChange={(event) => choose(event.target.value as T)}>
        {options.map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    </>
  );

  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-3">
      <DialogTitle>Clean up {name}</DialogTitle>
      <DialogDescription>
        Adds a step to the SQL, for the whole result. The file isn't changed, and you can edit or
        remove the step in the editor.
      </DialogDescription>
      <div className="grid grid-cols-[8rem_1fr] items-center gap-2">
        {select(
          "kind",
          "What to do",
          kind,
          setKind,
          offered.map(({ kind, label }) => [kind, label] as const),
        )}
        {kind === "case" &&
          select("case", "Change to", letterCase, setLetterCase, [
            ["upper", "UPPER CASE"],
            ["lower", "lower case"],
            ["words", "Capitalise Each Word"],
          ])}
        {kind === "fill" &&
          (column.kind === "boolean" ? (
            select("value", "Fill with", value, setValue, [
              ["false", "false"],
              ["true", "true"],
            ])
          ) : (
            <>
              <label htmlFor={`${id}-value`}>Fill with</label>
              <input
                {...field("value")}
                type={
                  column.kind === "temporal" ? "date" : column.kind === "number" ? "number" : "text"
                }
                step="any"
                value={value}
                onChange={(event) => setValue(event.currentTarget.value)}
              />
            </>
          ))}
        {kind === "split" && (
          <>
            <label htmlFor={`${id}-at`}>Split at</label>
            <input
              {...field("at")}
              value={at}
              onChange={(event) => setAt(event.currentTarget.value)}
            />
            <label htmlFor={`${id}-parts`}>Number of columns</label>
            <input
              {...field("parts")}
              type="number"
              min={2}
              max={MAX_PARTS}
              value={parts}
              onChange={(event) => setParts(event.currentTarget.value)}
            />
          </>
        )}
        {kind === "type" &&
          select(
            "type",
            "Change to",
            to,
            setTo,
            targetTypes
              .filter(({ type }) => type !== "VARCHAR" || column.kind !== "text")
              .map(({ type, label }) => [type, label] as const),
          )}
        {kind === "type" &&
          to === "DATE" &&
          column.kind === "text" &&
          select("order", "Dates look like", dateOrder, setDateOrder, [
            ["year", "2026-12-31"],
            ["day", "31/12/2026 (day first)"],
            ["month", "12/31/2026 (month first)"],
          ])}
        {kind === "duplicates" &&
          select("same", "Duplicates have", same, setSame, [
            ["row", "the same value in every column"],
            ["column", `the same ${name}`],
          ])}
      </div>
      {kind === "split" && (
        <p className="text-muted-foreground">
          {name} stays, and the new columns go at the end. Parts beyond the last column are left
          out.
        </p>
      )}
      {kind === "duplicates" && (
        <p className="text-muted-foreground">
          The first of each is kept.{same === "column" && ` Rows with a blank ${name} all stay.`}
        </p>
      )}
      <p
        role="status"
        className={preview?.state === "failed" ? "text-destructive" : "text-muted-foreground"}
      >
        {describe(cleanUp, preview)}
      </p>
      <div className="flex items-center justify-end gap-2">
        {reason !== null && (
          <p id={`${id}-reason`} className="mr-auto text-muted-foreground">
            {reason}
          </p>
        )}
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button
          type="submit"
          disabled={reason !== null || preview?.state === "failed"}
          aria-describedby={reason === null ? undefined : `${id}-reason`}
        >
          Add step
        </Button>
      </div>
    </form>
  );
}
