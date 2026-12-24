/**
 * Opens a print page (PO, invoice, bill) in the print
 * pop-up instead of a new tab. `<PrintPreviewHost />` in DashboardLayout shows it.
 *
 *   <Button onClick={() => openPrintPreview(`/print/pos-bills/${id}`, "Bill")}>Bill</Button>
 */
export type PrintDoc = { path: string; title: string };

let show: ((doc: PrintDoc) => void) | null = null;

export function setPrintPreviewHost(fn: ((doc: PrintDoc) => void) | null): void {
  show = fn;
}

export function openPrintPreview(path: string, title: string): void {
  if (show) show({ path, title });
  else window.open(path, "_blank"); // outside the dashboard shell there is no host
}
