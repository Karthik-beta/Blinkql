// A query from a share link was written by someone else. Run as it stands, SQL can read files and
// web addresses, and can build those addresses from the loaded tables, which would send their
// data to another host. So a shared query that does more than read tables asks first.
import { query } from "@/engine/engine";
import { substituteParams } from "@/features/editor/params";
import { activeTab, getTabs, updateTab } from "@/features/editor/tabs";
import { readsOnlyLoadedTables } from "./loaded-tables-only";

/** Records the query a share link opened in the active tab, until it has been agreed to run. */
export function rememberSharedSql(sql: string): void {
  updateTab(activeTab().id, { shared: sql });
}

/** `sql` with the line breaks the editor gives it, whichever kind it was written with. */
const withEditorBreaks = (sql: string) => sql.replace(/\r\n?/g, "\n");

/** The tabs opened with a query that `sql` is, or is part of. */
function sharedTabs(sql: string) {
  const part = withEditorBreaks(sql.trim());
  return getTabs().tabs.filter(
    ({ shared }) => shared !== undefined && withEditorBreaks(shared).includes(part),
  );
}

/**
 * Calls `run` with `sql` and its parameters' values filled in, straight away unless `sql` is part
 * of a query someone else shared and does more than read tables. Then it asks first, and once
 * agreed to, that query doesn't ask again.
 */
export function runUnlessDeclined(
  sql: string,
  params: Record<string, string>,
  run: (sql: string) => void,
): void {
  const filledIn = substituteParams(sql, params);
  if (!sql.trim() || sharedTabs(sql).length === 0) {
    run(filledIn);
    return;
  }
  void agreedToRun(sql, filledIn).then((agreed) => {
    if (agreed) run(filledIn);
  });
}

async function agreedToRun(sql: string, filledIn: string): Promise<boolean> {
  const table = await query(
    `SELECT json_serialize_sql('${filledIn.replaceAll("'", "''")}') AS sql`,
  ).catch(() => null);
  const serialized = table?.getChild("sql")?.get(0);
  if (typeof serialized === "string" && readsOnlyLoadedTables(serialized)) return true;
  const agreed = window.confirm(
    "This query came from a share link. It reads files or web addresses, or changes settings, so it could send data from your tables to another website. Run it anyway?",
  );
  if (!agreed) return false;
  // Not for a longer query that holds this one, or the same one with other parameter values.
  const whole = withEditorBreaks(sql.trim());
  for (const { id, shared = "", params } of sharedTabs(sql)) {
    if (withEditorBreaks(shared.trim()) === whole && substituteParams(sql, params) === filledIn) {
      updateTab(id, { shared: undefined });
    }
  }
  return true;
}
