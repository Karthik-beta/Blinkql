import { useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import {
  getOffersRerun,
  getWorkbookNotice,
  setWorkbookNotice,
  subscribeToWorkbookNotice,
} from "./workbook-files";

/** Says how saving or opening a workbook went, until dismissed. */
export function WorkbookNotice({ onRerun }: { onRerun: () => void }) {
  const notice = useSyncExternalStore(subscribeToWorkbookNotice, getWorkbookNotice);
  const offersRerun = useSyncExternalStore(subscribeToWorkbookNotice, getOffersRerun);
  return (
    // Always on the page, so screen readers announce the text when it arrives.
    <div aria-live="polite">
      {notice && (
        <div className="flex items-center gap-2 border-t px-4 py-1 text-xs">
          <p className="min-w-0 break-words">{notice}</p>
          <div className="ml-auto flex shrink-0 gap-2">
            {offersRerun && (
              <Button variant="outline" size="xs" onClick={onRerun}>
                Match a new file
              </Button>
            )}
            <Button variant="outline" size="xs" onClick={() => setWorkbookNotice(null)}>
              Dismiss
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
