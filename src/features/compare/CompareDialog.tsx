import { GitCompareArrows } from "lucide-react";
import type { Ref } from "react";
import { FormDialog, type FormDialogHandle } from "@/features/summarise/FormDialog";

/** The "Compare" button and the dialog it opens. */
export function CompareDialog({ ref }: { ref?: Ref<FormDialogHandle> }) {
  return (
    <FormDialog
      ref={ref}
      label="Compare"
      icon={GitCompareArrows}
      className="max-md:hidden"
      failure="Couldn't open the form that compares tables."
    >
      {({ CompareForm }, close) => <CompareForm onRun={close} />}
    </FormDialog>
  );
}
