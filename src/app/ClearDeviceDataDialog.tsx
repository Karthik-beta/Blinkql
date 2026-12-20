import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { clearDeviceData } from "./clear-device-data";

type State = "confirm" | "clearing" | "blocked" | { error: string; confirmingRetry?: boolean };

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
  const failure = typeof state === "object" ? state : null;
  const confirmingRetry = failure?.confirmingRetry;
  const pending = state === "clearing" || state === "blocked";
  useEffect(() => {
    if (confirmingRetry) cancel.current?.focus();
    else if (failure) confirm.current?.focus();
  }, [failure, confirmingRetry]);

  function dismiss() {
    if (confirmingRetry) setState({ error: failure.error });
    else if (state === "confirm") onOpenChange(false);
  }

  function clear() {
    if (pending) return;
    if (failure && !confirmingRetry) {
      setState({ ...failure, confirmingRetry: true });
      return;
    }
    setState("clearing");
    void clearDeviceData(() => setState("blocked")).catch((error: unknown) => {
      setState({ error: error instanceof Error ? error.message : String(error) });
    });
  }

  return (
    <Dialog
      open={open}
      disablePointerDismissal
      onOpenChange={(next) => {
        if (!next) dismiss();
      }}
    >
      <DialogContent role="alertdialog" initialFocus={cancel}>
        <DialogTitle>Clear all data on this device</DialogTitle>
        <DialogDescription>
          This permanently deletes Blinkql's kept file copies, query history, saved queries, query
          tabs and parameters, chart presets, and preferences in this browser profile. Open tabs
          running this version of Blinkql restart with nothing loaded. Close windows running an
          older version before clearing.
          {confirmingRetry && " This also clears any work saved since the last attempt."}
        </DialogDescription>
        {failure && !confirmingRetry && (
          <p role="alert" className="text-destructive">
            Blinkql couldn't finish clearing its data. Some data may have been removed.{" "}
            {failure.error}
          </p>
        )}
        {pending && (
          <p role="status">
            {state === "blocked"
              ? "Close any other Blinkql tabs or windows to finish clearing data."
              : "Clearing data…"}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          {failure && !confirmingRetry ? (
            <Button variant="outline" onClick={() => location.reload()}>
              Reload workbench
            </Button>
          ) : (
            <Button ref={cancel} variant="outline" disabled={pending} onClick={dismiss}>
              Cancel
            </Button>
          )}
          <Button ref={confirm} variant="destructive" disabled={pending} onClick={clear}>
            {failure && !confirmingRetry ? "Try again" : "Clear all data"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
