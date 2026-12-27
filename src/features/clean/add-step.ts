import { completeQuery } from "@/features/editor/earlier-queries";
import { replaceEditorContents } from "@/features/editor/insert";
import { activeTab, addTab } from "@/features/editor/tabs";
import { getGridView } from "@/features/results/grid-view";
import { canUseGridTools, runGridView } from "@/features/results/query-run";
import type { Result } from "@/features/results/result-store";
import { addStep, type CleanColumn, type CleanUp } from "./clean-sql";

/**
 * Adds a step that does `cleanUp` to the query behind `result`, and runs it. The query is changed
 * where it is if the active tab still holds it, keeping its $parameters and the names of the
 * earlier tabs it reads; otherwise, such as when only a selection was run, the steps go in a new
 * tab, so nothing the user wrote is replaced.
 */
export function addCleanUp(result: Result, cleanUp: CleanUp, column: CleanColumn): void {
  if (!canUseGridTools(result.id)) return;
  const { sql: ran, sort } = getGridView();
  const tab = activeTab();
  const inPlace = completeQuery(tab.sql, tab.params).sql.trim() === ran.trim();
  const sql = addStep(inPlace ? tab.sql : ran, cleanUp, column, result.columns, sort);
  if (inPlace) replaceEditorContents(sql);
  else addTab(sql);
  runGridView(result.id, (view) => ({
    ...view,
    sql: inPlace ? completeQuery(sql, tab.params).sql : sql,
    // The column's own filter was for its values as they were.
    filters: view.filters.filter((filter) => filter.column !== column.name),
  }));
}
