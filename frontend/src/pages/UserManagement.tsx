import { Info } from "lucide-react";
import { AccessControlPanel } from "@/components/AccessControlPanel";
import { useAuth } from "@/contexts/AuthContext";

/**
 * Who may sign in, and what they may open — req.md §5.1.
 *
 * This page used to carry two tabs: a "Staff" table of employee accounts beside
 * Access Control. The table has been removed at the owner's request, and the
 * split it created was the reason to: the same person was half-managed here and
 * half-managed under Employees, so "add someone" had two answers depending on
 * which screen you happened to be on.
 *
 * The order is now one way round only:
 *
 *   Employees        the person — name, role, hub, contact
 *   here             their login, and the modules that login may open
 *
 * Nothing was lost with the table. Employees still creates staff records, and
 * "Add Staff User" below still turns any of them into a login. A staff member
 * cannot be given a login before they exist, which was always true and is now
 * the only path.
 */
export default function UserManagement() {
  const { role } = useAuth();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">User Management</h1>
        <p className="text-sm text-muted-foreground mt-0.5">
          Staff logins, and what each one may open.
        </p>
      </div>

      <div className="rounded-xl border bg-muted/20 p-4 flex items-start gap-3">
        <Info className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
        <div className="text-sm text-muted-foreground space-y-1">
          <p>
            Create the person under{" "}
            <span className="text-card-foreground font-medium">Employees</span> first, then give
            them a login here. No email address is needed — anyone without one signs in with their{" "}
            <span className="text-card-foreground font-medium">phone number</span> and the password
            set on their login.
          </p>
          <p>
            Only MP TV staff sign in. Neither{" "}
            <span className="text-card-foreground font-medium">Operators</span> nor{" "}
            <span className="text-card-foreground font-medium">Customers</span> have a login —
            manage them on their own modules, where staff raise their tickets and record their
            recharge for them.
          </p>
        </div>
      </div>

      {/* Guarded as before. The rail already hides this page from everyone else
          and the server refuses the endpoints regardless, but a stale tab or a
          typed URL should meet a sentence rather than a blank page. */}
      {role === "admin" ? (
        <AccessControlPanel />
      ) : (
        <div className="rounded-xl border bg-card p-6 text-sm text-muted-foreground shadow-sm">
          Only the owner account can change staff logins and access.
        </div>
      )}
    </div>
  );
}
