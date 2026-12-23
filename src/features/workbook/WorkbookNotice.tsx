import { useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { getWorkbookNotice, setWorkbookNotice, subscribeToWorkbookNotice } from "./workbook-files";

/** Says how saving or opening a workbook went, until dismissed. */
export function WorkbookNotice() {
  const notice = useSyncExternalStore(subscribeToWorkbookNotice, getWorkbookNotice);
  return (
    // Always on the page, so screen readers announce the text when it arrives.
    <div aria-live="polite">
      {notice && (
        <div className="flex items-center gap-2 border-t px-4 py-1 text-xs">
          <p className="min-w-0 break-words">{notice}</p>
          <Button
            variant="outline"
            size="xs"
            className="ml-auto"
            onClick={() => setWorkbookNotice(null)}
          >
            Dismiss
          </Button>
        </div>
      )}
    </div>
  );
}
