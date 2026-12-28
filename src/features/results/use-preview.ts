import { useEffect, useState } from "react";
import { query } from "@/engine/engine";
import { parseEngineError } from "./engine-error";

/** The one row a preview query gives, or how it's getting on. */
export type Preview =
  | { state: "checking" }
  | { state: "done"; row: Record<string, unknown> }
  | { state: "failed"; message: string };

/** Runs `sql` whenever it changes, for a form that says what it will do first; null runs nothing. */
export function usePreview(sql: string | null): Preview | null {
  const [latest, setLatest] = useState<{ sql: string; preview: Preview } | null>(null);
  useEffect(() => {
    if (sql === null) return;
    let current = true;
    const settle = (preview: Preview) => current && setLatest({ sql, preview });
    settle({ state: "checking" });
    query(sql).then(
      (result) => settle({ state: "done", row: result.toArray()[0] ?? {} }),
      (error: unknown) =>
        settle({
          state: "failed",
          message: parseEngineError(error instanceof Error ? error : new Error(String(error)), sql)
            .message,
        }),
    );
    return () => {
      current = false;
    };
  }, [sql]);
  if (sql === null) return null;
  // Never what an earlier query gave, which would be wrong until the new one starts.
  return latest?.sql === sql ? latest.preview : { state: "checking" };
}
