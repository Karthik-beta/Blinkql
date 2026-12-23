/**
 * Whether a query, as DuckDB's `json_serialize_sql` describes it, only reads tables. False for a
 * statement other than SELECT (SET, ATTACH, COPY and so on, which can't be serialised), a table
 * function such as `read_csv` or `query`, and a file path or URL in place of a table name.
 */
export function readsOnlyLoadedTables(serialized: string): boolean {
  const parsed = JSON.parse(serialized) as { error: boolean };
  const onlyTables = (node: unknown): boolean => {
    if (typeof node !== "object" || node === null) return true;
    const { type, catalog_name, schema_name, table_name } = node as Record<string, unknown>;
    if (type === "TABLE_FUNCTION") return false;
    // DuckDB joins the parts of a name with dots before it looks for a file.
    if (type === "BASE_TABLE" && /[:/]/.test(`${catalog_name}.${schema_name}.${table_name}`)) {
      return false;
    }
    return Object.values(node).every(onlyTables);
  };
  return !parsed.error && onlyTables(parsed);
}
