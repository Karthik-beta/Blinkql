// Points a workbook's queries at a new file. Their SQL stays as written: a view with the name of
// the table they were written for reads the new table, and gives its columns their old names.
import type { Catalog, CreatedTable, ImportedTable } from "@/features/catalog/catalog";
import { nameKey, quoteIdentifier } from "@/features/catalog/formats";
import {
  type CatalogTable,
  columnTypeOf,
  fitsType,
  type Mapping,
  type MappingProblem,
  normalise,
} from "@/features/templates/template";
import type { WorkbookTable } from "./workbook";

/** A workbook's table as the mapping form takes it. Keyed by position, as a name can be any text. */
export type WantedTable = {
  key: string;
  label: string;
  columns: { key: string; label: string; type: string }[];
};

type Mapped = Mapping[string];

export function wantedTable({ name, columns }: WorkbookTable, index: number): WantedTable {
  return {
    key: `t${index}`,
    label: name,
    columns: Object.entries(columns).map(([label, type], i) => ({ key: `c${i}`, label, type })),
  };
}

/** The table or view that SQL finds under `name`, if there is one. */
export function tableNamed(
  name: string,
  { tables, created }: Pick<Catalog, "tables" | "created">,
): ImportedTable | CreatedTable | undefined {
  return [...tables, ...created].find((table) => nameKey(table.name) === nameKey(name));
}

/** The columns of `table` that SQL finds under the wanted names, by the wanted column's key. */
export function sameColumns(wanted: WantedTable, table: CatalogTable): Record<string, string> {
  const names = new Map(table.columns.map(({ name }) => [nameKey(name), name]));
  return Object.fromEntries(
    wanted.columns.flatMap(({ key, label }) => {
      const name = names.get(nameKey(label));
      return name === undefined ? [] : [[key, name]];
    }),
  );
}

/** Whether any of `tables` isn't loaded with all its columns. */
export function needsMatching(tables: readonly WorkbookTable[], catalog: Catalog): boolean {
  return tables.map(wantedTable).some((wanted) => {
    const table = tableNamed(wanted.label, catalog);
    return !table || Object.keys(sameColumns(wanted, table)).length < wanted.columns.length;
  });
}

/**
 * The columns of `table` that match the wanted ones: those with the same name, then those whose
 * names differ only in case, spaces, underscores and hyphens, unless more than one could match.
 */
export function matchColumns(wanted: WantedTable, table: CatalogTable): Record<string, string> {
  const same = sameColumns(wanted, table);
  const used = new Set(Object.values(same));
  const unmatched = wanted.columns.filter(({ key }) => !(key in same));
  const like = <T>(items: readonly T[], name: string, nameOf: (item: T) => string) =>
    items.filter((item) => normalise(nameOf(item)) === normalise(name));
  const free = table.columns.filter(({ name }) => !used.has(name));
  const similar = unmatched.flatMap(({ key, label }) => {
    const [match, other] = like(free, label, ({ name }) => name);
    if (!match || other || like(unmatched, label, (column) => column.label).length > 1) return [];
    return [[key, match.name]];
  });
  return { ...same, ...Object.fromEntries(similar) };
}

/** The table that matches most of the wanted columns, unless two match equally many. */
export function matchTable(
  wanted: WantedTable,
  tables: readonly CatalogTable[],
): Mapped | undefined {
  const [best, next] = tables
    .map((table) => ({ table: table.name, columns: matchColumns(wanted, table) }))
    .map((mapped) => ({ mapped, count: Object.keys(mapped.columns).length }))
    .sort((a, b) => b.count - a.count);
  return best && best.count > (next?.count ?? 0) ? best.mapped : undefined;
}

/** What to know about `mapped` before using it: columns left out, and types that changed. */
export function matchProblems(
  wanted: WantedTable,
  mapped: Mapped,
  table: CatalogTable,
): MappingProblem[] {
  return wanted.columns.flatMap(({ key, label, type }) => {
    const found = table.columns.find(({ name }) => name === mapped.columns[key]);
    const kind = columnTypeOf(type);
    let message: string;
    if (!found) message = `Queries that use ${label} will fail.`;
    else if (kind ? fitsType(kind, found.type) : type === found.type) return [];
    else message = `${label} was ${type} in the workbook, and ${found.name} is ${found.type}.`;
    return [{ table: wanted.key, column: key, message }];
  });
}

/** Reads the mapped table with its matched columns under their old names, then its other columns. */
export function matchedSelect(wanted: WantedTable, mapped: Mapped, table: CatalogTable): string {
  const matched = wanted.columns.flatMap(({ key, label }) => {
    const name = mapped.columns[key];
    return name ? [{ name, label }] : [];
  });
  // A column that already has a matched column's old name gives way to it.
  const taken = new Set(matched.flatMap(({ name, label }) => [nameKey(name), nameKey(label)]));
  const columns = [
    ...matched.map(({ name, label }) => `${quoteIdentifier(name)} AS ${quoteIdentifier(label)}`),
    ...table.columns
      .filter(({ name }) => !taken.has(nameKey(name)))
      .map(({ name }) => quoteIdentifier(name)),
  ];
  return `SELECT ${columns.join(", ")} FROM ${quoteIdentifier(table.name)}`;
}
