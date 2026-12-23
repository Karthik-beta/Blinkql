// The dialog with a link that holds the query tabs as a workbook. Loaded the first time it's opened.
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { LinkField } from "@/features/share/ShareDialog";
import { saveWorkbook } from "./workbook-files";
import { workbookLink } from "./workbook-tabs";

/** The link, or why there isn't one. */
function makeLink(): { link: string } | { problem: string } {
  try {
    const link = workbookLink();
    return link ? { link } : { problem: "These queries are too long for a link." };
  } catch (error) {
    return { problem: error instanceof Error ? error.message : String(error) };
  }
}

function Content({ onDownload }: { onDownload: () => void }) {
  // Read once: the dialog covers the tabs, so they can't change while it's open.
  const [made] = useState(makeLink);

  return (
    <>
      <DialogTitle>Share workbook</DialogTitle>
      <DialogDescription>
        {"link" in made
          ? "The link holds the queries in your tabs, their names and parameter values, chart settings, and the names and column types of the tables they mention, but no rows or results. Chart settings can include a result column's name, which after a PIVOT can be a value from your data. Anyone with the link can read all of it, including values written into the queries."
          : `${made.problem} You can download the workbook as a file instead.`}
      </DialogDescription>
      {"link" in made && <LinkField link={made.link} />}
      <div className="flex justify-end gap-2">
        <DialogClose render={<Button variant="outline" size="sm" />}>Close</DialogClose>
        {!("link" in made) && (
          <Button size="sm" onClick={onDownload}>
            Download workbook
          </Button>
        )}
      </div>
    </>
  );
}

export function WorkbookLinkDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <Content
          onDownload={() => {
            onOpenChange(false);
            void saveWorkbook();
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
