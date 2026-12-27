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
  const [preview, setPreview] = useState<Preview | null>(null);
  useEffect(() => {
    if (sql === null) {
      setPreview(null);
      return;
    }
    let current = true;
    setPreview({ state: "checking" });
    query(sql).then(
      (result) => current && setPreview({ state: "done", row: result.toArray()[0] ?? {} }),
      (error: unknown) =>
        current &&
        setPreview({
          state: "failed",
          message: parseEngineError(error instanceof Error ? error : new Error(String(error)), sql)
            .message,
        }),
    );
    return () => {
      current = false;
    };
  }, [sql]);
  return preview;
}
