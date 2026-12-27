import { Combine } from "lucide-react";
import type { Ref } from "react";
import { FormDialog, type FormDialogHandle } from "./FormDialog";

/** The "Combine" button and the dialog it opens. */
export function CombineDialog({ ref }: { ref?: Ref<FormDialogHandle> }) {
  return (
    <FormDialog
      ref={ref}
      label="Combine"
      icon={Combine}
      className="max-sm:hidden"
      failure="Couldn't open the form that combines tables."
    >
      {({ CombineForm }, close) => <CombineForm onRun={close} />}
    </FormDialog>
  );
}
