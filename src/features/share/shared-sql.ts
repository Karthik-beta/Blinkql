// A query from a share link or a workbook was written by someone else. Run as it stands, SQL can
// read files and web addresses, and can build those addresses from the loaded tables, which would
// send their data to another host. So a shared query that does more than read tables asks first.
import { query } from "@/engine/engine";
import { type CompleteQuery, completeQuery } from "@/features/editor/earlier-queries";
import { substituteParams } from "@/features/editor/params";
import { activeTab, getTabs, updateTab } from "@/features/editor/tabs";
import { readsOnlyLoadedTables } from "./loaded-tables-only";

/** Records the query a share link opened in the active tab, until it has been agreed to run. */
export function rememberSharedSql(sql: string): void {
  updateTab(activeTab().id, { shared: sql });
}

/** `sql` without its white space, which the editor's line breaks and Format SQL change. */
const squeezed = (sql: string) => sql.replace(/\s+/g, "");

/** The tabs opened with a query that `sql` is, or is part of. */
function sharedTabs(sql: string) {
  const part = squeezed(sql);
  return getTabs().tabs.filter(
    ({ shared }) => shared !== undefined && squeezed(shared).includes(part),
  );
}

/**
 * Calls `run` with the active tab's `sql` made complete (features/editor/earlier-queries.ts),
 * straight away unless it or an earlier query it reads is part of a query someone else shared, and
 * they do more than read tables. Then it asks first, and once agreed to, they don't ask again.
 */
export function runUnlessDeclined(
  sql: string,
  params: Record<string, string>,
  run: (complete: CompleteQuery) => void,
): void {
  // Checked with the values filled in, since a workbook's author chose those too.
  const complete = completeQuery(sql, params);
  const parts = [sql, ...complete.earlier.map((tab) => tab.sql)];
  if (!sql.trim() || !parts.some((part) => sharedTabs(part).length > 0)) {
    run(complete);
    return;
  }
  void agreedToRun(complete, [{ sql, params }, ...complete.earlier]).then((agreed) => {
    if (agreed) run(complete);
  });
}

type Part = { sql: string; params: Record<string, string> };

/** Whether `complete`, which is made of `parts`, may run. */
async function agreedToRun(complete: CompleteQuery, parts: readonly Part[]): Promise<boolean> {
  const table = await query(
    `SELECT json_serialize_sql('${complete.sql.replaceAll("'", "''")}') AS sql`,
  ).catch(() => null);
  const serialized = table?.getChild("sql")?.get(0);
  if (typeof serialized === "string" && readsOnlyLoadedTables(serialized)) return true;
  const agreed = window.confirm(
    "This query came from a share link or a workbook. It reads files or web addresses, or changes settings, so it could send data from your tables to another website. Run it anyway?",
  );
  if (!agreed) return false;
  // Only for a tab that holds, or was opened with, just this query and these parameter values.
  for (const { sql, params } of parts) {
    const whole = sql.trim();
    const filledIn = substituteParams(sql, params);
    for (const tab of sharedTabs(sql)) {
      const isWhole = tab.sql.trim() === whole || tab.shared?.trim() === whole;
      if (isWhole && substituteParams(sql, tab.params) === filledIn) {
        updateTab(tab.id, { shared: undefined });
      }
    }
  }
  return true;
}
