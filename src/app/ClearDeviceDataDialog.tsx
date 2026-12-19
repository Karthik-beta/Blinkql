import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { clearDeviceData } from "./clear-device-data";

type State = "confirm" | "clearing" | { error: string };

export function ClearDeviceDataDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [state, setState] = useState<State>("confirm");
  const cancel = useRef<HTMLButtonElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  const error = typeof state === "object" ? state.error : null;
  useEffect(() => {
    if (error) confirm.current?.focus();
  }, [error]);

  function clear() {
    if (state === "clearing") return;
    setState("clearing");
    void clearDeviceData().catch((error: unknown) => {
      setState({ error: error instanceof Error ? error.message : String(error) });
    });
  }

  return (
    <Dialog
      open={open}
      disablePointerDismissal
      onOpenChange={(next) => {
        if (state === "confirm") onOpenChange(next);
      }}
    >
      <DialogContent role="alertdialog" initialFocus={cancel}>
        <DialogTitle>Clear all data on this device</DialogTitle>
        <DialogDescription>
          This permanently deletes Blinkql's kept file copies, query history, saved queries, query
          tabs and parameters, chart presets, and preferences in this browser profile. Open tabs
          running this version of Blinkql restart with nothing loaded.
        </DialogDescription>
        {error && (
          <p role="alert" className="text-destructive">
            Blinkql couldn't finish clearing its data. Some data may have been removed. {error}
          </p>
        )}
        {state === "clearing" && <p role="status">Clearing data…</p>}
        <div className="flex flex-wrap justify-end gap-2">
          {error ? (
            <Button variant="outline" onClick={() => location.reload()}>
              Reload workbench
            </Button>
          ) : (
            <Button
              ref={cancel}
              variant="outline"
              disabled={state === "clearing"}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
          )}
          <Button
            ref={confirm}
            variant="destructive"
            disabled={state === "clearing"}
            onClick={clear}
          >
            {error ? "Try again" : "Clear all data"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
