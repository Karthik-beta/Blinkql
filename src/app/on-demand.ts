// Everything the workbench loads only when it's first opened, imported through this one module so
// that it builds into one chunk. With a chunk each, the modules they share with the workbench were
// split out of its script into many smaller files, which compress worse (about 5 kB more to load).

export { CleanForm } from "@/features/clean/CleanForm";
export { ShortcutsDialog } from "@/features/commands/ShortcutsDialog";
export { CompareForm } from "@/features/compare/CompareForm";
export { NotebookView } from "@/features/notebook/NotebookView";
export { runNotebook } from "@/features/notebook/notebook-run";
export { CombineForm } from "@/features/summarise/CombineForm";
export { TemplatesContent } from "@/features/templates/TemplatesContent";
export { RerunDialog } from "@/features/workbook/RerunDialog";
export { WorkbookLinkDialog } from "@/features/workbook/WorkbookLinkDialog";
export { ClearDeviceDataDialog } from "./ClearDeviceDataDialog";
