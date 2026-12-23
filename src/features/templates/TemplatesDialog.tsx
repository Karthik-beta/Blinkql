// The "Templates" button and its dialog. What the dialog shows (TemplatesContent) loads when it's
// first opened, which keeps it out of the workbench's first download.
import { LayoutTemplate } from "lucide-react";
import { type Ref, useImperativeHandle, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import type { Template } from "./template";

export const fieldClass =
  "h-7 min-w-0 rounded-md border border-input bg-background px-1.5 outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 aria-invalid:border-destructive";

export type TemplatesHandle = {
  /** Opens the gallery, as the button does. */
  open(): void;
};

/** The "Templates" button and the dialog it opens. */
export function TemplatesDialog({ ref }: { ref?: Ref<TemplatesHandle> }) {
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<Template | null>(null);
  const [returnTo, setReturnTo] = useState<string | null>(null);
  const [content, setContent] = useState<typeof import("@/app/on-demand") | string>();
  const show = async () => {
    // Back to the gallery each time; not on close, so it doesn't flash while closing.
    setChosen(null);
    setReturnTo(null);
    try {
      setContent(await import("@/app/on-demand"));
      setOpen(true);
    } catch (error) {
      setContent(String(error));
    }
  };
  useImperativeHandle(ref, () => ({ open: () => void show() }));
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button variant="outline" size="sm" onClick={() => void show()}>
        <LayoutTemplate data-icon="inline-start" aria-hidden />
        Templates
      </Button>
      {typeof content === "string" && (
        <p role="alert" className="text-destructive text-xs">
          Couldn't open the templates. {content}
        </p>
      )}
      <DialogContent className="max-h-[85dvh] max-w-xl overflow-y-auto">
        {typeof content === "object" && (
          <content.TemplatesContent
            chosen={chosen}
            returnTo={returnTo}
            onChoose={setChosen}
            onBack={(template) => {
              setReturnTo(template.id);
              setChosen(null);
            }}
            onRun={() => setOpen(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
