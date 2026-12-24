import { createContext } from "react";

export interface DashboardLayoutContextType {
  modulesDialogOpen: boolean;
  setModulesDialogOpen: (open: boolean) => void;
}

/**
 * The shell's shared state (the header's module pop-up). In its own file so the
 * layout, the header and the hook do not import each other in a circle.
 */
export const DashboardLayoutContext = createContext<DashboardLayoutContextType | undefined>(undefined);
