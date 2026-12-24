import type { ReactNode } from "react";
import { FileSpreadsheet, MoreVertical } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/**
 * The ⋮ beside a page's primary button, with Export inside it.
 *
 * Export used to be an outline button sitting next to Add Customer, Add Asset,
 * Raise Ticket and the rest — a second full-width button competing with the one
 * thing people came to the page to do. It is not a per-page decision either:
 * every list has it, so it belongs in the same place on every list, said the
 * same way. One component rather than six copies is what keeps that true.
 *
 * `children` takes any further items for pages that have their own (Reports
 * keeps "Save as report" here). They fall below Export.
 */
export function ExportMenu({
  onExport,
  label = "Export as Excel",
  ariaLabel = "More actions",
  children,
}: {
  onExport: () => void;
  /** Overridden only where "Excel" would be the wrong word for what comes out. */
  label?: string;
  ariaLabel?: string;
  children?: ReactNode;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="icon" aria-label={ariaLabel}>
          <MoreVertical className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={onExport}>
          <FileSpreadsheet className="h-4 w-4" /> {label}
        </DropdownMenuItem>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export default ExportMenu;
