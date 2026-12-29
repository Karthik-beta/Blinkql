// A query from a share link or a workbook was written by someone else. Run as it stands, SQL can
// read files and web addresses, and can build those addresses from the loaded tables, which would
// send their data to another host. So a shared query that does more than read tables asks first.
import { query } from "@/engine/engine";
import { type CompleteQuery, completeQuery } from "@/features/editor/earlier-queries";
import { substituteParams } from "@/features/editor/params";
import { activeTab, addTab, getTabs, type QueryTab, updateTab } from "@/features/editor/tabs";
import { agreeToSavedQuery } from "@/features/history/history";
import { readsOnlyLoadedTables } from "./loaded-tables-only";

/** `sql` without its white space, which the editor's line breaks and Format SQL change. */
const squeezed = (sql: string) => sql.replace(/\s+/g, "");

/**
 * Records that someone else wrote `sql`, about to open in the active tab, until it has been agreed
 * to run. Adds a tab if the active one was opened with another shared query, which undo can restore.
 */
export function rememberSharedSql(sql: string): void {
  const { shared } = activeTab();
  if (shared !== undefined) {
    if (squeezed(shared).includes(squeezed(sql))) return;
    addTab();
  }
  updateTab(activeTab().id, { shared: sql });
}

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
  const parts = [{ sql, params }, ...complete.earlier];
  if (!parts.some(isShared)) {
    run(complete);
    return;
  }
  void readsOnlyTables(complete).then((harmless) => {
    if (harmless || agreedToRun(parts)) run(complete);
  });
}

/**
 * The complete queries of `tabs`, to run as a notebook, or null if the user declined one or
 * `signal` was aborted. Each that someone else shared is checked, and asked about, as runUnlessDeclined() does, before any
 * has run.
 */
export async function completeUnlessDeclined(
  tabs: readonly QueryTab[],
  signal: AbortSignal,
): Promise<CompleteQuery[] | null> {
  // All completed, and their shared parts found, before the first check: a tab edited or closed
  // while the checks run no longer shows that its query was shared.
  const queries = tabs.map((tab) => {
    const complete = completeQuery(tab.sql, tab.params, tab.id);
    const parts = [tab, ...complete.earlier];
    return { complete, parts, shared: parts.filter(isShared) };
  });
  const agreed = new Set<Part>();
  for (const { complete, parts, shared } of queries) {
    if (shared.every((part) => agreed.has(part)) || (await readsOnlyTables(complete))) continue;
    if (signal.aborted || !agreedToRun(parts)) return null;
    for (const part of parts) agreed.add(part);
  }
  return queries.map(({ complete }) => complete);
}

type Part = { sql: string; params: Record<string, string> };

/** Whether `sql` is, or is part of, a query someone else wrote that is open in a tab. */
export function isShared({ sql }: Pick<Part, "sql">): boolean {
  return sql.trim() !== "" && sharedTabs(sql).length > 0;
}

async function readsOnlyTables(complete: CompleteQuery): Promise<boolean> {
  const table = await query(
    `SELECT json_serialize_sql('${complete.sql.replaceAll("'", "''")}') AS sql`,
  ).catch(() => null);
  const serialized = table?.getChild("sql")?.get(0);
  return typeof serialized === "string" && readsOnlyLoadedTables(serialized);
}

/** Asks whether a query made of `parts` may run. */
function agreedToRun(parts: readonly Part[]): boolean {
  const agreed = window.confirm(
    "This query came from a share link or a workbook. It reads files or web addresses, or changes settings, so it could send data from your tables to another website. Run it anyway?",
  );
  if (!agreed) return false;
  // Only for a tab that was opened with just this query and has these parameter values. Undo can
  // bring back the rest of a longer one.
  for (const { sql, params } of parts) {
    const whole = sql.trim();
    agreeToSavedQuery(whole);
    const filledIn = substituteParams(sql, params);
    for (const tab of sharedTabs(sql)) {
      const isWhole = squeezed(tab.shared ?? "") === squeezed(whole);
      if (isWhole && substituteParams(sql, tab.params) === filledIn) {
        updateTab(tab.id, { shared: undefined });
      }
    }
  }
  return true;
}
