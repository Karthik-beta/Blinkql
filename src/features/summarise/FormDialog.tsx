// A top-bar button and its dialog, whose form loads when it's first opened, which keeps it out of
// the workbench's first download.
import type { LucideIcon } from "lucide-react";
import { Fragment, type ReactNode, type Ref, useImperativeHandle, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";

type Forms = typeof import("@/app/on-demand");

export type FormDialogHandle = {
  /** Opens the dialog, as the button does. */
  open(): void;
};

export function FormDialog({
  ref,
  label,
  icon: Icon,
  className,
  failure,
  children,
}: {
  ref?: Ref<FormDialogHandle>;
  label: string;
  icon: LucideIcon;
  /** Hides the button on screens too narrow for it; the command palette opens the dialog there. */
  className: string;
  /** What to say when the form can't be loaded. */
  failure: string;
  children: (forms: Forms, close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  // A new form each time it opens, so it starts afresh.
  const [opened, setOpened] = useState(0);
  const [forms, setForms] = useState<Forms | string>();
  const show = async () => {
    try {
      setForms(await import("@/app/on-demand"));
      setOpened((current) => current + 1);
      setOpen(true);
    } catch (error) {
      setForms(String(error));
    }
  };
  useImperativeHandle(ref, () => ({ open: () => void show() }));
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button variant="outline" size="sm" className={className} onClick={() => void show()}>
        <Icon data-icon="inline-start" aria-hidden />
        {label}
      </Button>
      {typeof forms === "string" && (
        <p role="alert" className="text-destructive text-xs">
          {failure} {forms}
        </p>
      )}
      <DialogContent className="max-h-[85dvh] max-w-xl overflow-y-auto">
        {typeof forms === "object" && (
          <Fragment key={opened}>{children(forms, () => setOpen(false))}</Fragment>
        )}
      </DialogContent>
    </Dialog>
  );
}
