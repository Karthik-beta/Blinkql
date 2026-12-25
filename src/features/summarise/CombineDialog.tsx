// The "Combine" button and its dialog. The form in it (CombineForm) loads when it's first opened,
// which keeps it out of the workbench's first download.
import { Combine } from "lucide-react";
import { type Ref, useImperativeHandle, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";

export type CombineHandle = {
  /** Opens the dialog, as the button does. */
  open(): void;
};

/** The "Combine" button and the dialog it opens. */
export function CombineDialog({ ref }: { ref?: Ref<CombineHandle> }) {
  const [open, setOpen] = useState(false);
  // A new form each time it opens, so it starts afresh.
  const [opened, setOpened] = useState(0);
  const [form, setForm] = useState<typeof import("@/app/on-demand") | string>();
  const show = async () => {
    try {
      setForm(await import("@/app/on-demand"));
      setOpened((current) => current + 1);
      setOpen(true);
    } catch (error) {
      setForm(String(error));
    }
  };
  useImperativeHandle(ref, () => ({ open: () => void show() }));
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {/* Phones have no room for it in the top bar; the command palette opens it there. */}
      <Button variant="outline" size="sm" className="max-sm:hidden" onClick={() => void show()}>
        <Combine data-icon="inline-start" aria-hidden />
        Combine
      </Button>
      {typeof form === "string" && (
        <p role="alert" className="text-destructive text-xs">
          Couldn't open the form that combines tables. {form}
        </p>
      )}
      <DialogContent className="max-h-[85dvh] max-w-xl overflow-y-auto">
        {typeof form === "object" && <form.CombineForm key={opened} onRun={() => setOpen(false)} />}
      </DialogContent>
    </Dialog>
  );
}
