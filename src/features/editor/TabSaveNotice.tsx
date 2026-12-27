import { useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { saveWorkbook } from "@/features/workbook/workbook-files";
import { dismissSaveWarning, getSaveWarning, subscribeToTabs } from "./tabs";

/** Warns that the query tabs aren't being saved, until a save works or it's dismissed. */
export function TabSaveNotice() {
  const warning = useSyncExternalStore(subscribeToTabs, getSaveWarning);
  return (
    // Always on the page, so screen readers announce the text when it arrives.
    <div aria-live="polite">
      {warning && (
        <div className="flex items-center gap-2 border-t px-4 py-1 text-xs">
          <p className="min-w-0 break-words">
            Your query tabs can't be saved in this browser
            {warning === "full" && " because its storage is full"}, so a reload would lose them.
            Save a workbook to keep them.
          </p>
          <div className="ml-auto flex shrink-0 gap-2">
            <Button variant="outline" size="xs" onClick={() => void saveWorkbook()}>
              Save workbook
            </Button>
            <Button variant="outline" size="xs" onClick={dismissSaveWarning}>
              Dismiss
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
